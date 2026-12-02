// How the tab has the indexers' heavy work done (see TaskAsk in types.ts): as
// tasks of the Tasks package, through its client library "tasks-next" in the
// plugin registry. Nothing of that package is imported; where it isn't
// installed, every ask rejects with NO_TASKS and the indexer does the work
// itself.
import type { Repo } from "@automerge/automerge-repo/slim";
import { getRegistry } from "@inkandswitch/patchwork-plugins";
import type { RunTask } from "./indexer-service.ts";
import { NO_TASKS, type TaskAsk } from "./types.ts";

export const TASKS_LIBRARY = "tasks-next";

/** The parts of the Tasks client used here. */
export interface TaskClient {
  doWork(
    repo: Repo,
    request: { importUrl: string; input: unknown; key: string; needs?: string[] },
    options?: { signal?: AbortSignal }
  ): Promise<unknown>;
  inSamePackage(fromUrl: string, path: string): string | null;
}

/** The Tasks client, or undefined where the package isn't installed. */
export async function taskClient(): Promise<TaskClient | undefined> {
  const libraries = getRegistry("patchwork:library");
  if (!libraries.has(TASKS_LIBRARY)) return undefined;
  try {
    return (await libraries.load(TASKS_LIBRARY))?.module as TaskClient;
  } catch (e) {
    console.warn("[searchboard] the Tasks library did not load", e);
    return undefined;
  }
}

/**
 * `importUrl` as any of the person's machines can import it: a file in a
 * package kept in Automerge is served at /<package url>/<path>, and named
 * without this site's origin it means that package's file wherever it runs.
 * Code from anywhere else (a dev server) stays a plain url, which only this
 * browser's pool can reach; the Tasks client asks for that pool then.
 */
export function travelling(tasks: TaskClient, importUrl: string): string {
  let pathname: string;
  try {
    pathname = new URL(importUrl).pathname;
  } catch {
    return importUrl;
  }
  const slash = pathname.indexOf("/", 1);
  if (slash < 0) return importUrl;
  return tasks.inSamePackage(importUrl, pathname.slice(slash + 1)) ?? importUrl;
}

// One ask out at a time from this page, whichever engine asks: the pool runs a
// task in an idle worker if it has one, so the model loads in one worker only.
let tail: Promise<unknown> = Promise.resolve();
function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const next = tail.then(fn, fn);
  tail = next.catch(() => undefined);
  return next;
}

/** A RunTask that asks the Tasks package as the person in `repo`. */
export function taskRunner(
  repo: Repo,
  client: () => Promise<TaskClient | undefined> = taskClient
): RunTask {
  return async (ask: TaskAsk) => {
    const tasks = await client();
    if (!tasks) throw new Error(NO_TASKS);
    return inTurn(() =>
      tasks.doWork(repo, {
        importUrl: travelling(tasks, ask.importUrl),
        input: ask.input,
        key: ask.key,
        needs: ask.needs,
      })
    );
  };
}
