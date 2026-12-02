// The embedding model's work as a task of the Tasks package: what the
// embedding indexer (indexers/vector.ts) asks for, so the model loads in one
// of the person's pools and not in every tab. Built on its own, everything
// bundled, as dist/task/embed-task.js (see esbuild/options.ts).
//
// A pool keeps an idle worker for its next task, and the model stays loaded
// in it (nomic.ts), so a worker loads it once.

import { extractText } from "../search/text-extraction.ts";
import { embedTexts, type Device, type ModelProgress, type Purpose } from "./nomic.ts";

export type EmbedInput =
  /** a document as of `heads` (as the repo names them), with its text extracted here */
  | { kind: "doc"; url: string; heads: string[]; type: string }
  /** texts as they are: a query, cluster labels */
  | { kind: "texts"; texts: string[]; purpose: Purpose };

export type EmbedOutput =
  | { kind: "doc"; vector: number[] | null; device: Device | null }
  | { kind: "texts"; vectors: number[][]; device: Device };

type Handle = {
  doc(): unknown;
  view(heads: string[]): { doc(): unknown };
  containsHeads(heads: string[]): boolean;
  on(event: "change", fn: () => void): void;
  off(event: "change", fn: () => void): void;
};

type Ctx = {
  repo: { find(url: string): Promise<Handle> };
  progress(value: unknown): void;
  signal?: AbortSignal;
};

/** How long a document may take to reach `heads` here before the task gives up. */
export const HEADS_WAIT_MS = 60_000;

/**
 * The document as of `heads`, once this machine has them: the pool's copy can
 * be behind the tab that asked.
 */
export async function docAt(
  ctx: Ctx,
  url: string,
  heads: string[],
  waitMs = HEADS_WAIT_MS
): Promise<unknown> {
  const handle = await ctx.repo.find(url);
  // A view at heads this copy lacks doesn't fail: it quietly leaves those
  // changes out. So it's taken only once every change `heads` names is here.
  const read = () =>
    handle.containsHeads(heads) ? { doc: handle.view(heads).doc() } : null;
  const now = read();
  if (now) return now.doc;
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      handle.off("change", onChange);
      ctx.signal?.removeEventListener("abort", onAbort);
    };
    const onChange = () => {
      const got = read();
      if (!got) return;
      done();
      resolve(got.doc);
    };
    const onAbort = () => {
      done();
      reject(new Error("The task was cancelled"));
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error(`${url} did not reach the version asked for here.`));
    }, waitMs);
    handle.on("change", onChange);
    ctx.signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export default async function embedTask(
  input: EmbedInput,
  ctx: Ctx
): Promise<EmbedOutput> {
  const onProgress = (p: ModelProgress) => ctx.progress(p);
  if (input.kind === "doc") {
    const doc = await docAt(ctx, input.url, input.heads);
    const text = extractText(doc, input.type);
    if (!text.trim()) return { kind: "doc", vector: null, device: null };
    const { vectors, device } = await embedTexts([text], "clustering", onProgress);
    return { kind: "doc", vector: Array.from(vectors[0]), device };
  }
  const { vectors, device } = await embedTexts(input.texts, input.purpose, onProgress);
  return { kind: "texts", vectors: vectors.map((v) => Array.from(v)), device };
}
