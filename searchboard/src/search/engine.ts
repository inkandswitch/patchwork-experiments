import {
  type AutomergeUrl,
  type DocHandle,
  Repo,
} from "@automerge/automerge-repo/slim";
import * as Automerge from "@automerge/automerge/slim";
import { ImmutableString } from "@automerge/automerge/slim";
import { getRegistry } from "@inkandswitch/patchwork-plugins";
import EventEmitter from "eventemitter3";
import { parseQuery } from "./query-parser.ts";
import { createDefaultClient, type IndexerClient } from "./indexer-client.ts";
import type { IndexerInfo } from "./indexer-service.ts";
import { decodeValue, isPlainObject } from "./codec.ts";
import { taskRunner } from "./tasks.ts";
import { NO_TASKS } from "./types.ts";
import type {
  IndexDescription,
  IndexedFolderDoc,
  IndexDoc,
  HeadsEntry,
  DocMeta,
  ParsedQuery,
  SearchResult,
  EngineStats,
  IndexerStats,
  IndexDocStats,
  InitProgress,
} from "./types.ts";

// ── Constants ──

const ENGINE_VERSION = 4;
const DOC_LOAD_TIMEOUT_MS = 30_000;
// The background loop walks every indexed doc, one at a time, waiting for the
// browser to be idle before each and pausing between them; once through, it
// rests before the next pass. It runs only where something starts it: a pass
// leaves every one of those documents loaded in the Repo it was given.
const REINDEX_PASS_REST_MS = 5 * 60_000;
const REINDEX_DOC_PAUSE_MS = 500;
const COMPACT_OPS_THRESHOLD = 2_000_000;

const log = (...args: unknown[]) =>
  console.log("[searchboard:engine]", ...args);
const warn = (...args: unknown[]) =>
  console.warn("[searchboard:engine]", ...args);

// ── Internal types ──

type IndexerEntry = IndexerInfo;

type FolderInfo = {
  url: AutomergeUrl;
  handle: DocHandle<IndexedFolderDoc>;
  indexHandles: Map<string, DocHandle<IndexDoc>>;
  pendingIndexes: { indexerId: string; url: AutomergeUrl }[];
  indexed: boolean;
  /** in-flight ensureIndexHandles, so concurrent callers share one creation */
  ensuring?: Promise<void>;
};

type ExtractCache = Map<string, unknown>;

// ── Utilities ──

const PW = "@patchwork" as const;

function getIndexes(f: any): Record<string, any> | undefined {
  return f[PW]?.indexes;
}

function ensureIndexes(f: any): Record<string, any> {
  if (!f[PW]) f[PW] = {};
  if (!f[PW].indexes) f[PW].indexes = {};
  return f[PW].indexes;
}

function yieldToMain(): Promise<void> {
  return new Promise((r) => {
    const mc = new MessageChannel();
    mc.port1.onmessage = () => r();
    mc.port2.postMessage(undefined);
  });
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, rej) =>
      setTimeout(() => rej(new Error(`Timed out: ${label} (${ms}ms)`)), ms)
    ),
  ]);
}

