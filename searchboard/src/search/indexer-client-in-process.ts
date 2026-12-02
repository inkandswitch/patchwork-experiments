// The indexer service in-process, for where there are no workers (tests).
// Messages are cloned both ways so it behaves as the worker does.
import { createIndexerService } from "./indexer-service.ts";
import type { IndexerClient } from "./indexer-client.ts";

export function createInProcessClient(): IndexerClient {
  const service = createIndexerService();
  let queue: Promise<unknown> = Promise.resolve();
  return {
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
