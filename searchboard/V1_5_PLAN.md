# Searchboard v1.5 — Incremental Redesign

## Goals

Improve the current system on code complexity, init time, indexer authoring experience, and extensibility — without the full architectural shift of v2 (per-account indexing, partitioning, bloom filters, peer exchange).

### What stays

- Folder-based index docs (one `IndexDoc` per folder-indexer pair)
- Automerge storage model
- No peer exchange
- Query parser, result merging, scoring

### What changes

- Simplified `Indexer<T, S>` interface — optional query-side methods, engine absorbs `describe`, `write`, `shouldCompact`, `build`
- Drop `dataUnchanged` — surgical merge handles unchanged data naturally
- Two continuous loops replace the current init+reindex architecture
- Extract caching eliminates redundant per-folder work
- Observable engine state via events
- Singleton engine instance (`window` global for now)
- Engine target: ~500-600 lines (down from ~1200)

---

## 1. Simplified Indexer Interface

One type, two conceptual groups of methods. Extraction is required. Query-side methods are optional — omit them for extract-only indexers (like "type") where the engine handles everything.

```typescript
type Indexer<T, S = unknown> = {
  version: number;

  // ── Extraction ──
  extract(doc: unknown, meta: DocMeta, signal?: AbortSignal): Promise<T | null>;
  persist?(stored: any, fresh: T): void;

  // ── Query state (optional — omit for extract-only indexers) ──
  init?(): S;
  apply?(state: S, docUrl: AutomergeUrl, data: T | null): S;
  query?(q: ParsedQuery, state: S, urlSet?: Set<AutomergeUrl> | null): Promise<SearchResult[]>;
  filter?(q: ParsedQuery, state: S): Set<AutomergeUrl> | null;
};
```

**Rules:**
- `extract` is always required
- `init` and `apply` are paired — both present or both absent
- `query` and `filter` require `init`/`apply` (need state)
- `persist` is an optional override for the engine's generic surgical write
- `filter` returns a hard constraint set (intersected across indexers); `query` returns scored results (unioned). The engine calls `filter` first, passes the intersection as `urlSet` to `query`.

**`apply` is called OUTSIDE the Automerge `change()` callback** — it only runs after persistence succeeds, ensuring transactional correctness between the Automerge doc and in-memory state.

### Registration

Same pattern as v1 — `load()` returns the indexer. No nesting.

```typescript
export const plugins = [
  {
    id: "fulltext",
    type: "patchwork:index" as const,
    name: "Fulltext",
    async load() {
      const { fulltextIndexer } = await import("./indexers/fulltext.ts");
      return fulltextIndexer;
    },
  },
  {
    id: "type",
    type: "patchwork:index" as const,
    name: "Type",
    async load() {
      const { typeIndexer } = await import("./indexers/type.ts");
      return typeIndexer;
    },
  },
  {
    id: "title",
    type: "patchwork:index" as const,
    name: "Title",
    async load() {
      const { titleIndexer } = await import("./indexers/title.ts");
      return titleIndexer;
    },
  },
  {
    id: "graph",
    type: "patchwork:index" as const,
    name: "Graph",
    async load() {
      const { graphIndexer } = await import("./indexers/graph.ts");
      return graphIndexer;
    },
  },
];
```

### What each indexer looks like

**type** — extract + filter, 4 methods:

```typescript
type TypeState = {
  byType: Map<string, Set<AutomergeUrl>>;
  byDoc: Map<AutomergeUrl, string>;
};

const typeIndexer: Indexer<ImmutableString, TypeState> = {
  version: 3,
  async extract(doc, meta) {
    return new ImmutableString(meta.type);
  },
  init() { return { byType: new Map(), byDoc: new Map() }; },
  apply(state, docUrl, data) {
    const old = state.byDoc.get(docUrl);
    if (old) {
      state.byDoc.delete(docUrl);
      const s = state.byType.get(old);
      if (s) { s.delete(docUrl); if (s.size === 0) state.byType.delete(old); }
    }
    if (data) {
      const t = String(data);
      state.byDoc.set(docUrl, t);
      let s = state.byType.get(t);
      if (!s) { s = new Set(); state.byType.set(t, s); }
      s.add(docUrl);
    }
    return state;
  },
  filter(q, state) {
    const t = q.filters["type"];
    if (!t) return null;
    return state.byType.get(t) ?? new Set();
  },
};
```

