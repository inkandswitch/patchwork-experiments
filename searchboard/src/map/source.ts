// Where the maps get their vectors: the searchboard's embedding index, through
// an engine of their own that runs only that indexer. Indexing a folder here
// writes the same index documents the searchboard reads, so a folder mapped
// once is searchable by meaning, and the other way round; the model runs as
// Tasks work wherever the index runs it (indexers/vector.ts).
import type { AutomergeUrl, Repo } from "@automerge/automerge-repo/slim";
import type { DocLink } from "@inkandswitch/patchwork-filesystem";
import { IndexEngine } from "../search/engine.ts";
import { TEXT_TYPES, extractText } from "../search/text-extraction.ts";
import type { EmbedAnswer, VectorState } from "../indexers/vector.ts";
import type { Purpose } from "../model/nomic.ts";

export const VECTOR_INDEXER = "nomic-embed-1.5";
/** The types the embedding index embeds. */
export const INDEXABLE_TYPES = TEXT_TYPES;

export type LeafDoc = {
  doc: DocLink;
  path: string[];
};

/** Texts embedded for `purpose`, by the index's model. */
export type Embed = (texts: string[], purpose: Purpose) => Promise<number[][]>;

/** An engine over `folderUrl` and everything in it, reading its embedding index. */
export async function openIndex(folderUrl: AutomergeUrl, repo: Repo): Promise<IndexEngine> {
  const engine = new IndexEngine({ onlyIndexers: [VECTOR_INDEXER] });
  await engine.init(folderUrl, repo);
  return engine;
}

/** The vectors the index has for `leaves` now. */
export async function vectorsOf(
  engine: IndexEngine,
  leaves: LeafDoc[]
): Promise<Map<AutomergeUrl, number[]>> {
  const state = await engine.getState<VectorState>(VECTOR_INDEXER);
  const vectors = new Map<AutomergeUrl, number[]>();
  for (const leaf of leaves) {
    const entry = state?.get(leaf.doc.url);
    if (entry) vectors.set(leaf.doc.url, Array.from(entry.vector));
  }
  return vectors;
}

/** The vector the index has for `url` once it has looked at the document again. */
export async function reindexed(
  engine: IndexEngine,
  url: AutomergeUrl
): Promise<number[] | null> {
  await engine.indexDoc(url);
  const entry = (await engine.getState<VectorState>(VECTOR_INDEXER))?.get(url);
  return entry ? Array.from(entry.vector) : null;
}

/** Each leaf's text as the index reads it, for naming clusters. */
export async function textsOf(
  repo: Repo,
  leaves: LeafDoc[]
): Promise<Map<AutomergeUrl, string>> {
  const texts = new Map<AutomergeUrl, string>();
  await Promise.all(
    leaves.map(async (leaf) => {
      try {
        const doc = (await repo.find(leaf.doc.url)).doc();
        texts.set(leaf.doc.url, extractText(doc, leaf.doc.type));
      } catch (e) {
        console.warn(`[embeddings-map] couldn't read ${leaf.doc.name}`, e);
      }
    })
  );
  return texts;
}

/** Embedding through the index's model, as the index runs it. */
export function embedderOf(engine: IndexEngine): Embed {
  return async (texts, purpose) =>
    ((await engine.ask(VECTOR_INDEXER, { embed: texts, purpose })) as EmbedAnswer)
      .vectors;
}
