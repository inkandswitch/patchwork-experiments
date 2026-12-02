// Embedding as work for the Tasks package: what the Embeddings Map asks for
// when Tasks is installed (task-embedder.ts), so the model loads in a pool's
// run worker and not in the page. Built on its own as dist/embed-task.js.
//
// It touches no DOM. The model stays loaded in the worker's copy of
// embeddings.ts, and the pool keeps an idle worker for its next task, so a
// worker loads it once; the asker asks one at a time so that one worker is
// the only one that does.

import type { Repo } from '@automerge/automerge-repo';
import {
  embedDocLoaded,
  embedLoaded,
  type Device,
  type DocEmbedding,
  type EmbedProgress,
  type Purpose,
  getActiveDevice,
} from './embeddings';
import type { LeafDoc } from './tool';

export type EmbedInput =
  | { kind: 'doc'; leaf: LeafDoc; rule?: string }
  | { kind: 'texts'; texts: string[]; purpose: Purpose };

export type EmbedOutput =
  | { kind: 'doc'; embedding: DocEmbedding | null }
  | { kind: 'texts'; vectors: number[][]; device: Device };

type Ctx = { repo: Repo; progress(value: unknown): void };

/** What `ctx.progress` carries: the model's download, as the page shows it. */
export type EmbedTaskProgress = Pick<EmbedProgress, 'phase' | 'detail'>;

export default async function embedTask(input: EmbedInput, ctx: Ctx): Promise<EmbedOutput> {
  const onProgress = (p: EmbedProgress) => {
    const said: EmbedTaskProgress = { phase: p.phase, detail: p.detail };
    ctx.progress(said);
  };
  if (input.kind === 'doc') {
    return { kind: 'doc', embedding: await embedDocLoaded(ctx.repo, input.leaf, input.rule, onProgress) };
  }
  const vectors = await embedLoaded(input.texts, input.purpose, onProgress);
  return { kind: 'texts', vectors, device: getActiveDevice() };
}