**title** — extract + query, 4 methods. State is `Map<url, string>` (lowercase):

```typescript
const titleIndexer: Indexer<ImmutableString, Map<AutomergeUrl, string>> = {
  version: 3,
  async extract(_doc, meta) { return new ImmutableString(meta.name); },
  init() { return new Map(); },
  apply(state, docUrl, data) {
    if (data) state.set(docUrl, String(data).toLowerCase());
    else state.delete(docUrl);
    return state;
  },
  async query(q, state, urlSet) {
    const results: SearchResult[] = [];
    for (const [url, lower] of state) {
      if (urlSet && !urlSet.has(url)) continue;
      let score = 0;
      for (const term of q.terms) {
        if (lower.includes(term)) score += 0.5;
        if (lower.startsWith(term)) score += 0.3;
      }
      for (const phrase of q.phrases) {
        if (lower.includes(phrase.toLowerCase())) score += 0.8;
      }
      if (score > 0) results.push({ docUrl: url, score, matches: [{ field: "title" }] });
    }
    return results;
  },
};
```

**fulltext** — extract + query, 4 methods. Same `apply` logic as current `update`, same `query` logic as current `search`:

```typescript
const fulltextIndexer: Indexer<FulltextData, FulltextState> = {
  version: 6,
  async extract(doc, meta) { /* same as current */ },
  init() { return { index: new Map(), docTerms: new Map(), docLengths: new Map(), avgDocLength: 0, totalDocs: 0 }; },
  apply(state, docUrl, data) { /* same as current update() */ },
  query(q, state, urlSet) { /* same as current search() */ },
};
```

**graph** — extract + state, no query, 3 methods:

```typescript
type GraphState = { edges: Map<AutomergeUrl, Set<AutomergeUrl>> };

const graphIndexer: Indexer<AutomergeUrl[], GraphState> = {
  version: 1,
  async extract(doc) {
    const links: AutomergeUrl[] = [];
    walkStrings(doc, (s) => {
      if (s.startsWith("automerge:") && s.length >= 37)
        links.push(s.slice(0, 37) as AutomergeUrl);
    });
    return links.length > 0 ? links : null;
  },
  init() { return { edges: new Map() }; },
  apply(state, docUrl, data) {
    if (data) state.edges.set(docUrl, new Set(data));
    else state.edges.delete(docUrl);
    return state;
  },
};
```

### Method count comparison

| Indexer | v1 | v1.5 |
|---------|-----|------|
| **fulltext** | extract, build, update, search, write, shouldCompact (6) | extract, init, apply, query (4) |
| **title** | extract, build, update, search, describe, shouldCompact (6) | extract, init, apply, query (4) |
| **type** | extract, build, update, search, filter, describe, shouldCompact (7) | extract, init, apply, filter (4) |
| **graph** | N/A | extract, init, apply (3) |

---

## 2. Engine-Managed Concerns

### Surgical writes

The engine handles Automerge persistence generically. Runtime type detection inside `change()`:

1. **Object (non-null, non-Uint8Array)**: shallow key diff via `surgicalMerge`
2. **Everything else** (primitives, Uint8Array): equality check at parent level, wholesale replacement only if changed

```typescript
function surgicalMerge(stored: any, fresh: Record<string, any>): void {
  for (const [k, v] of Object.entries(fresh)) {
    if (stored[k] !== v) stored[k] = v;
  }
  for (const k of Object.keys(stored)) {
    if (!(k in fresh)) delete stored[k];
  }
}

// Inside change() callback:
const stored = d.data[docUrl];
if (stored && typeof stored === 'object' && !(stored instanceof Uint8Array)) {
  surgicalMerge(stored, fresh);
} else {
  if (d.data[docUrl] !== fresh) d.data[docUrl] = fresh;
}
```

