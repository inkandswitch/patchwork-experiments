// The engine's handle on the indexer service, which runs in the search worker.
// (Tests use the in-process client from indexer-client-in-process.ts instead.)
// Only types come from indexer-service.ts, so the tool's bundle never includes
// the indexers themselves.
import type {
  RunTask,
  ServiceRequest,
  ServiceResponse,
} from "./indexer-service.ts";
import type { WorkerRequest, WorkerResponse } from "./search-worker.ts";
import { NO_TASKS } from "./types.ts";

export type IndexerClient = {
  call<R extends ServiceRequest>(
    req: R,
    transfer?: Transferable[]
  ): Promise<ServiceResponse<R>>;
  /** Where the indexers' Tasks work goes from now on (see search/tasks.ts). */
  setTaskRunner(run: RunTask): void;
  terminate(): void;
};

// The worker bundle sits beside the main chunks in dist/ (see esbuild/options.ts).
const WORKER_URL = new URL("./worker/search-worker.js", import.meta.url);

let defaultClient: (() => IndexerClient) | undefined;

/** Make engines use this client unless given one (tests run without workers). */
export function setDefaultIndexerClient(factory: () => IndexerClient) {
  defaultClient = factory;
}

export function createDefaultClient(): IndexerClient {
  return defaultClient?.() ?? createWorkerClient();
}

export function createWorkerClient(): IndexerClient {
  const worker = new Worker(WORKER_URL, {
    type: "module",
    name: "searchboard",
  });
  const pending = new Map<
    number,
    { resolve(v: unknown): void; reject(e: Error): void }
  >();
  let nextId = 0;
  let runTask: RunTask = () => Promise.reject(new Error(NO_TASKS));

  const reply = (msg: WorkerRequest) => worker.postMessage(msg);

  worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
    if ("task" in data) {
      runTask(data.ask).then(
        (value) => reply({ taskReply: data.task, ok: true, value }),
        (e) =>
          reply({
            taskReply: data.task,
            ok: false,
            error: e instanceof Error ? e.message : String(e),
          })
      );
      return;
    }
    const waiter = pending.get(data.id);
    pending.delete(data.id);
    if (!waiter) return;
    if (data.ok) waiter.resolve(data.value);
    else waiter.reject(new Error(data.error));
  };
  worker.onerror = (event) => {
    console.error("[searchboard] search worker failed", event.message);
    for (const waiter of pending.values())
      waiter.reject(new Error(`search worker failed: ${event.message}`));
    pending.clear();
  };

  return {
    call(req, transfer = []) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
        worker.postMessage({ id, req } satisfies WorkerRequest, transfer);
      });
    },
    setTaskRunner(run) {
      runTask = run;
    },
    terminate() {
      worker.terminate();
      for (const waiter of pending.values())
        waiter.reject(new Error("search worker terminated"));
      pending.clear();
    },
  };
}
