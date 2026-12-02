// The indexers' side of the engine: extraction, the in-memory query state and
// search. It runs in the search worker (see search-worker.ts), or in-process
// where there are no workers (tests). The engine on the tab keeps all document
// I/O — finding docs, heads checks, reading and writing index docs — and hands
// this side documents as Automerge bytes, so indexers still get real docs.
import * as Automerge from "@automerge/automerge/slim";
import { ImmutableString } from "@automerge/automerge/slim";
import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import {
  NO_TASKS,
  type DocMeta,
  type Indexer,
  type IndexerContext,
  type ParsedQuery,
  type SearchResult,
  type TaskAsk,
} from "./types.ts";
import { decodeValue, encodeValue } from "./codec.ts";

const BUILTIN_INDEXERS: Record<string, () => Promise<Indexer<any, any>>> = {
  type: () => import("../indexers/type.ts").then((m) => m.typeIndexer),
  title: () => import("../indexers/title.ts").then((m) => m.titleIndexer),
  fulltext: () =>
    import("../indexers/fulltext.ts").then((m) => m.fulltextIndexer),
  graph: () => import("../indexers/graph.ts").then((m) => m.graphIndexer),
  "nomic-embed-1.5": () =>
    import("../indexers/vector.ts").then((m) => m.vectorIndexer),
};

/** Built-ins that only run when asked for: the embedding model is huge. */
export const OPTIONAL_INDEXERS = new Set(["nomic-embed-1.5"]);

/** A `patchwork:index` plugin from another package, loaded by its import url. */
export type ExternalIndexerRef = { id: string; importUrl: string };

export type IndexerInfo = { id: string; version: number };

export type ServiceRequest =
  | {
      op: "init";
      optional: string[];
      external: ExternalIndexerRef[];
      /** when given, only these run (built-in or external) */
      only?: string[];
    }
  | { op: "reset"; indexerId: string }
  | { op: "load"; indexerId: string; snapshots: Uint8Array[] }
  | { op: "extract"; doc: Uint8Array; meta: DocMeta; indexerIds: string[] }
  | { op: "apply"; indexerId: string; url: AutomergeUrl; data: unknown }
  | { op: "search"; query: ParsedQuery }
  | { op: "state"; indexerId: string }
  | { op: "ask"; indexerId: string; question: unknown };

export type ExtractResult = Record<
  string,
  { data: unknown } | { error: string }
>;

export type ServiceResponse<R extends ServiceRequest> = R extends { op: "init" }
  ? IndexerInfo[]
  : R extends { op: "extract" }
    ? ExtractResult
    : R extends { op: "search" }
      ? SearchResult[]
      : R extends { op: "state" | "ask" }
        ? unknown
        : void;

const encode = (v: unknown) =>
  encodeValue(v, (x) => x instanceof ImmutableString);
const decodeHere = (v: unknown) =>
  decodeValue(v, (s) => new ImmutableString(s));

// ── The service ──

type Entry = { id: string; impl: Indexer<any, any>; state: any };

const warn = (...args: unknown[]) =>
  console.warn("[searchboard:indexers]", ...args);

/** Where the service has Tasks work done: the tab, which can reach the Tasks package. */
export type RunTask = (ask: TaskAsk) => Promise<unknown>;

const noTasks: RunTask = () => Promise.reject(new Error(NO_TASKS));