Automerge does not provide a native "set if different" — the manual `!==` check prevents no-op ops.

If an indexer provides `persist()`, it overrides the generic behavior entirely.

### Filtering

No engine-level filter index. Indexers that provide `filter()` maintain their own state (the type indexer maintains `byType: Map<string, Set<AutomergeUrl>>` — an O(1) set lookup, never iteration). The engine generically calls `filter()` on all indexers, intersects the returned sets, and passes the result as `urlSet` to `query()`.

### Stored data access (replaces `describe`)

No `engine.meta()`. No `meta` on `SearchResult`. Stored data is already materialized in memory via Automerge DocHandles.

```typescript
engine.stored(indexerId: string, docUrl: AutomergeUrl): unknown
```

Returns a **reference** into the Automerge handle's data — zero allocation. O(1) via `reverseLookup` to find the right index doc handle, then `handle.doc().data[docUrl]`.

The UI reads what it needs:

```typescript
const title = String(engine.stored("title", docUrl) ?? "");
const type = String(engine.stored("type", docUrl) ?? "");
```

### Drop `dataUnchanged`

The current `dataUnchanged` does `JSON.stringify` on potentially large objects (1000-term maps) for every doc on every reindex check. Expensive and unnecessary.

With surgical merge, the unchanged case handles itself: if `stored[k] === v` for every key, zero Automerge ops are produced. Automerge skips empty changes (no ops → no change recorded). The flow becomes:

1. Check staleness via heads → skip if not stale
2. Extract
3. Always `change()` with surgical merge + heads update
4. If data was unchanged, only heads ops are recorded
5. Call `apply()` outside `change()`

No comparison step. The merge IS the comparison.

### Doc removal

When the discovery loop detects a doc removed from a folder:

1. Clean up that folder's index doc entry (delete from `heads` and `data`)
2. Update `reverseLookup` — remove the folder from the doc's set
3. If the doc is still in other folders: no in-memory state change
4. If removed from ALL folders: call `apply(state, docUrl, null)` on all indexers that have it, remove from filter index, remove from `reverseLookup`

### Compaction

Engine-level heuristic replaces per-indexer `shouldCompact`. The engine compacts an index doc when it exceeds a threshold (e.g., `numOps > 100_000` or `savedBytes > 5MB`). Indexers are unaware.

---

## 3. Two Continuous Loops

The current architecture has a one-time init sequence (walk tree → load index docs → rebuild state) followed by a background reindex loop. This is replaced by two continuous loops.

### Discovery loop

Concerned with: what documents exist?

- Walks folder docs (not source docs — cheap)
- Compares folder contents against known state
- Emits add/remove events
- Subscribes to folder doc change events for immediate updates
- On restart, loads from a cached folder tree to skip the slow initial walk

Does NOT load source documents. Does NOT check staleness.

### Stale-check + Index loop

Concerned with: are known documents up to date?

- Iterates known docs in shuffled order for even coverage
- For each doc: loads the source doc, checks staleness via `shouldProceedWithIndexing`
- If stale: runs `extract()`, persists results, calls `apply()`
- If not stale: moves on
- Processes in batches, yields to main between docs
- Can be prioritized by UI events (e.g., user opens a doc → index it first)

Combined because `shouldProceedWithIndexing` requires the materialized doc. Once loaded, extract immediately rather than loading again later.

### Extract caching

A doc in 3 folders is stored in 3 index docs but `extract()` runs once. Per-cycle cache:

```typescript
extractCache: Map<AutomergeUrl, { heads: string[]; results: Map<string, unknown> }>
```

When the loop encounters a doc already extracted in this cycle (same heads), reuse cached results, write to the folder's index doc only. Cache cleared per cycle.

---

## 4. Observable Engine State & Singleton

The engine is a singleton on `window` during prototyping. Emits events for reactive UIs and cross-tool integration.

