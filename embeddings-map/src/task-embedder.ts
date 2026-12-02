// Where the Embeddings Map's model runs. With the Tasks package installed it
// runs as work on the person's own queue (embed-task.ts, in a browser pool's
// run worker), so the page never loads the ~550 MB model; without it, in the
// page, as before. The task client is the Tasks package's library
// "tasks-next", from the plugin registry: nothing of that package is imported.

import type { Repo } from '@automerge/automerge-repo';
import { getRegistry } from '@inkandswitch/patchwork-plugins';
import { hashString, inPageEmbedder, type Embedder, type EmbedProgress } from './embeddings';
import type { EmbedInput, EmbedOutput, EmbedTaskProgress } from './embed-task';

export const TASKS_LIBRARY = 'tasks-next';

/** The parts of the task client used here. */
export interface TaskClient {
  doWork(
    repo: Repo,
    request: { importUrl: string; input: EmbedInput; key: string; needs?: string[] },
    options?: { onProgress?: (view: { progress?: unknown }) => void },
  ): Promise<unknown>;
  inSamePackage(fromUrl: string, path: string): string | null;
}

/**
 * The task's code: the package's dist/embed-task.js named by the package's
 * automerge url, which any of the person's browsers can import; or, loaded
 * from anywhere else (a dev server), the built file by this site's url, which
 * only this browser's pool can reach (doWork asks for it there).
 */
export function embedTaskUrl(tasks: TaskClient, here = import.meta.url): string {
  // this module is built into dist/assets/, beside which is dist/embed-task.js
  return tasks.inSamePackage(here, 'dist/embed-task.js') ?? new URL(/* @vite-ignore */ '../embed-task.js', here).href;
}

/**
 * Runs `fn`s one after another, so this page has at most one embedding task
 * out at a time, and the pool reuses the one worker that has the model.
 */
function serially() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = tail.then(fn, fn);
    tail = next.catch(() => undefined);
    return next;
  };
}

export function taskEmbedder(repo: Repo, tasks: TaskClient, importUrl = embedTaskUrl(tasks)): Embedder {
  const inTurn = serially();
  // Only a browser's pool: the model needs WebGPU or the browser's wasm build.
  const needs = ['browser'];
  const ask = (input: EmbedInput, key: string, onProgress?: (p: EmbedProgress) => void) =>
    inTurn(
      () =>
        tasks.doWork(repo, { importUrl, input, key, needs }, {
          onProgress: (view) => {
            const p = view.progress as EmbedTaskProgress | undefined;
            if (p?.phase && onProgress) onProgress({ phase: p.phase, detail: p.detail, current: 0, total: 0 });
          },
        }) as Promise<EmbedOutput>,
    );

  return {
    async embedDoc(leaf, rule, textHash, onProgress) {
      // Keyed by what is embedded, so the same text is asked once while its task is out.
      const out = await ask({ kind: 'doc', leaf, rule }, `embeddings-map:doc:${leaf.doc.url}:${textHash}`, onProgress);
      if (out.kind !== 'doc') throw new Error('The embedding task answered for something else.');
      return out.embedding;
    },
    async embedTexts(texts, purpose) {
      const key = `embeddings-map:texts:${purpose}:${hashString(texts.join('\u0000'))}:${texts.length}`;
      const out = await ask({ kind: 'texts', texts, purpose }, key);
      if (out.kind !== 'texts') throw new Error('The embedding task answered for something else.');
      return out.vectors;
    },
  };
}

/**
 * The embedder to use now: the Tasks package's where it is installed in this
 * browser, otherwise the page's own model.
 */
export async function embedderFor(repo: Repo): Promise<Embedder> {
  const libraries = getRegistry('patchwork:library');
  if (libraries.has(TASKS_LIBRARY)) {
    try {
      const loaded = await libraries.load(TASKS_LIBRARY);
      if (loaded?.module) return taskEmbedder(repo, loaded.module as TaskClient);
    } catch (e) {
      console.warn('[embeddings-map] The Tasks library did not load; embedding in the page.', e);
    }
  }
  return inPageEmbedder(repo);
}
