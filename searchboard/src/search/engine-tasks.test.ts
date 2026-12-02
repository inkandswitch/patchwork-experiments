// The embedding indexer end to end: an engine indexing a folder, with the
// Tasks package stood in for by a library that runs the task's real code here
// (model/embed-task.ts), and the model by a small fake (test/fake-model.ts).
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import "../test/init-wasm.ts";
import { Repo } from "@automerge/automerge-repo";
import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import { registerPlugins } from "@inkandswitch/patchwork-plugins";
import embedTask, { type EmbedInput } from "../model/embed-task.ts";
import { fakeVector } from "../test/fake-model.ts";
import { hashText, type VectorState } from "../indexers/vector.ts";
import { createInProcessClient } from "./indexer-client-in-process.ts";
import { IndexEngine } from "./engine.ts";

vi.mock("../model/nomic.ts", () => import("../test/fake-model.ts"));

const VECTOR = "nomic-embed-1.5";
type Asked = { importUrl: string; input: EmbedInput; key: string; needs?: string[] };
const asked: Asked[] = [];
let repo: Repo;

beforeAll(() => {
  registerPlugins(
    [
      {
        type: "patchwork:library",
        id: "tasks-next",
        name: "Tasks (stand-in)",
        load: async () => ({
          inSamePackage: () => null,
          doWork: async (_repo: Repo, request: Asked) => {
            asked.push(request);
            return embedTask(request.input, { repo: repo as any, progress: () => {} });
          },
        }),
      },
    ] as any,
    "test://tasks"
  );
});

beforeEach(() => {
  asked.length = 0;
});

async function indexedFolder() {
  repo = new Repo();
  const essay = repo.create({ "@patchwork": { type: "essay" }, content: "boats and sails", title: "a" });
  const image = repo.create({ "@patchwork": { type: "image" }, content: new Uint8Array([1, 2, 3]) });
  const folder = repo.create({
    "@patchwork": { type: "folder" },
    title: "Root",
    docs: [
      { name: "Boats", type: "essay", url: essay.url },
      { name: "Photo", type: "image", url: image.url },
    ],
  });
  const engine = new IndexEngine({ optionalIndexers: [VECTOR], client: createInProcessClient() });
  await engine.init(folder.url as AutomergeUrl, repo);
  await engine.indexFolder(folder.url as AutomergeUrl);
  return { engine, essay, folder };
}

it("embeds each document as Tasks work, at the version it indexes", async () => {
  const { engine, essay } = await indexedFolder();
  expect(asked).toHaveLength(1);
  expect(asked[0].input).toEqual({
    kind: "doc",
    url: essay.url,
    heads: [...essay.heads()],
    type: "essay",
  });
  const state = await engine.getState<VectorState>(VECTOR);
  expect(state!.get(essay.url as AutomergeUrl)).toEqual({
    vector: fakeVector("boats and sails"),
    textHash: hashText("boats and sails"),
  });
  engine.destroy();
});

it("embeds again only when the text changes", async () => {
  const { engine, essay } = await indexedFolder();
  essay.change((d: any) => {
    d.title = "renamed"; // not part of an essay's text
  });
  await engine.indexDoc(essay.url as AutomergeUrl);
  expect(asked).toHaveLength(1);

  essay.change((d: any) => {
    d.content = "boats and sails and rigging";
  });
  await engine.indexDoc(essay.url as AutomergeUrl);
  expect(asked).toHaveLength(2);
  expect(asked[1].input).toMatchObject({ heads: [...essay.heads()] });
  const state = await engine.getState<VectorState>(VECTOR);
  expect(state!.get(essay.url as AutomergeUrl)!.vector).toEqual(
    fakeVector("boats and sails and rigging")
  );
  engine.destroy();
});

it("embeds texts for a tool through the same task", async () => {
  const { engine } = await indexedFolder();
  const answer = (await engine.ask(VECTOR, {
    embed: ["hull", "keel"],
    purpose: "clustering",
  })) as { vectors: number[][] };
  expect(asked.at(-1)!.input).toEqual({ kind: "texts", texts: ["hull", "keel"], purpose: "clustering" });
  expect(answer.vectors.map((v) => new Float32Array(v))).toEqual([fakeVector("hull"), fakeVector("keel")]);
  engine.destroy();
});
