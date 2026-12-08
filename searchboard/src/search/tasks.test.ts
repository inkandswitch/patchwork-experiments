import { describe, expect, it } from "vitest";
import { taskRunner, travelling, type TaskClient } from "./tasks.ts";
import { NO_TASKS } from "./types.ts";

/** The Tasks client's inSamePackage, as it is: /<package url>/<path>, or null outside a package. */
function inSamePackage(fromUrl: string, path: string): string | null {
  const { pathname } = new URL(fromUrl);
  const slash = pathname.indexOf("/", 1);
  if (slash < 0) return null;
  const docUrl = decodeURIComponent(pathname.slice(1, slash));
  return /^automerge:[1-9A-HJ-NP-Za-km-z]+(#.*)?$/.test(docUrl)
    ? `/${encodeURIComponent(docUrl)}/${path}`
    : null;
}

const client = (doWork: TaskClient["doWork"]): TaskClient => ({ doWork, inSamePackage });

describe("travelling", () => {
  const tasks = client(async () => null);

  it("names a package's file by the package, without this site's origin", () => {
    expect(
      travelling(tasks, "https://patchwork.example/automerge%3Aabc123/dist/task/embed-task.js")
    ).toBe("/automerge%3Aabc123/dist/task/embed-task.js");
  });

  it("leaves code from anywhere else as it is", () => {
    const local = "http://localhost:5173/packages/searchboard/dist/task/embed-task.js";
    expect(travelling(tasks, local)).toBe(local);
  });
});

describe("taskRunner", () => {
  const ask = { importUrl: "http://x/a.js", input: 1, key: "k" };

  it("says there are no Tasks where the library isn't installed", async () => {
    const run = taskRunner({} as any, async () => undefined);
    await expect(run(ask)).rejects.toThrow(NO_TASKS);
  });

  it("asks as the asks come, each saying how many of its code a machine may run at once", async () => {
    const started: { key: string; atOnce?: number }[] = [];
    const finish: Record<string, () => void> = {};
    const tasks = client(
      (_repo, request) =>
        new Promise((resolve) => {
          started.push({ key: request.key, atOnce: request.atOnce });
          finish[request.key] = () => resolve(request.key);
        })
    );
    const run = taskRunner({} as any, async () => tasks);
    const first = run({ ...ask, key: "first", atOnce: 1 });
    const second = run({ ...ask, key: "second", atOnce: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(started).toEqual([
      { key: "first", atOnce: 1 },
      { key: "second", atOnce: 1 },
    ]);
    finish.second();
    finish.first();
    expect(await Promise.all([first, second])).toEqual(["first", "second"]);
  });
});
