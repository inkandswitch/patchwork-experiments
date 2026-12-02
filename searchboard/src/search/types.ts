import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import type { FolderDoc } from "@inkandswitch/patchwork-filesystem";
import type { PluginDescription } from "@inkandswitch/patchwork-plugins";

// ── Public types ──

export type DocMeta = { url: AutomergeUrl; name: string; type: string };

export type Indexer<T, S = unknown> = {
  version: number;

  extract(doc: unknown, meta: DocMeta): Promise<T | null>;

  /** Override engine's generic surgical write. Called inside Automerge change(). */
  persist?(stored: any, fresh: T): void;

  init?(): S;
  apply?(state: S, docUrl: AutomergeUrl, data: T | null): S;
  query?(
    query: ParsedQuery,
    state: S,
    urlSet?: Set<AutomergeUrl> | null
  ): Promise<SearchResult[]>;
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