export function createIndexerService(runTask: RunTask = noTasks) {
  let indexers: Entry[] = [];

  const find = (id: string) => indexers.find((ix) => ix.id === id);
  const fresh = (impl: Indexer<any, any>) => (impl.init ? impl.init() : null);
  const contextFor = (ix: Entry): IndexerContext<any> => ({
    runTask,
    state: ix.state,
  });

  async function init(
    optional: string[],
    external: ExternalIndexerRef[],
    only?: string[]
  ): Promise<IndexerInfo[]> {
    const wanted = Object.keys(BUILTIN_INDEXERS).filter((id) =>
      only
        ? only.includes(id)
        : !OPTIONAL_INDEXERS.has(id) || optional.includes(id)
    );
    if (only) external = external.filter((ref) => only.includes(ref.id));
    const loaded = await Promise.all([
      ...wanted.map(async (id) => {
        try {
          return { id, impl: await BUILTIN_INDEXERS[id]() };
        } catch (e) {
          warn(`could not load ${id}`, e);
          return null;
        }
      }),
      ...external.map(async (ref) => {
        try {
          const mod = await import(/* @vite-ignore */ ref.importUrl);
          const plugin = (mod.plugins ?? []).find(
            (p: { id: string }) => p.id === ref.id
          );
          return plugin?.load
            ? { id: ref.id, impl: await plugin.load() }
            : null;
        } catch (e) {
          warn(`could not load ${ref.id} from ${ref.importUrl}`, e);
          return null;
        }
      }),
    ]);
    indexers = loaded
      .filter((l): l is { id: string; impl: Indexer<any, any> } => !!l)
      .map(({ id, impl }) => ({ id, impl, state: fresh(impl) }));
    return indexers.map((ix) => ({ id: ix.id, version: ix.impl.version }));
  }

  function load(indexerId: string, snapshots: Uint8Array[]) {
    const ix = find(indexerId);
    if (!ix?.impl.apply) return;
    for (const bytes of snapshots) {
      const doc = Automerge.load<{ data?: Record<string, unknown> }>(bytes);
      for (const [url, value] of Object.entries(doc.data ?? {}))
        ix.state = ix.impl.apply(ix.state, url as AutomergeUrl, value);
    }
  }

  async function extract(
    bytes: Uint8Array,
    meta: DocMeta,
    indexerIds: string[]
  ): Promise<ExtractResult> {
    const doc = Automerge.load(bytes);
    const out: ExtractResult = {};
    for (const id of indexerIds) {
      const ix = find(id);
      if (!ix) continue;
      try {
        const data = await ix.impl.extract(doc, meta, contextFor(ix));
        if (ix.impl.apply && ix.state !== null)
          ix.state = ix.impl.apply(ix.state, meta.url, data);
        out[id] = { data: encode(data) };
      } catch (e) {
        out[id] = { error: e instanceof Error ? e.message : String(e) };
      }
    }
    return out;
  }

  async function search(parsed: ParsedQuery): Promise<SearchResult[]> {
    let urlSet: Set<AutomergeUrl> | null = null;
    for (const ix of indexers) {
      if (!ix.impl.filter || !ix.state) continue;
      try {
        const s: Set<AutomergeUrl> | null = ix.impl.filter(parsed, ix.state);
        if (s === null) continue;
        if (urlSet === null) urlSet = new Set(s);
        else for (const u of urlSet) if (!s.has(u)) urlSet.delete(u);
      } catch (e) {
        warn(`filter failed: ${ix.id}`, e);
      }
    }

    const all = await Promise.all(
      indexers
        .filter((ix) => ix.impl.query && ix.state)
        .map((ix) =>
          ix.impl.query!(parsed, ix.state, urlSet, contextFor(ix)).catch((e) => {
            warn(`query failed: ${ix.id}`, e);
            return [] as SearchResult[];
          })
        )
    );

    const merged = new Map<AutomergeUrl, number>();
    for (const results of all)
      for (const r of results)
        merged.set(r.docUrl, (merged.get(r.docUrl) ?? 0) + r.score);

    return [...merged.entries()]
      .map(([docUrl, score]) => ({ docUrl, score }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 50);
  }

  return {
    async handle(req: ServiceRequest): Promise<unknown> {
      switch (req.op) {
        case "init":
          return init(req.optional, req.external, req.only);
        case "reset": {
          const ix = find(req.indexerId);
          if (ix) ix.state = fresh(ix.impl);
          return;
        }
        case "load":
          return load(req.indexerId, req.snapshots);
        case "extract":
          return extract(req.doc, req.meta, req.indexerIds);
        case "apply": {
          const ix = find(req.indexerId);
          if (ix?.impl.apply && ix.state !== null)
            ix.state = ix.impl.apply(ix.state, req.url, decodeHere(req.data));
          return;
        }
        case "search":
          return search(req.query);
        case "state":
          return find(req.indexerId)?.state ?? null;
        case "ask": {
          const ix = find(req.indexerId);
          if (!ix?.impl.ask)
            throw new Error(`No indexer ${req.indexerId} that answers questions.`);
          return ix.impl.ask(req.question, ix.state, contextFor(ix));
        }
      }
    },
  };
}
