// The maps read the searchboard's embedding index: a folder indexed through
// a map's engine has vectors for its documents, and the map's cluster labels
// go through the same model.
import { beforeAll, expect, it, vi } from "vitest";
import "../test/init-wasm.ts";
import { Repo } from "@automerge/automerge-repo";
import { registerPlugins, unregisterPlugins } from "@inkandswitch/patchwork-plugins";
import embedTask, { type EmbedInput } from "../model/embed-task.ts";
import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import type { DocLink } from "@inkandswitch/patchwork-filesystem";
import { setDefaultIndexerClient } from "../search/indexer-client.ts";
import { createInProcessClient } from "../search/indexer-client-in-process.ts";
import { fakeVector } from "../test/fake-model.ts";
import { embedderOf, openIndex, reindexed, textsOf, vectorsOf } from "./source.ts";

vi.mock("../model/nomic.ts", () => import("../test/fake-model.ts"));

beforeAll(() => setDefaultIndexerClient(createInProcessClient));

/** The Tasks package stood in for: runs the task's real code here, against `repo`. */
const TASKS = "test://tasks";
function installTasks(repo: Repo) {
  registerPlugins(
    [
      {
        type: "patchwork:library",
        id: "tasks-next",
        name: "Tasks (stand-in)",
        load: async () => ({
          inSamePackage: () => null,
          doWork: async (_repo: Repo, request: { input: EmbedInput }) =>
            embedTask(request.input, { repo: repo as any, progress: () => {} }),
        }),
      },
    ] as any,
    TASKS
  );
}

it("has no vectors without Tasks: the model never runs in the tab", async () => {
  const repo = new Repo();
  const a = repo.create({ "@patchwork": { type: "essay" }, content: "wind and sails" });
  const folder = repo.create({
    "@patchwork": { type: "folder" },
    title: "Root",
    docs: [{ name: "Sails", type: "essay", url: a.url }],
  });
  const leaves = [{ doc: { name: "Sails", type: "essay", url: a.url } as DocLink, path: [] }];
  const engine = await openIndex(folder.url as AutomergeUrl, repo);
  await engine.indexFolder(folder.url as AutomergeUrl, { recursive: true });
  expect((await vectorsOf(engine, leaves)).size).toBe(0);
  await expect(embedderOf(engine)(["x"], "clustering")).rejects.toThrow("Tasks");
  engine.destroy();
});

it("maps a folder from its embedding index", async () => {
  const repo = new Repo();
  installTasks(repo);
  const a = repo.create({ "@patchwork": { type: "essay" }, content: "wind and sails" });
  const b = repo.create({ "@patchwork": { type: "markdown" }, content: "engines and fuel" });
  const pic = repo.create({ "@patchwork": { type: "image" }, content: "" });
  const docs: DocLink[] = [
    { name: "Sails", type: "essay", url: a.url },
    { name: "Engines", type: "markdown", url: b.url },
    { name: "Photo", type: "image", url: pic.url },
  ] as DocLink[];
  const sub = repo.create({ "@patchwork": { type: "folder" }, title: "Sub", docs: [docs[1]] });
  const folder = repo.create({
    "@patchwork": { type: "folder" },
    title: "Root",
    docs: [docs[0], docs[2], { name: "Sub", type: "folder", url: sub.url }],
  });
  const leaves = docs.map((doc) => ({ doc, path: [] }));

  const engine = await openIndex(folder.url as AutomergeUrl, repo);
  expect((await vectorsOf(engine, leaves)).size).toBe(0);

  await engine.indexFolder(folder.url as AutomergeUrl, { recursive: true });
  const vectors = await vectorsOf(engine, leaves);
  expect([...vectors.keys()].sort()).toEqual([a.url, b.url].sort());
  expect(new Float32Array(vectors.get(b.url as AutomergeUrl)!)).toEqual(fakeVector("engines and fuel"));

  expect(await textsOf(repo, leaves.slice(0, 1))).toEqual(new Map([[a.url, "wind and sails"]]));
  const [label] = await embedderOf(engine)(["rigging"], "clustering");
  expect(new Float32Array(label)).toEqual(fakeVector("rigging"));

  a.change((d: any) => {
    d.content = "wind, sails and rigging";
  });
  expect(new Float32Array((await reindexed(engine, a.url as AutomergeUrl))!)).toEqual(
    fakeVector("wind, sails and rigging")
  );
  engine.destroy();
  unregisterPlugins(TASKS);
});
