// What the searchboard indexes without being asked (the root, one level deep,
// and each folder as it's opened), and whether it runs the embedding model
// when the person hasn't chosen (only where the Tasks package is installed).
import {
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import "../test/init-wasm.ts";
// The full entry initialises the automerge wasm that the /slim imports share.
import { Repo } from "@automerge/automerge-repo";
import type { AutomergeUrl, DocHandle } from "@automerge/automerge-repo/slim";
import {
  registerPlugins,
  unregisterPlugins,
} from "@inkandswitch/patchwork-plugins";
import type { FolderDoc } from "@inkandswitch/patchwork-filesystem";
import { render } from "solid-js/web";
import embedTask, { type EmbedInput } from "../model/embed-task.ts";
import { IndexEngine } from "../search/engine.ts";
import { getSharedEngine } from "../search/engine-instance.ts";
import { setDefaultIndexerClient } from "../search/indexer-client.ts";
import { createInProcessClient } from "../search/indexer-client-in-process.ts";
import { Searchboard } from "./searchboard.tsx";

vi.mock("../model/nomic.ts", () => import("../test/fake-model.ts"));

const VECTOR = "nomic-embed-1.5";
const TASKS_IMPORT = "test://tasks";

let repo: Repo;

beforeAll(() => {
  // no workers here: run the indexers in-process
  setDefaultIndexerClient(createInProcessClient);
  registerPlugins(
    [
      {
        type: "patchwork:datatype",
        id: "markdown",
        name: "Markdown",
        load: async () => ({ init() {}, getTitle: () => "Untitled" }),
      },
    ] as any,
    "test://searchboard"
  );
});

/** A stand-in for the Tasks package that runs the embed task here. */
function installTasks() {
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
    TASKS_IMPORT
  );
}

let indexFolder: MockInstance<IndexEngine["indexFolder"]>;
beforeEach(() => {
  localStorage.clear();
  indexFolder = vi.spyOn(IndexEngine.prototype, "indexFolder");
});

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  unregisterPlugins(TASKS_IMPORT);
  vi.restoreAllMocks();
});

async function waitFor<T>(fn: () => T | null | undefined | false, ms = 5000) {
  const start = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - start > ms) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function makeTree() {
  repo = new Repo();
  const note = repo.create({
    "@patchwork": { type: "markdown" },
    content: "the quick brown fox jumps over the lazy dog",
  });
  const inner = repo.create({
    "@patchwork": { type: "markdown" },
    content: "notes from inside the subfolder",
  });
  const sub = repo.create({
    "@patchwork": { type: "folder" },
    title: "Sub",
    docs: [{ name: "Inner notes", type: "markdown", url: inner.url }],
  }) as unknown as DocHandle<FolderDoc>;
  const root = repo.create({
    "@patchwork": { type: "folder" },
    title: "Root",
    docs: [
      { name: "Fox notes", type: "markdown", url: note.url },
      { name: "Sub", type: "folder", url: sub.url },
    ],
  }) as unknown as DocHandle<FolderDoc>;
  return { root, sub };
}

function mount(root: DocHandle<FolderDoc>) {
  const element = Object.assign(document.createElement("div"), { repo });
  document.body.append(element);
  dispose = render(
    () => (
      <Searchboard
        handle={root as DocHandle<any>}
        repo={repo}
        element={element as any}
      />
    ),
    element
  );
  return element;
}

const indexed = (folder: DocHandle<FolderDoc>) =>
  Object.keys((folder.doc() as any)["@patchwork"]?.indexes ?? {}).length > 0;

const callsFor = (url: AutomergeUrl) =>
  indexFolder.mock.calls.filter(([u]) => u === url);

const idle = () => !document.querySelector(".searchboard__progress");

function toggleFolder(element: HTMLElement, name: string) {
  const row = [
    ...element.querySelectorAll<HTMLElement>(".document-list-folder"),
  ].find((f) => f.textContent?.includes(name))!;
  row.querySelector<HTMLElement>(".document-list-folder__toggle")!.click();
}

async function embeddingsToggle(element: HTMLElement) {
  if (!element.querySelector(".searchboard__panel"))
    element
      .querySelector<HTMLButtonElement>(".searchboard__index-toggle")!
      .click();
  return waitFor(() =>
    element.querySelector<HTMLLabelElement>(".searchboard__panel-toggle")
  );
}

const engineIndexers = () =>
  getSharedEngine()
    ?.stats()
    .perIndexer.map((ix) => ix.id) ?? [];

/** Mounted, and its engine up (the search box takes typing once it is). */
async function ready(root: DocHandle<FolderDoc>) {
  const element = mount(root);
  await waitFor(
    () =>
      element
        .querySelector(".searchboard__filter")
        ?.getAttribute("contenteditable") === "true"
  );
  await waitFor(() => element.textContent?.includes("Sub"));
  return element;
}

