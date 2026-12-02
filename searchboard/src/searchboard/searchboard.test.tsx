import { afterEach, beforeAll, expect, it } from "vitest";
import "../test/init-wasm.ts";
// The full entry initialises the automerge wasm that the /slim imports share.
import { Repo } from "@automerge/automerge-repo";
import type { AutomergeUrl, DocHandle } from "@automerge/automerge-repo/slim";
import { registerPlugins } from "@inkandswitch/patchwork-plugins";
import type { FolderDoc } from "@inkandswitch/patchwork-filesystem";
import { render } from "solid-js/web";
import { setDefaultIndexerClient } from "../search/indexer-client.ts";
import { createInProcessClient } from "../search/indexer-client-in-process.ts";
import { Searchboard } from "./searchboard.tsx";

beforeAll(() => {
  // no workers here: run the indexers in-process
  setDefaultIndexerClient(createInProcessClient);
  registerPlugins(
    [
      {
        type: "patchwork:datatype",
        id: "md",
        name: "Markdown",
        load: async () => ({ init() {}, getTitle: () => "Untitled" }),
      },
    ] as any,
    "test://searchboard"
  );
});

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.innerHTML = "";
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

async function setup() {
  const repo = new Repo();
  const note = repo.create({
    "@patchwork": { type: "md" },
    content: "the quick brown fox jumps over the lazy dog",
  });
  const other = repo.create({
    "@patchwork": { type: "md" },
    content: "an entirely unrelated shopping list",
  });
  const folder = repo.create({
    "@patchwork": { type: "folder" },
    title: "Root",
    docs: [
      { name: "Fox notes", type: "md", url: note.url },
      { name: "Groceries", type: "md", url: other.url },
    ],
  }) as unknown as DocHandle<FolderDoc>;

  const element = Object.assign(document.createElement("div"), { repo });
  document.body.append(element);
  dispose = render(
    () => (
      <Searchboard
        handle={folder as DocHandle<any>}
        repo={repo}
        element={element as any}
      />
    ),
    element
  );
  return { repo, element, folder, noteUrl: note.url as AutomergeUrl };
}

function search(element: HTMLElement, text: string) {
  const input = element.querySelector<HTMLElement>(".searchboard__filter")!;
  input.textContent = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("renders the folder's documents under a search box", async () => {
  const { element } = await setup();
  await waitFor(() => element.textContent?.includes("Fox notes"));
  expect(element.textContent).toContain("Groceries");
  expect(element.querySelector(".searchboard__filter")).not.toBeNull();
});

it("indexes the folder and finds documents by their contents", async () => {
  const { element } = await setup();
  await waitFor(() => element.textContent?.includes("Fox notes"));

  // engine init finishes when the input becomes editable
  await waitFor(
    () =>
      element
        .querySelector(".searchboard__filter")
        ?.getAttribute("contenteditable") === "true"
  );

  element
    .querySelector<HTMLButtonElement>(".searchboard__index-toggle")!
    .click();
  const indexButton = await waitFor(() =>
    [...element.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Index everything" && !b.disabled
    )
  );
  indexButton.click();
  await waitFor(() => element.textContent?.includes("Done!"));

  search(element, "lazy dog");
  const results = await waitFor(() =>
    element.querySelector(".searchboard__results")
  );
  await waitFor(() => results.textContent?.includes("Fox notes"));
  expect(results.textContent).not.toContain("Groceries");

  search(element, "");
  await waitFor(() => !element.querySelector(".searchboard__results"));
  expect(element.textContent).toContain("Groceries");
});
