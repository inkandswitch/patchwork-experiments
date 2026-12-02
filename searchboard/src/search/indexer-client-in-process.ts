// The indexer service in-process, for where there are no workers (tests).
// Messages are cloned both ways so it behaves as the worker does.
import { createIndexerService, type RunTask } from "./indexer-service.ts";
import { NO_TASKS } from "./types.ts";
import type { IndexerClient } from "./indexer-client.ts";

export function createInProcessClient(): IndexerClient {
  let runTask: RunTask = () => Promise.reject(new Error(NO_TASKS));
  const service = createIndexerService((ask) =>
    runTask(structuredClone(ask)).then((v) => structuredClone(v))
  );
  let queue: Promise<unknown> = Promise.resolve();
  return {
    setTaskRunner(run) {
      runTask = run;
    },
    call(req) {
      const result = queue.then(async () =>
        structuredClone(await service.handle(structuredClone(req)))
      );
      queue = result.catch(() => {});
      return result as Promise<any>;
    },
    terminate() {},
  };
}
