import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import type { FolderDoc } from "@inkandswitch/patchwork-filesystem";
import type { PluginDescription } from "@inkandswitch/patchwork-plugins";

// ── Public types ──

/** A document to index. `heads` are the heads `extract` sees it at. */
export type DocMeta = {
  url: AutomergeUrl;
  name: string;
  type: string;
  heads?: string[];
};

/**
 * Work an indexer has done as a task of the Tasks package: the module at
 * `importUrl` (default export `(input, ctx)`) run on `input` in one of the
 * person's pools. Asking twice under one `key` while the first is out is
 * asking once. `needs` as the Tasks package reads them (`browser`, ...), and
 * `atOnce`: how many runs of this code one machine may have going on at once
 * (1 for code that loads a model, so that a machine loads it once).
 */
export type TaskAsk = {
  importUrl: string;
  input: unknown;
  key: string;
  needs?: string[];
  atOnce?: number;
};

/** What `runTask` rejects with where the Tasks package is not installed. */
export const NO_TASKS = "The Tasks package is not installed here.";

/**
 * What an indexer is handed besides its arguments: `runTask`, to have heavy
 * work (a model, a long computation) done as Tasks work instead of in the
 * search worker, rejecting with NO_TASKS where there are no Tasks (the engine
 * then leaves the doc for a later pass, quietly); and its own query state as
 * it is now.
 */
export type IndexerContext<S = unknown> = {
  runTask(ask: TaskAsk): Promise<unknown>;
  state: S | null;
};

export type Indexer<T, S = unknown> = {
  version: number;

  extract(doc: unknown, meta: DocMeta, ctx: IndexerContext<S>): Promise<T | null>;

  /** Override engine's generic surgical write. Called inside Automerge change(). */
  persist?(stored: any, fresh: T): void;

  init?(): S;
  apply?(state: S, docUrl: AutomergeUrl, data: T | null): S;
  query?(
    query: ParsedQuery,
    state: S,
    urlSet: Set<AutomergeUrl> | null | undefined,
    ctx: IndexerContext<S>
  ): Promise<SearchResult[]>;
  /**
   * Answers a tool's question about what this indexer knows, beyond search
   * (the embedding indexer embeds texts for the maps). Through `engine.ask`.
   */
  ask?(question: unknown, state: S, ctx: IndexerContext<S>): Promise<unknown>;
  filter?(query: ParsedQuery, state: S): Set<AutomergeUrl> | null;
};

export type ParsedQuery = {
  terms: string[];
  filters: Record<string, string>;
};

export type SearchResult = {
  docUrl: AutomergeUrl;
  score: number;
};

export type EngineStats = {
  folders: number;
  indexedFolders: number;
  unindexedFolders: number;
  indexers: number;
  trackedDocs: number;
  perIndexer: IndexerStats[];
};

export type IndexerStats = {
  id: string;
  version: number;
  docsIndexed: number;
  totalHeadsTracked: number;
  indexDocCount: number;
  totalSavedBytes: number;
  totalOps: number;
  totalChanges: number;
  perFolder: IndexDocStats[];
};

export type IndexDocStats = {
  folderUrl: AutomergeUrl;
  docsIndexed: number;
  headsTracked: number;
  savedBytes: number;
  numOps: number;
  numChanges: number;
};

export type InitProgress = {
  phase: "folders" | "indexes";
  loaded: number;
  total: number;
};

// ── Plugin registration ──

export interface IndexDescription extends PluginDescription {
  type: "patchwork:index";
}

// ── Internal types (used by engine.ts) ──

export type IndexedFolderDoc = FolderDoc & {
  "@patchwork": {
    indexes?: {
      "@engine-version"?: number;
      [indexerId: string]: AutomergeUrl | number | undefined;
    };
    [key: string]: unknown;
  };
};

export type IndexDoc = {
  "@patchwork": { type: "patchwork:index-data" };
  indexerId: string;
  indexerVersion: number;
  heads: Record<AutomergeUrl, HeadsEntry>;
  data: Record<AutomergeUrl, unknown>;
};

export type HeadsEntry = {
  current: Record<string, true>;
  past: Record<string, true>;
};
