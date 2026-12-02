// The embedding indexer: each document's text as a nomic-embed vector, for
// search by meaning and for the embedding maps (map/). The model runs as a
// task of the Tasks package (model/embed-task.ts) where that's installed, so
// it loads in one of the person's pools and not in this worker; without Tasks
// it loads here, as before.
//
// A document is embedded again only when its text changes: the stored entry
// keeps a hash of the text the vector came from.
import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import {
  NO_TASKS,
  type DocMeta,
  type Indexer,
  type IndexerContext,
  type ParsedQuery,
  type SearchResult,
} from "../search/types.ts";
import { extractText } from "../search/text-extraction.ts";
import type { EmbedInput, EmbedOutput } from "../model/embed-task.ts";
import type { Purpose } from "../model/nomic.ts";

/** Stored as the float32s' raw bytes: Automerge has a bytes type but no typed float arrays. */
export type VectorData = { vector: Uint8Array; textHash: string };
export type VectorEntry = { vector: Float32Array; textHash: string };
export type VectorState = Map<AutomergeUrl, VectorEntry>;

/** What a tool may ask this indexer (engine.ask): texts embedded for `purpose`. */
export type EmbedQuestion = { embed: string[]; purpose: Purpose };
export type EmbedAnswer = { vectors: number[][] };

/** The types whose text the index knows how to find (search/text-extraction.ts). */
export const INDEXABLE_TYPES = new Set([
  "essay",
  "markdown",
  "tldraw",
  "file",
  "todo",
  "chat",
]);

/** The task's code, beside this worker's bundle in dist/ (esbuild/options.ts). */
const TASK_URL = () => new URL("../task/embed-task.js", import.meta.url).href;

/** A short, stable hash of a text: FNV-1a, 32 bits, as hex. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0") + text.length.toString(36);
}

const isNoTasks = (e: unknown) => e instanceof Error && e.message === NO_TASKS;

/** Embeds `texts` here, in this worker: where there are no Tasks. */
async function embedHere(texts: string[], purpose: Purpose): Promise<Float32Array[]> {
  const { embedTexts } = await import("../model/nomic.ts");
  return (await embedTexts(texts, purpose)).vectors;
}

/** Embeds `texts` as a task where Tasks is installed, here otherwise. */
async function embedTexts(
  texts: string[],
  purpose: Purpose,
  ctx: IndexerContext<VectorState>
): Promise<Float32Array[]> {
  const input: EmbedInput = { kind: "texts", texts, purpose };
  try {
    const out = (await ctx.runTask({
      importUrl: TASK_URL(),
      input,
      key: `searchboard:texts:${purpose}:${hashText(texts.join("\u0000"))}:${texts.length}`,
      needs: ["browser"],
    })) as EmbedOutput;
    if (out.kind !== "texts") throw new Error("The embedding task answered for something else.");
    return out.vectors.map((v) => new Float32Array(v));
  } catch (e) {
    if (isNoTasks(e)) return embedHere(texts, purpose);
    throw e;
  }
}

/** The vector for a document whose text is `text`, as of `meta.heads`. */
async function embedDoc(
  meta: DocMeta,
  text: string,
  textHash: string,
  ctx: IndexerContext<VectorState>
): Promise<Float32Array | null> {
  if (!meta.heads?.length) return (await embedHere([text], "clustering"))[0];
  // The task reads the document itself, at the same heads, rather than being
  // handed its text: a task is a document in the person's queue, and the text
  // has no business being copied there.
  const input: EmbedInput = { kind: "doc", url: meta.url, heads: meta.heads, type: meta.type };
  try {
    const out = (await ctx.runTask({
      importUrl: TASK_URL(),
      input,
      // the same text is one vector, whatever version it came from
      key: `searchboard:doc:${meta.url}:${textHash}`,
      needs: ["browser"],
    })) as EmbedOutput;
    if (out.kind !== "doc") throw new Error("The embedding task answered for something else.");
    return out.vector && new Float32Array(out.vector);
  } catch (e) {
    if (isNoTasks(e)) return (await embedHere([text], "clustering"))[0];
    throw e;
  }
}

function cosineSim(a: Float32Array, b: Float32Array): number {
  let dot = 0,
    normA = 0,
    normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

const asBytes = (v: Float32Array) =>
  new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();

export const vectorIndexer: Indexer<VectorData, VectorState> = {
  version: 4,

  async extract(doc, meta, ctx): Promise<VectorData | null> {
    if (!INDEXABLE_TYPES.has(meta.type)) return null;
    const text = extractText(doc, meta.type);
    if (!text.trim()) return null;
    const textHash = hashText(text);
    const known = ctx.state?.get(meta.url);
    if (known?.textHash === textHash)
      return { vector: asBytes(known.vector), textHash };
    const vector = await embedDoc(meta, text, textHash, ctx);
    return vector && { vector: asBytes(vector), textHash };
  },

  init(): VectorState {
    return new Map();
  },

  apply(state, docUrl, data): VectorState {
    if (data) {
      // copy, so the floats are aligned whatever the bytes' offset
      const bytes = data.vector.slice();
      state.set(docUrl, {
        vector: new Float32Array(bytes.buffer),
        textHash: String(data.textHash ?? ""),
      });
    } else {
      state.delete(docUrl);
    }
    return state;
  },

  async query(
    q: ParsedQuery,
    state: VectorState,
    urlSet: Set<AutomergeUrl> | null | undefined,
    ctx
  ): Promise<SearchResult[]> {
    const queryText = q.terms.join(" ");
    if (!queryText.trim() || state.size === 0) return [];

    let queryVec: Float32Array;
    try {
      [queryVec] = await embedTexts([queryText], "search", ctx);
    } catch (e) {
      console.warn("[searchboard:vector] Failed to embed query", e);
      return [];
    }

    const results: SearchResult[] = [];
    for (const [url, { vector }] of state) {
      if (urlSet && !urlSet.has(url)) continue;
      const sim = cosineSim(queryVec, vector);
      if (sim > 0.3) results.push({ docUrl: url, score: sim });
    }
    return results.sort((a, b) => b.score - a.score).slice(0, 20);
  },

  async ask(question, _state, ctx): Promise<EmbedAnswer> {
    const { embed, purpose } = question as EmbedQuestion;
    if (!Array.isArray(embed) || (purpose !== "clustering" && purpose !== "search"))
      throw new Error("Ask the embedding indexer { embed: string[], purpose }.");
    if (embed.length === 0) return { vectors: [] };
    const vectors = await embedTexts(embed, purpose, ctx);
    return { vectors: vectors.map((v) => Array.from(v)) };
  },
};
