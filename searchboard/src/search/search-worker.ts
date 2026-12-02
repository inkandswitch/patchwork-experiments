// The search worker: hosts the indexer service (see indexer-service.ts) off the
// main thread. Built as its own bundle with no externals — a worker has no
// importmap — so it brings its own Automerge, with its wasm copied beside it.
import { initializeWasm } from "@automerge/automerge/slim";
import automergeWasm from "@automerge/automerge/automerge.wasm";
import {
  createIndexerService,
  type ServiceRequest,
} from "./indexer-service.ts";

export type WorkerRequest = { id: number; req: ServiceRequest };
export type WorkerResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string };

const ready = initializeWasm(
  new Request(new URL(automergeWasm, import.meta.url))
);
const service = createIndexerService();

// One request at a time, in order: the engine relies on a reset/load landing
// before the searches that follow it.
let queue: Promise<unknown> = Promise.resolve();

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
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