it("indexes nothing just because it started", async () => {
  const { root, sub } = makeTree();
  const element = await ready(root);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(indexFolder).not.toHaveBeenCalled();
  expect(indexed(root)).toBe(false);
  expect(indexed(sub)).toBe(false);
  expect(element.textContent).toContain("Fox notes");
});

it("re-checks every indexed document in the background only where the person started it", async () => {
  const { root } = makeTree();
  // the engine is shared once it is up, and the loop starts (or not) with it
  const engineUp = () => waitFor(() => getSharedEngine());

  await ready(root);
  expect((await engineUp()).reindexLoop.isRunning()).toBe(false);
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  expect(getSharedEngine()).toBeNull();

  localStorage.setItem("searchboard:reindex-loop", "on");
  await ready(root);
  expect((await engineUp()).reindexLoop.isRunning()).toBe(true);
});

it("indexes a folder when it's opened, and not again once it's indexed", async () => {
  const { root, sub } = makeTree();
  const element = await ready(root);

  toggleFolder(element, "Sub");
  await waitFor(() => element.textContent?.includes("Inner notes"));
  await waitFor(() => indexed(sub));
  await waitFor(idle);
  expect(callsFor(sub.url)).toHaveLength(1);
  expect(callsFor(sub.url)[0][1]).toMatchObject({ recursive: false });

  // closed and opened again: already indexed
  toggleFolder(element, "Sub");
  toggleFolder(element, "Sub");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(callsFor(sub.url)).toHaveLength(1);

  // and a fresh searchboard over the same tree finds both indexed
  dispose!();
  document.body.innerHTML = "";
  indexFolder.mockClear();
  const again = mount(root);
  await waitFor(() => again.querySelector(".document-list-folder"));
  await waitFor(
    () =>
      again
        .querySelector(".searchboard__filter")
        ?.getAttribute("contenteditable") === "true"
  );
  toggleFolder(again, "Sub");
  await waitFor(() => again.textContent?.includes("Inner notes"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(indexFolder).not.toHaveBeenCalled();
});

it("shows indexing progress under the search box, and nothing when idle", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  indexFolder.mockImplementation(async (_url, opts) => {
    opts?.onProgress?.(1, 3);
    await gate;
  });
  const { root } = makeTree();
  const element = await ready(root);
  toggleFolder(element, "Sub");
  const progress = await waitFor(() =>
    element.querySelector(".searchboard__progress")
  );
  expect(progress.textContent).toBe("Indexing 1/3…");
  release();
  await waitFor(idle);
});

it("has no embeddings where Tasks isn't installed, and says they need it", async () => {
  const { root } = makeTree();
  const element = mount(root);
  const label = await embeddingsToggle(element);
  expect(label.querySelector("input")!.checked).toBe(false);
  expect(label.querySelector("input")!.disabled).toBe(true);
  expect(label.textContent).toContain("need the Tasks package");
  await waitFor(() => engineIndexers().length > 0);
  expect(engineIndexers()).not.toContain(VECTOR);
});

it("turns embeddings on where Tasks is installed, even if it arrives late", async () => {
  const { root } = makeTree();
  const element = mount(root);
  const label = await embeddingsToggle(element);
  await waitFor(() => engineIndexers().length > 0);
  expect(label.querySelector("input")!.checked).toBe(false);

  installTasks();
  await waitFor(() => label.querySelector("input")!.checked);
  expect(label.textContent).not.toContain("need the Tasks package");
  await waitFor(() => engineIndexers().includes(VECTOR));
});

it("turns embeddings on at mount where Tasks is installed", async () => {
  installTasks();
  const { root } = makeTree();
  const element = await ready(root);
  const label = await embeddingsToggle(element);
  expect(label.querySelector("input")!.checked).toBe(true);
  // the opened folder's one doc, embedded through the stand-in
  toggleFolder(element, "Sub");
  await waitFor(
    () =>
      getSharedEngine()
        ?.stats()
        .perIndexer.find((ix) => ix.id === VECTOR)?.docsIndexed === 1
  );
});

it("lets the person turn embeddings off, but not on without Tasks", async () => {
  installTasks();
  localStorage.setItem("searchboard:embeddings", "off");
  const { root } = makeTree();
  const element = mount(root);
  const label = await embeddingsToggle(element);
  expect(label.querySelector("input")!.checked).toBe(false);
  await waitFor(() => engineIndexers().length > 0);
  expect(engineIndexers()).not.toContain(VECTOR);

  dispose!();
  document.body.innerHTML = "";
  unregisterPlugins(TASKS_IMPORT);
  // "on" doesn't bring the model into the tab: without Tasks there is none
  localStorage.setItem("searchboard:embeddings", "on");
  const again = mount(root);
  const label2 = await embeddingsToggle(again);
  expect(label2.querySelector("input")!.checked).toBe(false);
  await waitFor(() => engineIndexers().length > 0);
  expect(engineIndexers()).not.toContain(VECTOR);
});
