// The embedding model, nomic-embed-text v1.5 through transformers.js: WebGPU
// at full precision where there is a GPU, wasm with 8-bit weights otherwise.
// It is loaded once per JS context and kept: in a Tasks pool's worker (see
// embed-task.ts), or in the search worker where Tasks isn't installed.
//
// Nothing here touches the DOM, so it runs in any worker.

export const MODEL_ID = "nomic-ai/nomic-embed-text-v1.5";
export const EMBED_DIM = 768;

/**
 * What a text is embedded for. nomic is trained with a task prefix: documents
 * and the phrases that label clusters are embedded for clustering, a query
 * for search, and the two compare.
 */
export type Purpose = "clustering" | "search";
const PREFIX: Record<Purpose, string> = {
  clustering: "clustering: ",
  search: "search_query: ",
};

/**
 * How much of a text the model reads. nomic takes up to 8192 tokens, but its
 * attention holds a seq² matrix per head (12 × 8192² floats is 3 GB), which
 * takes the tab down; 2048 tokens is 200 MB. The text is cut to MAX_CHARS
 * first, so the tokenizer doesn't chew through what it would throw away
 * (tokens run 3–5 characters).
 */
export const MAX_TOKENS = 2048;
export const MAX_CHARS = 16_000;

/** What the model is given for `text`: its purpose's prefix and the start of it. */
export function modelInput(text: string, purpose: Purpose): string {
  return PREFIX[purpose] + text.slice(0, MAX_CHARS);
}

export type Device = "webgpu" | "wasm";

/** What loading says as it goes: the model's files as they download. */
export type ModelProgress = { phase: "loading-model" | "embedding"; detail?: string };

let loading: Promise<{ tokenizer: any; model: any; device: Device }> | null =
  null;

function load(onProgress?: (p: ModelProgress) => void) {
  loading ??= (async () => {
    const { AutoTokenizer, AutoModel } = await import(
      "@huggingface/transformers"
    );
    const progress_callback = (p: any) => {
      if (p?.status === "progress" && p.file)
        onProgress?.({
          phase: "loading-model",
          detail: `${p.file} ${Math.round(p.progress ?? 0)}%`,
        });
    };
    const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID, {
      progress_callback,
    });
    const attempts: { device: Device; dtype: "fp32" | "q8" }[] = [
      { device: "webgpu", dtype: "fp32" },
      { device: "wasm", dtype: "q8" },
    ];
    for (const { device, dtype } of attempts) {
      try {
        const model = await AutoModel.from_pretrained(MODEL_ID, {
          device,
          dtype,
          progress_callback,
          // errors only: on WebGPU it warns, as it loads, that it runs the
          // shape arithmetic on the CPU, which it does on purpose
          session_options: { logSeverityLevel: 3 },
        });
        console.log(`[searchboard:model] loaded on ${device} (${dtype})`);
        return { tokenizer, model, device };
      } catch (e) {
        console.warn(`[searchboard:model] ${device}/${dtype} failed`, e);
        if (device === "wasm") throw e;
      }
    }
    throw new Error("unreachable");
  })();
  // a failed load is tried again next time
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

/** Embeds each text for `purpose`: unit vectors of EMBED_DIM floats. */
export async function embedTexts(
  texts: string[],
  purpose: Purpose,
  onProgress?: (p: ModelProgress) => void
): Promise<{ vectors: Float32Array[]; device: Device }> {
  const { tokenizer, model, device } = await load(onProgress);
  const { mean_pooling, layer_norm } = await import(
    "@huggingface/transformers"
  );
  const vectors: Float32Array[] = [];
  // one at a time: texts differ wildly in length, and padding a batch to
  // the longest costs more than it saves
  for (let i = 0; i < texts.length; i++) {
    onProgress?.({ phase: "embedding", detail: `${i + 1}/${texts.length}` });
    const inputs = tokenizer(modelInput(texts[i], purpose), {
      padding: true,
      truncation: true,
      max_length: MAX_TOKENS,
    });
    const { last_hidden_state } = await model(inputs);
    const pooled = mean_pooling(last_hidden_state, inputs.attention_mask);
    const normed = layer_norm(pooled, [EMBED_DIM]).normalize(2, -1);
    vectors.push(new Float32Array(normed.data as Float32Array));
  }
  return { vectors, device };
}
