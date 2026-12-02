// The search worker: hosts the indexer service (see indexer-service.ts) off the
// main thread. Built as its own bundle with no externals — a worker has no
// importmap — so it brings its own Automerge, with its wasm copied beside it.
//
// Indexers hand heavy work to the Tasks package through `runTask`. The worker
// can't reach the plugin registry, so it asks the tab (indexer-client.ts),
// which asks Tasks and answers with a `taskReply`.
import { initializeWasm } from "@automerge/automerge/slim";
import automergeWasm from "@automerge/automerge/automerge.wasm";
import {
  createIndexerService,
  type ServiceRequest,
} from "./indexer-service.ts";
import type { TaskAsk } from "./types.ts";

/** From the tab: a request for the service, or the answer to a task asked. */
export type WorkerRequest =
  | { id: number; req: ServiceRequest }
  | { taskReply: number; ok: true; value: unknown }
  | { taskReply: number; ok: false; error: string };

/** To the tab: a service answer, or a task for it to ask. */
export type WorkerResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }
  | { task: number; ask: TaskAsk };

const ready = initializeWasm(
  new Request(new URL(automergeWasm, import.meta.url))
);

const asked = new Map<
  number,
  { resolve(v: unknown): void; reject(e: Error): void }
>();
let nextTask = 0;

function runTask(ask: TaskAsk): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const task = nextTask++;
    asked.set(task, { resolve, reject });
    self.postMessage({ task, ask } satisfies WorkerResponse);
  });
}

const service = createIndexerService(runTask);

// One request at a time, in order: the engine relies on a reset/load landing
// before the searches that follow it. Task answers skip the queue: the
// request waiting on one holds it.
let queue: Promise<unknown> = Promise.resolve();

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  if ("taskReply" in data) {
    const waiter = asked.get(data.taskReply);
    asked.delete(data.taskReply);
    if (data.ok) waiter?.resolve(data.value);
    else waiter?.reject(new Error(data.error));
    return;
  }
  queue = queue.then(async () => {
    let response: WorkerResponse;
    try {
      await ready;
      response = {
        id: data.id,
        ok: true,
        value: await service.handle(data.req),
      };
    } catch (e) {
      response = { id: data.id, ok: false, error: String(e) };
    }
    self.postMessage(response);
  });
};
