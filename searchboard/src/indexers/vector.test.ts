import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import { NO_TASKS, type DocMeta, type TaskAsk } from "../search/types.ts";
import { embedTexts, fakeVector } from "../test/fake-model.ts";
import { hashText, vectorIndexer, type VectorState } from "./vector.ts";

vi.mock("../model/nomic.ts", () => import("../test/fake-model.ts"));

const url = "automerge:essay1" as AutomergeUrl;
const meta = (heads = ["h1"]): DocMeta => ({ url, name: "Essay", type: "essay", heads });
const essay = (content: string) => ({ content });
const floats = (bytes: Uint8Array) => new Float32Array(bytes.slice().buffer);

/** A context whose tasks are answered by `answer`, recording what was asked. */
function context(answer: (ask: TaskAsk) => unknown, state: VectorState | null = null) {
  const asked: TaskAsk[] = [];
  return {
    asked,
    ctx: {
      state,
      runTask: async (ask: TaskAsk) => {
        asked.push(ask);
        return answer(ask);
      },
    },
  };
}

const answerDoc = (vector: Float32Array | null) => () => ({
  kind: "doc",
  vector: vector && Array.from(vector),
  device: "webgpu",
});

beforeEach(() => {
  embedTexts.mockClear();
});

describe("vectorIndexer.extract", () => {
  it("asks a task for the document at its heads, keyed by its text, needing a browser", async () => {
    const v = fakeVector("one");
    const { asked, ctx } = context(answerDoc(v));
    const data = await vectorIndexer.extract(essay("Hello there"), meta(["h1", "h2"]), ctx);

    expect(asked).toHaveLength(1);
    expect(asked[0].input).toEqual({ kind: "doc", url, heads: ["h1", "h2"], type: "essay" });
    expect(asked[0].key).toBe(`searchboard:doc:${url}:${hashText("Hello there")}`);
    expect(asked[0].needs).toEqual(["browser"]);
    expect(asked[0].importUrl).toMatch(/\/task\/embed-task\.js$/);
    // the text itself never goes into the task
    expect(JSON.stringify(asked[0])).not.toContain("Hello there");

    expect(data!.textHash).toBe(hashText("Hello there"));
    expect(floats(data!.vector)).toEqual(v);
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it("keeps the vector it has when the text hasn't changed, asking nothing", async () => {
    const v = fakeVector("kept");
    const state: VectorState = new Map([
      [url, { vector: v, textHash: hashText("Same words") }],
    ]);
    const { asked, ctx } = context(answerDoc(fakeVector("new")), state);
    const data = await vectorIndexer.extract(essay("Same words"), meta(["h9"]), ctx);
    expect(asked).toHaveLength(0);
    expect(floats(data!.vector)).toEqual(v);
  });

  it("embeds again when the text has changed", async () => {
    const state: VectorState = new Map([
      [url, { vector: fakeVector("old"), textHash: hashText("Old words") }],
    ]);
    const { asked, ctx } = context(answerDoc(fakeVector("new")), state);
    const data = await vectorIndexer.extract(essay("New words"), meta(), ctx);
    expect(asked).toHaveLength(1);
    expect(floats(data!.vector)).toEqual(fakeVector("new"));
  });

  it("never runs the model itself: without Tasks the doc waits", async () => {
    const { ctx } = context(() => {
      throw new Error(NO_TASKS);
    });
    await expect(vectorIndexer.extract(essay("No pool here"), meta(), ctx)).rejects.toThrow(NO_TASKS);
    expect(await vectorIndexer.query!({ terms: ["pool"], filters: {} }, new Map([
      ["automerge:x" as AutomergeUrl, { vector: fakeVector("pool"), textHash: "h" }],
    ]), null, ctx)).toEqual([]);
    await expect(vectorIndexer.ask!({ embed: ["a"], purpose: "clustering" }, new Map(), ctx)).rejects.toThrow(NO_TASKS);
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it("does not fall back to the worker when a task fails: the engine tries again later", async () => {
    const { ctx } = context(() => {
      throw new Error("the pool's worker crashed");
    });
    await expect(vectorIndexer.extract(essay("Text"), meta(), ctx)).rejects.toThrow("crashed");
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it("embeds a type with no text rule by every string it holds", async () => {
    const { asked, ctx } = context(answerDoc(fakeVector("cube")));
    const scad = { source: "cube(10);", "@patchwork": { type: "openscad" } };
    const data = await vectorIndexer.extract(scad, { ...meta(), type: "openscad" }, ctx);
    expect(asked).toHaveLength(1);
    // the doc's own strings, not Patchwork's metadata
    expect(data!.textHash).toBe(hashText("cube(10);"));
  });

  it("skips documents with no text", async () => {
    const { asked, ctx } = context(answerDoc(fakeVector("x")));
    expect(await vectorIndexer.extract(essay("   "), meta(), ctx)).toBeNull();
    expect(await vectorIndexer.extract({ bytes: new Uint8Array(4) }, { ...meta(), type: "image" }, ctx)).toBeNull();
    expect(asked).toHaveLength(0);
  });
});

describe("vectorIndexer.apply", () => {
  it("keeps the vector and the hash of its text", () => {
    const v = fakeVector("stored");
    const state = vectorIndexer.apply!(new Map(), url, {
      vector: new Uint8Array(v.buffer),
      textHash: "abc",
    });
    expect(state.get(url)).toEqual({ vector: v, textHash: "abc" });
    expect(vectorIndexer.apply!(state, url, null).has(url)).toBe(false);
  });
});

describe("vectorIndexer.ask and query", () => {
  it("embeds texts as one task for the purpose asked", async () => {
    const { asked, ctx } = context((ask) => ({
      kind: "texts",
      vectors: (ask.input as { texts: string[] }).texts.map((t) => Array.from(fakeVector(t))),
      device: "wasm",
    }));
    const answer = (await vectorIndexer.ask!(
      { embed: ["alpha", "beta"], purpose: "clustering" },
      new Map(),
      ctx
    )) as { vectors: number[][] };
    expect(asked).toHaveLength(1);
    expect(asked[0].input).toEqual({ kind: "texts", texts: ["alpha", "beta"], purpose: "clustering" });
    expect(answer.vectors.map((v) => new Float32Array(v))).toEqual([
      fakeVector("alpha"),
      fakeVector("beta"),
    ]);
  });

  it("finds documents near the query, embedded for search", async () => {
    const state: VectorState = new Map([
      ["automerge:fox" as AutomergeUrl, { vector: fakeVector("quick brown fox"), textHash: "a" }],
      ["automerge:tax" as AutomergeUrl, { vector: fakeVector("zzz qqq"), textHash: "b" }],
    ]);
    const { asked, ctx } = context((ask) => ({
      kind: "texts",
      vectors: (ask.input as { texts: string[] }).texts.map((t) => Array.from(fakeVector(t))),
      device: "wasm",
    }), state);
    const results = await vectorIndexer.query!({ terms: ["brown", "fox"], filters: {} }, state, null, ctx);
    expect((asked[0].input as { purpose: string }).purpose).toBe("search");
    expect(results.map((r) => r.docUrl)).toEqual(["automerge:fox"]);
  });
});
