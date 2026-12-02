import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import type {
  Indexer,
  DocMeta,
  ParsedQuery,
  SearchResult,
} from "../search/types.ts";
import { extractText } from "../search/text-extraction.ts";

// Stored as the float32s' raw bytes: Automerge has a bytes type but no typed
// float arrays.
type VectorData = { vector: Uint8Array };
type VectorState = Map<AutomergeUrl, Float32Array>;

const MODEL_ID = "nomic-ai/nomic-embed-text-v1.5";
const EMBED_DIM = 768;
const TASK_PREFIX = "clustering: ";
const SEARCH_PREFIX = "search_query: ";
const MAX_TOKENS_WEBGPU = 8192;
const MAX_TOKENS_WASM = 2048;

let tokenizerInstance: any = null;
let modelInstance: any = null;
let activeDevice: "webgpu" | "wasm" = "wasm";
let loadPromise: Promise<{ tokenizer: any; model: any }> | null = null;

async function loadModel(): Promise<{ tokenizer: any; model: any }> {
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const { AutoTokenizer, AutoModel } = await import(
      "@huggingface/transformers"
    );

    if (!tokenizerInstance) {
      tokenizerInstance = await AutoTokenizer.from_pretrained(MODEL_ID);
    }

    if (!modelInstance) {
      const attempts: { device: "webgpu" | "wasm"; dtype: "fp32" | "q8" }[] = [
        { device: "webgpu", dtype: "fp32" },
        { device: "wasm", dtype: "q8" },
      ];

      for (const attempt of attempts) {
        try {
          modelInstance = await AutoModel.from_pretrained(MODEL_ID, {
            device: attempt.device,
            dtype: attempt.dtype,
          });
          activeDevice = attempt.device;
          console.log(
            `[searchboard:vector] Model loaded on ${attempt.device} (${attempt.dtype})`,
          );
          break;
        } catch (e) {
          console.warn(
            `[searchboard:vector] Failed ${attempt.device}/${attempt.dtype}:`,
            e,
          );
          if (attempt.device === "wasm") throw e;
        }
      }
    }

    return { tokenizer: tokenizerInstance, model: modelInstance };
  })();

  return loadPromise;
}

async function embed(text: string, prefix: string): Promise<Float32Array> {
  const { tokenizer, model } = await loadModel();
  const { mean_pooling, layer_norm } = await import(
    "@huggingface/transformers"
  );

  const maxLength =
    activeDevice === "webgpu" ? MAX_TOKENS_WEBGPU : MAX_TOKENS_WASM;
  const inputs = tokenizer(prefix + text, {
    padding: true,
    truncation: true,
    max_length: maxLength,
  });
  const { last_hidden_state } = await model(inputs);
  const pooled = mean_pooling(last_hidden_state, inputs.attention_mask);
  const normed = layer_norm(pooled, [EMBED_DIM]);
  const final = normed.normalize(2, -1);
  return new Float32Array(final.data as Float32Array);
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

const INDEXABLE_TYPES = new Set(["essay", "markdown", "tldraw"]);

export const vectorIndexer: Indexer<VectorData, VectorState> = {
  version: 3,

  async extract(doc: unknown, meta: DocMeta): Promise<VectorData | null> {
    if (!INDEXABLE_TYPES.has(meta.type)) return null;
    const text = extractText(doc, meta.type);
    if (!text.trim()) return null;
    const vec = await embed(text, TASK_PREFIX);
    return {
      vector: new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength),
    };
  },

  init(): VectorState {
    return new Map();
  },

  apply(
    state: VectorState,
    docUrl: AutomergeUrl,
    data: VectorData | null,
  ): VectorState {
    if (data) {
      // copy, so the floats are aligned whatever the bytes' offset
      const bytes = data.vector.slice();
      state.set(docUrl, new Float32Array(bytes.buffer));
    } else {
      state.delete(docUrl);
    }
    return state;
  },

  async query(
    q: ParsedQuery,
    state: VectorState,
    urlSet?: Set<AutomergeUrl> | null,
  ): Promise<SearchResult[]> {
    if (q.terms.length === 0) return [];

    const queryText = q.terms.join(" ");
    if (!queryText.trim()) return [];

    let queryVec: Float32Array;
    try {
      queryVec = await embed(queryText, SEARCH_PREFIX);
    } catch (e) {
      console.warn("[searchboard:vector] Failed to embed query", e);
      return [];
    }

    const results: SearchResult[] = [];
    for (const [url, vec] of state) {
      if (urlSet && !urlSet.has(url)) continue;
      const sim = cosineSim(queryVec, vec);
      if (sim > 0.3) {
        results.push({ docUrl: url, score: sim });
      }
    }

    return results.sort((a, b) => b.score - a.score).slice(0, 20);
  },
};