```typescript
class IndexEngine {
  search(query: string | ParsedQuery): Promise<SearchResult[]>;
  stored(indexerId: string, docUrl: AutomergeUrl): unknown;
  stats(): EngineStats;

  on(event: "indexed", cb: (docUrl: AutomergeUrl) => void): () => void;
  on(event: "stateChanged", cb: (indexerId: string) => void): () => void;

  getState<S>(indexerId: string): S | null;
}
```

The graph vis tool accesses the engine via `window`, reads state via `engine.getState("graph")` which returns a **reference** to the live adjacency list. `apply` mutates in place — the reference stays valid. The vis tool subscribes to `stateChanged("graph")` and re-renders. No copying.

### In-memory cost (10,000 docs, 4 indexers)

| Structure | Size est. | Notes |
|-----------|-----------|-------|
| Automerge index doc handles | 10-50MB | IS the persisted index — unavoidable |
| Fulltext state (inverted index) | 5-20MB | Necessary for query perf — unavoidable |
| Title state (`Map<url, string>`) | ~200KB | Lowercase only, original from handle |
| Graph state (adjacency list) | ~400KB | `Map<url, Set<url>>` |
| Filter index (type only, lazy) | ~50KB | Replaces datatype searcher |
| reverseLookup | ~400KB | Needed for removal + write routing |
| Folder handles | ~500KB | Unavoidable |
| Extract cache (temporary) | 0-5MB | Cleared per cycle |

No redundant forward views. Stored data accessed directly from Automerge handles.

---

## 5. Migration

### Engine size target

Current engine: ~1200 lines. Target: ~500-600 lines.

What's eliminated or simplified:
- `indexFolder` batch logic, `collectAllDocLinks`, `sweepOrphans` → replaced by continuous loops
- `dataUnchanged`, `headsMatchCurrent` → eliminated
- `rebuildAllStates` / `rebuildIndexer` / `scheduleRebuild` → simplified (`apply` is incremental, full init is just a loop)
- `clearFolder` / `compactFolder` / `folderStatus` / `clearFailedIndex` / `clearAllFailedIndexes` → most go away
- `autoCompactAfterIndexing` / `getIndexDocStats` → simpler engine heuristic
- `observeLongTasks` → dev-only or removed
- `gatherIndexerStats` / `logIndexSummary` → simpler

### Files changed

| File | Change |
|------|--------|
| `search/types.ts` | Simplified `Indexer<T, S>` with optional query methods. Remove `CompactStats`. |
| `search/engine.ts` | Rewrite (~500-600 lines). Two loops, generic surgical writes, extract caching, singleton, events, `stored()`. |
| `indexers/fulltext.ts` | Drop `write`, `shouldCompact`, `build`. Rename `update`→`apply`, `search`→`query`. Add `init`. |
| `indexers/title.ts` | Drop `describe`, `shouldCompact`, `build`. State becomes `Map<url, string>` (lowercase only). Add `init`. |
| `indexers/datatype.ts` | Rename to `type.ts`. Simplify to extract + init + apply + filter. ID changes to "type". |
| `indexers/graph.ts` | New file. |
| `src/index.tsx` | Update registration (load returns indexer directly, same as now). |
| `searchboard/searchboard.tsx` | Replace `engine.describe()` with `engine.stored()`. Subscribe to events. |

### Migration per indexer

**Fulltext**: `build` → eliminated (engine loops `apply`). `update` → rename to `apply`. `search` → rename to `query`. `write` → eliminated (engine `surgicalMerge`). `shouldCompact` → eliminated.

**Title**: Same as fulltext, plus drop `describe`. State simplified from `Map<url, {title, titleLower}>` to `Map<url, string>`.

**Datatype → Type**: `build`, `update`, `search`, `describe`, `shouldCompact` → eliminated. Keeps `extract`, adds `init`, `apply`, `filter`. Seven methods → four, and simpler ones.

---

## 6. What's NOT in v1.5

- Per-account indexing (still folder-scoped)
- Dynamic partitioning
- Bloom filters
- Peer exchange / set reconciliation
- Keyhive integration
- Count-Min Sketch for corpus statistics

These remain in the v2 design. The v1.5 interface changes are forward-compatible with v2.