function whenIdle(): Promise<void> {
  return new Promise((r) =>
    typeof requestIdleCallback === "function"
      ? requestIdleCallback(() => r(), { timeout: 5_000 })
      : setTimeout(r, 0)
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const decode = (v: unknown) => decodeValue(v, (s) => new ImmutableString(s));

function shuffleArray<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function surgicalMerge(stored: any, fresh: Record<string, any>): void {
  for (const [k, v] of Object.entries(fresh)) {
    if (stored[k] !== v) stored[k] = v;
  }
  for (const k of Object.keys(stored)) {
    if (!(k in fresh)) delete stored[k];
  }
}

// ── Heads tracking ──

// AUTOMERGE-FUTURE: shouldProceedWithIndexing requires the full materialized
// document to call getHeads/hasHeads. A heads-only query on the DocHandle
// (without full doc materialization) would make staleness checks much cheaper,
// especially for the background reindex loop.
function shouldProceedWithIndexing(
  doc: Automerge.Doc<unknown>,
  headsEntry: HeadsEntry | undefined
): boolean {
  if (!headsEntry) return true;
  const docHeads = Automerge.getHeads(doc);
  if (docHeads.every((h) => headsEntry.past[h])) return false;
  const storedCurrent = Object.keys(
    headsEntry.current
  ) as unknown as Automerge.Heads;
  return Automerge.hasHeads(doc, storedCurrent);
}

function applyHeadsUpdate(
  mutableHeads: any,
  docUrl: AutomergeUrl,
  heads: string[]
): void {
  if (!mutableHeads[docUrl]) mutableHeads[docUrl] = {};
  const entry = mutableHeads[docUrl];
  if (!entry.past) entry.past = {};
  if (entry.current) {
    for (const h of Object.keys(entry.current)) entry.past[h] = true;
  }
  for (const h of heads) entry.past[h] = true;
  const ck = entry.current ? Object.keys(entry.current) : [];
  if (ck.length !== heads.length || !heads.every((h) => entry.current?.[h])) {
    const nc: Record<string, true> = {};
    for (const h of heads) nc[h] = true;
    entry.current = nc;
  }
}

function recordSeenHeads(
  mutableHeads: any,
  docUrl: AutomergeUrl,
  heads: string[]
): void {
  const entry = mutableHeads[docUrl];
  if (!entry) return;
  if (!entry.past) entry.past = {};
  for (const h of heads) entry.past[h] = true;
}

// ── IndexEngine ──

export interface EngineEvents {
  indexed: (docUrl: AutomergeUrl) => void;
  stateChanged: (indexerId: string) => void;
}

export class IndexEngine extends EventEmitter<EngineEvents> {
  private repo!: Repo;
  private client: IndexerClient;
  private indexers: IndexerEntry[] = [];
  private folders = new Map<AutomergeUrl, FolderInfo>();
  private reverseLookup = new Map<AutomergeUrl, Set<AutomergeUrl>>();
  private cleanups: (() => void)[] = [];
  private destroyed = false;
  private reindexRunning = false;

  readonly versionWarning: string | null = null;

  private options: { optionalIndexers?: string[]; onlyIndexers?: string[] };

  /**
   * `optionalIndexers`: opt-in built-ins to run too (the embedding model).
   * `onlyIndexers`: run these and no others (a tool that reads one index).
   * `client`: where the indexers run; the search worker unless given.
   */
  constructor(
    options: {
      optionalIndexers?: string[];
      onlyIndexers?: string[];
      client?: IndexerClient;
    } = {}
  ) {
    super();
    this.options = options;
    this.client = options.client ?? createDefaultClient();
  }

  // ── Init / Destroy ──

  async init(
    rootUrl: AutomergeUrl,
    repo: Repo,
    onProgress?: (p: InitProgress) => void
  ): Promise<void> {
    this.repo = repo;
    this.client.setTaskRunner(taskRunner(repo));
    const t0 = performance.now();

    try {
      await this.loadIndexerPlugins();
      onProgress?.({ phase: "folders", loaded: 0, total: 0 });
      await yieldToMain();
      await this.walkFolderTree(rootUrl, new Set());
      if (this.destroyed) return;

      await this.loadPendingIndexDocs((loaded, total) =>
        onProgress?.({ phase: "indexes", loaded, total })
      );
      if (this.destroyed) return;

      await this.initAllStates();

      const indexed = [...this.folders.values()].filter(
        (f) => f.indexed
      ).length;
      log(
        `Init: ${((performance.now() - t0) / 1000).toFixed(2)}s, ` +
          `${this.folders.size} folders (${indexed} indexed), ` +
          `${this.indexers.length} indexers, ${this.reverseLookup.size} docs`
      );
      this.logStats();
    } catch (e) {
      warn("Init failed", e);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.reindexLoop.stop();
    this.client.terminate();
    for (const fn of this.cleanups) fn();
    this.cleanups.length = 0;
    this.folders.clear();
    this.reverseLookup.clear();
    this.indexers = [];
    this.removeAllListeners();
  }

  // ── Search ──

  async search(query: string | ParsedQuery): Promise<SearchResult[]> {
    const parsed = typeof query === "string" ? parseQuery(query) : query;
    if (!parsed.terms.length && !Object.keys(parsed.filters).length) return [];
    return this.client.call({ op: "search", query: parsed });
  }

  // ── Stored data access (replaces describe) ──

  stored(indexerId: string, docUrl: AutomergeUrl): unknown {
    const fUrls = this.reverseLookup.get(docUrl);
    if (!fUrls) return undefined;
    for (const fUrl of fUrls) {
      const handle = this.folders.get(fUrl)?.indexHandles.get(indexerId);
      const val = handle?.doc()?.data?.[docUrl];
      if (val !== undefined) return val;
    }
    return undefined;
  }

  // ── State access (for graph tool etc) ──

  /** A copy of an indexer's in-memory state (it lives in the search worker). */
  /**
   * Asks an indexer something beyond search (see Indexer.ask): the embedding
   * indexer embeds texts this way, so tools that need the model use the same
   * one, wherever it runs.
   */
  async ask(indexerId: string, question: unknown): Promise<unknown> {
    return this.client.call({ op: "ask", indexerId, question });
  }

  async getState<S>(indexerId: string): Promise<S | null> {
    if (!this.indexers.some((ix) => ix.id === indexerId)) return null;
    return (await this.client.call({ op: "state", indexerId })) as S | null;
  }

  // ── Stats ──

  stats(): EngineStats {
    const all = [...this.folders.values()];
    return {
      folders: this.folders.size,
      indexedFolders: all.filter((f) => f.indexed).length,
      unindexedFolders: all.filter((f) => !f.indexed).length,
      indexers: this.indexers.length,
      trackedDocs: this.reverseLookup.size,
      perIndexer: this.indexers.map((ix) => this.gatherIndexerStat(ix)),
    };
  }

  logStats(): void {
    const s = this.stats();
    log(
      `${s.folders} folders (${s.indexedFolders} indexed), ` +
        `${s.trackedDocs} tracked docs, ${s.indexers} indexers`
    );
    const rows = s.perIndexer.map((ix) => ({
      indexer: ix.id,
      version: ix.version,
      docs: ix.docsIndexed,
      heads: ix.totalHeadsTracked,
      "index docs": ix.indexDocCount,
      size: formatBytes(ix.totalSavedBytes),
      ops: ix.totalOps,
      changes: ix.totalChanges,
    }));
    console.table(rows);
  }

  // ── Indexing ──

  /**
   * Whether `folderUrl` is a folder this engine found that has no index doc
   * for one of its indexers (never indexed, or indexed before an indexer was
   * turned on). An index the folder names but that didn't load doesn't count:
   * indexing would replace it.
   */
  needsIndexing(folderUrl: AutomergeUrl): boolean {
    const fi = this.folders.get(folderUrl);
    if (!fi || this.destroyed) return false;
    const named = getIndexes(fi.handle.doc()) ?? {};
    return this.indexers.some(
      (ix) => !fi.indexHandles.has(ix.id) && !named[ix.id]
    );
  }

  async indexFolder(
    folderUrl: AutomergeUrl,
    opts?: {
      recursive?: boolean;
      onProgress?: (current: number, total: number) => void;
    }
  ): Promise<void> {
    const links = this.collectDocLinks(folderUrl, opts?.recursive ?? false);
    const total = links.length;
    let current = 0;
    opts?.onProgress?.(0, total);

    const cache: ExtractCache = new Map();
    const byFolder = new Map<AutomergeUrl, DocMeta[]>();
    for (const { folderUrl: fu, meta } of links) {
      let g = byFolder.get(fu);
      if (!g) {
        g = [];
        byFolder.set(fu, g);
      }
      g.push(meta);
    }

    for (const [fu, metas] of byFolder) {
      const fi = this.folders.get(fu);
      if (!fi) {
        current += metas.length;
        opts?.onProgress?.(current, total);
        continue;
      }
      await this.ensureIndexHandles(fi);

      for (const meta of metas) {
        if (this.destroyed) return;
        await this.indexOneDoc(fi, meta, cache);
        current++;
        opts?.onProgress?.(current, total);
        await yieldToMain();
      }
      this.sweepOrphans(fi);
    }

    await this.autoCompact();
  }

  async indexDoc(docUrl: AutomergeUrl): Promise<void> {
    const fUrls = this.reverseLookup.get(docUrl);
    if (!fUrls) return;
    for (const fUrl of fUrls) {
      const fi = this.folders.get(fUrl);
      if (!fi?.indexed) continue;
      const doc = fi.handle.doc();
      const link = doc?.docs?.find((l: any) => l.url === docUrl);
      if (link) await this.indexOneDoc(fi, link);
    }
  }

  // ── Index management ──

  async compactAll(): Promise<number> {
    let n = 0;
    for (const fi of this.folders.values()) {
      if (!fi.indexed) continue;
      for (const [id, handle] of fi.indexHandles) {
        const s = this.getDocStats(handle);
        if (
          s &&
          s.numOps > COMPACT_OPS_THRESHOLD &&
          (await this.compactIndexDoc(fi, id))
        )
          n++;
      }
    }
    if (n > 0) await this.initAllStates();
    log(`Compacted ${n} index doc(s)`);
    return n;
  }

  async clearAll(): Promise<void> {
    for (const fi of this.folders.values()) {
      if (!fi.indexed) continue;
      fi.handle.change((f: any) => {
        const ix = getIndexes(f);
        if (ix) for (const k of Object.keys(ix)) delete ix[k];
      });
      fi.indexHandles.clear();
      fi.indexed = false;
    }
    await Promise.all(
      this.indexers.map((ix) =>
        this.client.call({ op: "reset", indexerId: ix.id })
      )
    );
    log("Cleared all indexes");
  }

  async reindexAll(opts?: {
    indexerId?: string;
    onProgress?: (current: number, total: number) => void;
  }): Promise<void> {
    const folders = [...this.folders.values()].filter((f) => f.indexed);
    const allLinks: { fi: FolderInfo; meta: DocMeta }[] = [];
    for (const fi of folders) {
      const links = this.collectDocLinks(fi.url, false);
      for (const l of links) {
        const folderFi = this.folders.get(l.folderUrl);
        if (folderFi) allLinks.push({ fi: folderFi, meta: l.meta });
      }
    }

    const total = allLinks.length;
    let current = 0;
    opts?.onProgress?.(0, total);
    const cache: ExtractCache = new Map();

    for (const { fi, meta } of allLinks) {
      if (this.destroyed) return;
      await this.ensureIndexHandles(fi);
      await this.indexOneDoc(fi, meta, cache, opts?.indexerId);
      current++;
      opts?.onProgress?.(current, total);
      await yieldToMain();
    }
    log(`reindexAll done (${opts?.indexerId ?? "all"}, ${total} docs)`);
    this.logStats();
  }

  // ── Background reindex loop ──

  reindexLoop = {
    start: () => this.startReindexLoop(),
    stop: () => this.stopReindexLoop(),
    isRunning: () => this.reindexRunning,
  };

  private startReindexLoop(): void {
    if (this.reindexRunning || this.destroyed) return;
    this.reindexRunning = true;
    log("Reindex loop started");
    void this.runReindexLoop();
  }

  private stopReindexLoop(): void {
    this.reindexRunning = false;
  }

  private async runReindexLoop(): Promise<void> {
    const running = () => this.reindexRunning && !this.destroyed;
    while (running()) {
      const folders = shuffleArray(
        [...this.folders.values()].filter((f) => f.indexed)
      );
      for (const fi of folders) {
        for (const { meta } of this.collectDocLinks(fi.url, false)) {
          await whenIdle();
          if (!running()) return;
          // an unchanged doc costs a find and a heads check; the find loads
          // the whole document, and the Repo keeps every one it has loaded
          await this.indexOneDoc(fi, meta);
          await sleep(REINDEX_DOC_PAUSE_MS);
        }
        if (!running()) return;
        this.sweepOrphans(fi);
      }
      await this.autoCompact();
      for (let t = 0; t < REINDEX_PASS_REST_MS && running(); t += 1_000)
        await sleep(1_000);
    }
  }

  // ── Internal: plugin loading ──

  private async loadIndexerPlugins(): Promise<void> {
    // The built-in indexers live in the worker; `patchwork:index` plugins from
    // other packages are loaded there by import url, so they must be
    // worker-safe (no bare imports from the importmap).
    const external = getRegistry<IndexDescription>("patchwork:index")
      .all()
      .filter((p) => p.importUrl)
      .map((p) => ({ id: p.id, importUrl: p.importUrl! }));
    this.indexers = await this.client.call({
      op: "init",
      optional: this.options.optionalIndexers ?? [],
      external,
      only: this.options.onlyIndexers,
    });
  }

  // ── Internal: folder discovery ──

  private addReverse(docUrl: AutomergeUrl, folderUrl: AutomergeUrl): boolean {
    let set = this.reverseLookup.get(docUrl);
    if (!set) {
      set = new Set();
      this.reverseLookup.set(docUrl, set);
    }
    if (set.has(folderUrl)) return false;
    set.add(folderUrl);
    return true;
  }

  private async walkFolderTree(
    rootUrl: AutomergeUrl,
    visited: Set<AutomergeUrl>
  ): Promise<void> {
    if (this.destroyed || visited.has(rootUrl)) return;
    visited.add(rootUrl);

    let handle: DocHandle<IndexedFolderDoc>;
    try {
      handle = await withTimeout(
        this.repo.find<IndexedFolderDoc>(rootUrl),
        DOC_LOAD_TIMEOUT_MS,
        `folder ${rootUrl}`
      );
    } catch (e) {
      warn(`Folder ${rootUrl}: failed`, e);
      return;
    }

    if (this.destroyed) return;
    const doc = handle.doc();
    if (!doc?.docs) return;

    const fi: FolderInfo = {
      url: rootUrl,
      handle,
      indexHandles: new Map(),
      pendingIndexes: [],
      indexed: false,
    };
    this.folders.set(rootUrl, fi);

    for (const link of doc.docs) {
      if (link.type !== "folder") this.addReverse(link.url, rootUrl);
    }

    // AUTOMERGE-FUTURE: subscribing to folder doc changes requires materializing
    // the full document to diff the docs list. A lightweight change notification
    // (e.g. heads-only) would make discovery cheaper.
    const unsub = handle.on("change", () => {
      if (this.destroyed) return;
      const d = handle.doc();
      if (!d?.docs) return;
      for (const link of d.docs) {
        if (link.type !== "folder") this.addReverse(link.url, rootUrl);
      }
    });
    this.cleanups.push(() => handle.off("change", unsub as any));

    const indexes = getIndexes(doc);
    if (indexes && Object.keys(indexes).some((k) => k !== "@engine-version")) {
      const sv = indexes["@engine-version"];
      const storedVersion = typeof sv === "number" ? sv : undefined;

      if (storedVersion !== undefined && storedVersion > ENGINE_VERSION) {
        (this as any).versionWarning =
          `Indexes created by newer engine (v${storedVersion} > v${ENGINE_VERSION})`;
        log(`Folder ${rootUrl}: skipping — ${this.versionWarning}`);
      } else if (
        storedVersion !== undefined &&
        storedVersion < ENGINE_VERSION
      ) {
        log(
          `Folder ${rootUrl}: engine v${storedVersion} < v${ENGINE_VERSION}, destroying old indexes`
        );
        handle.change((f: any) => {
          const ix = ensureIndexes(f);
          for (const k of Object.keys(ix)) delete ix[k];
          ix["@engine-version"] = ENGINE_VERSION;
        });
      } else {
        fi.indexed = true;
        for (const [key, value] of Object.entries(indexes)) {
          if (key === "@engine-version") continue;
          if (!this.indexers.some((ix) => ix.id === key)) continue;
          fi.pendingIndexes.push({
            indexerId: key,
            url: String(value) as AutomergeUrl,
          });
        }
      }
    }

    const subfolders = doc.docs.filter((l) => l.type === "folder");
    await Promise.all(
      subfolders.map((l) => this.walkFolderTree(l.url, visited))
    );
  }

  // ── Internal: index doc loading ──

  private async loadPendingIndexDocs(
    onProgress?: (loaded: number, total: number) => void
  ): Promise<void> {
    const pending: {
      fi: FolderInfo;
      indexerId: string;
      url: AutomergeUrl;
    }[] = [];
    for (const fi of this.folders.values())
      for (const p of fi.pendingIndexes)
        pending.push({ fi, indexerId: p.indexerId, url: p.url });

    const total = pending.length;
    let loaded = 0;
    onProgress?.(0, total);

    await Promise.all(
      pending.map(async ({ fi, indexerId, url }) => {
        if (this.destroyed) return;
        const ix = this.indexers.find((i) => i.id === indexerId);
        if (!ix) {
          loaded++;
          onProgress?.(loaded, total);
          return;
        }

        try {
          const h = await withTimeout(
            this.repo.find<IndexDoc>(url),
            DOC_LOAD_TIMEOUT_MS,
            `index ${indexerId}`
          );
          if (this.destroyed) return;

          const doc = h.doc();
          if (doc?.indexerVersion !== ix.version) {
            log(
              `  ${indexerId}: version mismatch (${doc?.indexerVersion} != ${ix.version}), destroying`
            );
            fi.handle.change((f: any) => {
              const indexes = getIndexes(f);
              if (indexes) delete indexes[indexerId];
            });
          } else {
            fi.indexHandles.set(indexerId, h);
          }
        } catch (e) {
          warn(`  ${indexerId}: failed to load index doc`, e);
        }

        loaded++;
        onProgress?.(loaded, total);
      })
    );

    for (const fi of this.folders.values()) fi.pendingIndexes = [];
  }

  // ── Internal: state initialization ──

  private async initAllStates(): Promise<void> {
    for (const ix of this.indexers) {
      const snapshots: Uint8Array[] = [];
      for (const fi of this.folders.values()) {
        const doc = fi.indexHandles.get(ix.id)?.doc();
        if (doc?.data) snapshots.push(Automerge.save(doc));
      }
      await this.client.call({ op: "reset", indexerId: ix.id });
      await this.client.call({ op: "load", indexerId: ix.id, snapshots });
      await yieldToMain();
    }
  }

  // ── Internal: index doc creation ──

  private ensureIndexHandles(fi: FolderInfo): Promise<void> {
    fi.ensuring ??= this.createIndexHandles(fi).finally(() => {
      fi.ensuring = undefined;
    });
    return fi.ensuring;
  }

  private async createIndexHandles(fi: FolderInfo): Promise<void> {
    for (const ix of this.indexers) {
      if (fi.indexHandles.has(ix.id)) continue;

      const h = await this.repo.create2<IndexDoc>();
      h.change((d: any) => {
        d[PW] = { type: "patchwork:index-data" };
        d.indexerId = new ImmutableString(ix.id);
        d.indexerVersion = ix.version;
        d.heads = {};
        d.data = {};
      });

      fi.handle.change((f: any) => {
        const indexes = ensureIndexes(f);
        indexes["@engine-version"] = ENGINE_VERSION;
        indexes[ix.id] = new ImmutableString(h.url);
      });

      fi.indexHandles.set(ix.id, h);
    }
    fi.indexed = true;
  }

  // ── Internal: doc link collection ──

  private collectDocLinks(
    rootUrl: AutomergeUrl,
    recursive: boolean,
    visited = new Set<AutomergeUrl>()
  ): { folderUrl: AutomergeUrl; meta: DocMeta }[] {
    if (this.destroyed || visited.has(rootUrl)) return [];
    visited.add(rootUrl);

    const fi = this.folders.get(rootUrl);
    const doc = fi?.handle.doc();
    if (!doc?.docs) return [];

    const result: { folderUrl: AutomergeUrl; meta: DocMeta }[] = [];
    for (const link of doc.docs) {
      if (link.type === "folder") {
        if (recursive)
          result.push(...this.collectDocLinks(link.url, true, visited));
      } else {
        result.push({ folderUrl: rootUrl, meta: link });
      }
    }
    return result;
  }

  // ── Internal: core indexing ──

  private async indexOneDoc(
    fi: FolderInfo,
    meta: DocMeta,
    cache?: ExtractCache,
    onlyIndexerId?: string
  ): Promise<void> {
    let docHandle: DocHandle<unknown>;
    try {
      docHandle = await withTimeout(
        this.repo.find(meta.url),
        DOC_LOAD_TIMEOUT_MS,
        meta.name
      );
    } catch (e) {
      warn(`Failed to load doc ${meta.name} (${meta.url})`, e);
      return;
    }

    const rawDoc = docHandle.doc() as Automerge.Doc<unknown>;
    if (!rawDoc || this.destroyed) return;

    const docHeads = Automerge.getHeads(rawDoc);
    const targetIndexers = onlyIndexerId
      ? this.indexers.filter((ix) => ix.id === onlyIndexerId)
      : this.indexers;

    // Which indexers need to (re)extract, after the heads check
    const stale: IndexerEntry[] = [];
    for (const ix of targetIndexers) {
      const indexHandle = fi.indexHandles.get(ix.id);
      if (!indexHandle) continue;

      const headsEntry = (indexHandle.doc()?.heads as any)?.[meta.url] as
        | HeadsEntry
        | undefined;

      if (!shouldProceedWithIndexing(rawDoc, headsEntry)) {
        if (headsEntry && !docHeads.every((h) => headsEntry.past[h])) {
          indexHandle.change((d: any) => {
            if (!d.heads) d.heads = {};
            recordSeenHeads(d.heads, meta.url, docHeads);
          });
        }
        continue;
      }
      stale.push(ix);
    }
    if (!stale.length) return;

    // Extract in the worker, skipping what this pass already extracted (the
    // same doc linked from another folder); the worker updates its query state
    // as it goes.
    const memo: ExtractCache = cache ?? new Map();
    const cacheKey = (ix: IndexerEntry) => `${meta.url}\0${ix.id}`;
    const toExtract = stale.filter((ix) => !memo.has(cacheKey(ix)));
    if (toExtract.length) {
      const plainMeta: DocMeta = {
        url: String(meta.url) as AutomergeUrl,
        name: String(meta.name ?? ""),
        type: String(meta.type ?? ""),
        // the same version as rawDoc, as the repo names it, so work done
        // elsewhere (Tasks) can read the doc where the worker reads it
        heads: [...docHandle.heads()],
      };
      let results;
      try {
        results = await this.client.call({
          op: "extract",
          doc: Automerge.save(rawDoc),
          meta: plainMeta,
          indexerIds: toExtract.map((ix) => ix.id),
        });
      } catch (e) {
        warn(`Extract failed on ${meta.name}`, e);
        return;
      }
      for (const ix of toExtract) {
        const r = results[ix.id];
        if (!r) continue;
        // no Tasks (yet): left unindexed, quietly, for a later pass
        if ("error" in r) {
          if (r.error !== NO_TASKS)
            warn(`Indexer ${ix.id} failed on ${meta.name}`, r.error);
        }
        else memo.set(cacheKey(ix), r.data);
      }
    }
    if (this.destroyed) return;

    let anyIndexed = false;
    for (const ix of stale) {
      const key = cacheKey(ix);
      if (!memo.has(key)) continue;
      const data = decode(memo.get(key));
      const indexHandle = fi.indexHandles.get(ix.id)!;

      indexHandle.change((d: any) => {
        if (!d.heads) d.heads = {};
        if (!d.data) d.data = {};

        if (data !== null) {
          const stored = d.data[meta.url];
          if (stored && isPlainObject(data)) {
            surgicalMerge(stored, data);
          } else {
            d.data[meta.url] = data;
          }
        } else if (d.data[meta.url] !== undefined) {
          delete d.data[meta.url];
        }

        applyHeadsUpdate(d.heads, meta.url, docHeads);
      });

      this.emit("stateChanged", ix.id);
      anyIndexed = true;
    }

    if (anyIndexed) this.emit("indexed", meta.url);
  }

  // ── Internal: orphan cleanup ──

  private sweepOrphans(fi: FolderInfo): void {
    const doc = fi.handle.doc();
    if (!doc?.docs) return;

    const liveUrls = new Set(
      doc.docs.filter((l) => l.type !== "folder").map((l) => l.url)
    );

    for (const ix of this.indexers) {
      const handle = fi.indexHandles.get(ix.id);
      const indexDoc = handle?.doc();
      if (!indexDoc?.heads) continue;

      const orphaned = Object.keys(indexDoc.heads).filter(
        (u) => !liveUrls.has(u as AutomergeUrl)
      );
      if (orphaned.length === 0) continue;

      handle!.change((d: any) => {
        for (const u of orphaned) {
          delete d.heads[u];
          delete d.data[u];
        }
      });

      for (const u of orphaned) {
        const url = u as AutomergeUrl;
        const set = this.reverseLookup.get(url);
        if (set) {
          set.delete(fi.url);
          if (set.size === 0) this.reverseLookup.delete(url);
        }
        if (!this.reverseLookup.has(url)) {
          void this.client.call({
            op: "apply",
            indexerId: ix.id,
            url,
            data: null,
          });
          this.emit("stateChanged", ix.id);
        }
      }
    }
  }

  // ── Internal: compaction ──

  private async compactIndexDoc(
    fi: FolderInfo,
    indexerId: string
  ): Promise<boolean> {
    const old = fi.indexHandles.get(indexerId);
    const oldDoc = old?.doc();
    if (!oldDoc) return false;

    const h = await this.repo.create2<IndexDoc>();
    h.change((d: any) => {
      for (const [k, v] of Object.entries(oldDoc)) d[k] = v;
    });

    fi.handle.change((f: any) => {
      const ix = getIndexes(f);
      if (ix) ix[indexerId] = new ImmutableString(h.url);
    });

    fi.indexHandles.set(indexerId, h);
    return true;
  }

  private async autoCompact(): Promise<void> {
    let n = 0;
    for (const fi of this.folders.values()) {
      if (!fi.indexed) continue;
      for (const [id, handle] of fi.indexHandles) {
        const s = this.getDocStats(handle);
        if (
          s &&
          s.numOps > COMPACT_OPS_THRESHOLD &&
          (await this.compactIndexDoc(fi, id))
        ) {
          n++;
          log(`Auto-compacted ${id} for folder ${fi.url}`);
        }
      }
    }
    if (n > 0) await this.initAllStates();
  }

  private getDocStats(
    handle: DocHandle<IndexDoc>
  ): { numOps: number; savedBytes: number; numChanges: number } | null {
    const doc = handle.doc();
    if (!doc) return null;
    try {
      const amDoc = doc as Automerge.Doc<unknown>;
      const savedBytes = Automerge.save(amDoc).byteLength;
      const s = (Automerge as any).stats(amDoc);
      return {
        numOps: s?.numOps ?? 0,
        numChanges: s?.numChanges ?? 0,
        savedBytes,
      };
    } catch {
      return null;
    }
  }

  // ── Internal: stats ──

  private gatherIndexerStat(ix: IndexerEntry): IndexerStats {
    let docsIndexed = 0,
      totalHeadsTracked = 0,
      indexDocCount = 0;
    let totalSavedBytes = 0,
      totalOps = 0,
      totalChanges = 0;
    const perFolder: IndexDocStats[] = [];

    for (const fi of this.folders.values()) {
      const handle = fi.indexHandles.get(ix.id);
      const doc = handle?.doc();
      if (!doc) continue;

      indexDocCount++;
      const dk = doc.data ? Object.keys(doc.data).length : 0;
      const hk = doc.heads ? Object.keys(doc.heads).length : 0;
      docsIndexed += dk;
      totalHeadsTracked += hk;

      const s = this.getDocStats(handle!);
      perFolder.push({
        folderUrl: fi.url,
        docsIndexed: dk,
        headsTracked: hk,
        savedBytes: s?.savedBytes ?? 0,
        numOps: s?.numOps ?? 0,
        numChanges: s?.numChanges ?? 0,
      });
      totalSavedBytes += s?.savedBytes ?? 0;
      totalOps += s?.numOps ?? 0;
      totalChanges += s?.numChanges ?? 0;
    }

    return {
      id: ix.id,
      version: ix.version,
      docsIndexed,
      totalHeadsTracked,
      indexDocCount,
      totalSavedBytes,
      totalOps,
      totalChanges,
      perFolder,
    };
  }
}
