import { describe, expect, it, vi } from "vitest";
import "../test/init-wasm.ts";
import { Repo } from "@automerge/automerge-repo";
import { embedTexts, fakeVector } from "../test/fake-model.ts";
import embedTask, { docAt } from "./embed-task.ts";

vi.mock("./nomic.ts", () => import("../test/fake-model.ts"));

const ctxFor = (repo: Repo) => ({ repo: repo as any, progress: () => {} });

describe("docAt", () => {
  it("reads the document as of the heads asked, not as it is now", async () => {
    const repo = new Repo();
    const h = repo.create({ content: "first" });
    const heads = [...h.heads()];
    h.change((d: any) => {
      d.content = "second";
    });
    expect(await docAt(ctxFor(repo), h.url, heads)).toEqual({ content: "first" });
  });

  /** A handle that holds `heads` only once `arrive()` is called. */
  function lateHandle() {
    let held = false;
    const listeners = new Set<() => void>();
    const handle = {
      doc: () => ({ content: held ? "arrived" : "" }),
      view: () => ({ doc: () => ({ content: "arrived" }) }),
      containsHeads: () => held,
      on: (_: "change", fn: () => void) => listeners.add(fn),
      off: (_: "change", fn: () => void) => listeners.delete(fn),
    };
    const arrive = () => {
      held = true;
      for (const fn of [...listeners]) fn();
    };
    const ctx = { repo: { find: async () => handle }, progress: () => {} };
    return { ctx, arrive, listeners };
  }

  it("waits for heads this copy doesn't have yet", async () => {
    const { ctx, arrive, listeners } = lateHandle();
    const reading = docAt(ctx, "automerge:late", ["h1"]);
    await new Promise((r) => setTimeout(r, 10));
    expect(listeners.size).toBe(1);
    arrive();
    expect(await reading).toEqual({ content: "arrived" });
    expect(listeners.size).toBe(0);
  });

  it("gives up when they never come", async () => {
    const { ctx, listeners } = lateHandle();
    await expect(docAt(ctx, "automerge:never", ["h1"], 20)).rejects.toThrow(
      "did not reach the version asked for"
    );
    expect(listeners.size).toBe(0);
  });
});

describe("embedTask", () => {
  it("embeds a document's text for clustering", async () => {
    const repo = new Repo();
    const h = repo.create({ "@patchwork": { type: "essay" }, content: "a note about boats" });
    const out = await embedTask(
      { kind: "doc", url: h.url, heads: [...h.heads()], type: "essay" },
      ctxFor(repo)
    );
    expect(embedTexts).toHaveBeenLastCalledWith(["a note about boats"], "clustering", expect.any(Function));
    expect(out).toEqual({
      kind: "doc",
      vector: Array.from(fakeVector("a note about boats")),
      device: "wasm",
    });
  });

  it("answers no vector for a document with no text, without the model", async () => {
    embedTexts.mockClear();
    const repo = new Repo();
    const h = repo.create({ content: "" });
    const out = await embedTask(
      { kind: "doc", url: h.url, heads: [...h.heads()], type: "essay" },
      ctxFor(repo)
    );
    expect(out).toEqual({ kind: "doc", vector: null, device: null });
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it("embeds texts as given", async () => {
    const out = await embedTask(
      { kind: "texts", texts: ["sail", "hull"], purpose: "search" },
      ctxFor(new Repo())
    );
    expect(embedTexts).toHaveBeenLastCalledWith(["sail", "hull"], "search", expect.any(Function));
    expect(out).toEqual({
      kind: "texts",
      vectors: [Array.from(fakeVector("sail")), Array.from(fakeVector("hull"))],
      device: "wasm",
    });
  });
});
