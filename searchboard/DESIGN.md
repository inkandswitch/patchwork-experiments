# Searchboard — Architecture & Design

## System Overview

The searchboard is a local-first search and indexing system built on Automerge. It consists of three layers:

```
┌─────────────────────────────────────────────┐
│             Searchboard UI                  │
│  Composes indexer outputs for rendering.    │
│  Knows which fields it wants (title, type). │
│  Never bypasses the indexing system.        │
├─────────────────────────────────────────────┤
│          IndexEngine (class)                │
│  Generic framework. Manages folder trees,   │
│  heads tracking, index documents, worker    │
│  repos. Never interprets indexer data.      │
├─────────────────────────────────────────────┤
│           Indexer Plugins                   │
│  Dynamically registered via plugin registry.│
│  Own their data, storage layout, queries,   │
│  and metadata.                              │
│  (datatype, title, fulltext, vector, ...)   │
└─────────────────────────────────────────────┘
```

## Core Principles

### 1. Engine Genericity

The engine is a framework, not a domain model. It orchestrates initialization, indexing, and search across all registered indexers. It never inspects or interprets the `data` field of index documents, never references indexers by ID, and never reaches into folder document structure for metadata.

The engine's responsibilities:

- Walk the folder tree, discover documents
- Track document staleness via heads
- Create and manage index documents (one per folder-indexer pair)
- Delegate indexing, storage, querying, filtering, and metadata to indexers
- Merge and rank search results from multiple indexers

### 2. Uniform Per-Doc Storage

All indexers use the same storage model: `indexDoc.data[docUrl] = T` where `T` is the indexer's raw data type. The engine handles creation, deletion, and heads tracking uniformly. Indexers define `extract()` to produce `T` and optionally `write()` to surgically update the Automerge proxy instead of wholesale replacement.

Complex data structures (inverted indexes, IDF tables) are built in-memory by `build()` and maintained incrementally by `update()`. The stored form is simple and Automerge-friendly; the in-memory form is optimized for queries.

### 3. Index-or-Nothing

All search, metadata, and display flows go through indexes. There are no fallback paths, no side doors that bypass the indexing system. If a document is not indexed, the UI shows degraded info (truncated URL, no type badge) rather than silently fetching metadata from another source.

### 4. UI Composition

The searchboard UI composes indexer outputs for rendering. It calls `engine.describe(docUrl)` to get a merged `Record<string, unknown>` from all indexers, then picks out the fields it needs (`title`, `type`, etc.). It does not know which indexer provided which field.

## Key Interfaces

### Indexer<T, S>

```typescript
type Indexer<T, S = unknown> = {
  version: number;

  // Extract data from a document — stored as indexDoc.data[docUrl]
  extract(doc: unknown, meta: DocMeta, signal?: AbortSignal): Promise<T | null>;

  // Hydrate in-memory state from all stored entries across folders
  build(entries: Iterable<[AutomergeUrl, T]>): S;

  // Incremental in-memory update (null = doc removed)
  update(state: S, docUrl: AutomergeUrl, entry: T | null): S;

  // Query in-memory state
  search(query: ParsedQuery, state: S): Promise<SearchResult[]>;

  // Surgical Automerge write: mutate stored proxy to match fresh data.
  // If absent, engine does wholesale replacement (fine for small data).
  write?(stored: any, fresh: T): void;

  // Filter constraint for search (optional)
  filter?(query: ParsedQuery, state: S): Set<AutomergeUrl> | null;

  // Per-doc metadata for UI display (optional)
  describe?(
    state: S,
    docUrl: AutomergeUrl
  ): Record<string, unknown> | undefined;

  // Self-compaction trigger (optional)
  shouldCompact?(stats: CompactStats): boolean;
};
```

Indexer IDs come from the plugin registry — `id` is not a field on the interface.

### IndexDoc — on-disk Automerge document per (folder, indexer) pair

```typescript
type IndexDoc = {
  "@patchwork": { type: "patchwork:index-data" };
  indexerId: string;
  indexerVersion: number;
  heads: Record<AutomergeUrl, HeadsEntry>;
  data: Record<AutomergeUrl, unknown>; // uniform per-doc storage
};
```

### IndexEngine — public API

```typescript
class IndexEngine {
  init(rootUrl, repo, onProgress?): Promise<void>;
  destroy(): void;

  search(query: string | ParsedQuery): Promise<SearchResult[]>;
  describe(docUrl): Record<string, unknown>;

  needsIndexing(folderUrl): boolean;
  indexFolder(folderUrl, options?): Promise<void>;
  indexDoc(docUrl): Promise<void>;

  clearAll(): void;
  clearFolder(folderUrl): void;
  compactFolder(folderUrl): void;
  compactAll(): number;

  clearFailedIndex(folderUrl, indexerId): void;
  clearAllFailedIndexes(): number;

  stats(): EngineStats;
  folderStatus(folderUrl): FolderStatus | undefined;

  readonly versionWarning: string | null;
  reindexLoop: { start(); stop(); isRunning() };
}
```

## Data Flow

### Initialization

1. Load indexer plugins from registry
2. Walk folder tree from root — discover folders, build reverse lookup (docUrl -> folderUrls)
3. Load pending index documents (parallel, with timeout)
4. Check engine version and indexer versions, destroy stale indexes
5. Hydrate in-memory state: `indexer.build(collectEntries())` for each indexer

### Search

1. Parse query into `{ terms, phrases, filters }`
2. Collect filter constraints: call `indexer.filter(query, state)` on all indexers, intersect returned sets
3. Run `indexer.search(query, state)` on all indexers in parallel
4. Merge results by doc URL: sum scores, concatenate matches
5. Apply filter constraints
6. Sort by score, return top 50

### Indexing a Document (`indexOneDoc`)

For each indexer:

1. Check staleness via heads — skip if fully up to date
2. Call `indexer.extract(doc, meta)` to produce fresh data `T`
3. Compare with stored data — if unchanged AND heads match, skip `change()` entirely
4. Inside `handle.change()`:
   - If indexer has `write()` and stored data exists: call `write(stored, fresh)` for surgical update
   - Otherwise: wholesale replace `d.data[docUrl] = data`
   - Update heads tracking
5. If data changed: call `indexer.update(state, docUrl, data)` for incremental in-memory update

### Heads Tracking

Each entry in `indexDoc.heads[docUrl]` stores:

- `current`: the heads at the time of last indexing
- `past`: all heads ever seen (used to skip docs that haven't changed)

`applyHeadsUpdate` merges old current into past, records new heads in past, and only replaces `current` if the heads actually differ (avoids redundant Automerge ops).

### What Gets Indexed, and When

The searchboard indexes what the person opens, one level deep, in the background. Nothing is indexed just because the sidebar started:

- **Opened folders**: a folder a person opens in the tree (`folder.tsx` calls `folderIndexActions().opened(url)` when its expanded state goes from closed to open; a folder already open when the tree appears doesn't count, nor does a search's view of the tree) is indexed if `engine.needsIndexing(url)`: the engine found it and it lacks an index doc for one of the running indexers. Opening never waits on indexing.
- **On request**: "Index everything" in the index panel (recursive from the root) and a folder's menu "Index" (this folder, or recursively).

Nothing is indexed recursively unless someone asks. All of these take turns, so one `indexFolder` runs at a time; opened folders wait in a queue, in the order opened. A document a person opens is re-checked a few seconds later, so its index follows its edits. The background reindex loop, which re-checks every document in the folders already indexed, runs only where a person has started it in the index panel (`searchboard:reindex-loop` set to `on` in localStorage): each check loads the document into the tab's Repo, which keeps every document it has loaded, so a pass over a large tree can run the tab out of memory. While a job runs, a line under the search box says how far it has got ("Indexing 40/120…", and "with embeddings" when the model is on); it shows nothing when idle.

Embeddings (`nomic-embed-1.5`) run where the Tasks package is installed (`tasks-next` in the `patchwork:library` registry, re-checked as the registry changes, since the library may register after the sidebar mounts), unless the person turns them off with the toggle (`searchboard:embeddings` in localStorage). The model only ever runs in the person's pool, so without Tasks there are no embeddings: the toggle is disabled and says they need the Tasks package.

## Performance Architecture

- **Surgical writes**: Indexers can implement `write()` to diff old vs new data and apply only granular Automerge mutations, dramatically reducing op count (e.g., ~5-10 ops for a minor edit vs ~1600 for wholesale replacement).
- **No-op skipping**: If extracted data is unchanged and heads match, the `change()` call is skipped entirely — zero ops.
- **Heads dedup**: `applyHeadsUpdate` only replaces `entry.current` when heads actually differ.
- **Yield to main**: `yieldToMain()` calls between documents to keep the UI responsive.
- **Compaction**: Self-compaction via `shouldCompact()` rewrites index documents without history.

## Text Extraction & Caps

Text extraction (`text-extraction.ts`) uses typed JSONPath rules for known document types and a recursive string walker as fallback. Multiple layers of protection prevent oversized index entries:

- Input text capped at 100KB (~18,000 words)
- Unique terms capped at 1,000 per document
- Tokens longer than 25 characters are skipped
- `data:` URI strings are skipped in the fallback extractor

## Current Indexers

| ID         | Version | Stored T                 | In-memory S                                                          | describe    | filter   | write         |
| ---------- | ------- | ------------------------ | -------------------------------------------------------------------- | ----------- | -------- | ------------- |
| `datatype` | 3       | `ImmutableString`        | `{ typeToUrls: Map<string, Set<url>>, docToType: Map<url, string> }` | `{ type }`  | `type:X` | —             |
| `title`    | 3       | `ImmutableString`        | `Map<url, TitleEntry>`                                               | `{ title }` | —        | —             |
| `fulltext` | 6       | `Record<string, number>` | Inverted index + reverse index + BM25 stats                          | —           | —        | surgical diff |
| `nomic-embed-1.5` (on with Tasks; every type with text) | 5 | `{ vector: Uint8Array, textHash }` | `Map<url, { vector: Float32Array, textHash }>` | — | — | — |

## Heavy Work Runs as Tasks

Indexers run in the search worker, which takes one request at a time. Work too heavy for it (the embedding model) is handed to the Tasks package through the context every indexer gets:

```typescript
type IndexerContext<S> = {
  runTask(ask: { importUrl: string; input: unknown; key: string; needs?: string[] }): Promise<unknown>;
  state: S | null; // the indexer's own query state, as it is now
};
```

The worker can't reach the plugin registry, so it posts the ask to the tab (`indexer-client.ts`), which asks the Tasks client library `tasks-next` (`search/tasks.ts`). The embedding asks say `atOnce: 1`, so a machine runs one of them at a time and loads the model in one worker; the rest wait in the queue, or go to another of the person's machines. The task's code is named by the package's automerge url, so any of the person's pools can run it. Where Tasks isn't installed (or its library hasn't registered yet), `runTask` rejects with `NO_TASKS`. An indexer that gets it from `extract` lets it through, and the engine leaves the doc unrecorded, without a warning, for a later pass.

`nomic-embed-1.5` (`indexers/vector.ts`) works this way:

- **Extract**: it reads the doc's text in the worker. If the text's hash equals the stored entry's, it keeps that vector. Otherwise it asks `model/embed-task.ts` (built as `dist/task/embed-task.js`) to embed the doc as of the heads the engine is indexing. The task reads the doc itself, after `containsHeads`, so no text is copied into the person's queue. The key is the doc's url and text hash.
- **Query**: it embeds the query the same way, with the search prefix.
- **`ask`**: it embeds texts for tools (`engine.ask("nomic-embed-1.5", { embed, purpose })`).

The model only ever runs as Tasks work: without Tasks there are no embeddings (the searchboard's toggle says so), query embedding finds nothing, and `ask` rejects. The model code is `model/nomic.ts`, bundled only into the task. A pool keeps an idle worker for its next task, so the model stays loaded there.

## The Embedding Maps

`map/` holds two folder tools, **Embeddings Map** (2D: clusters, search, live re-embedding of watched docs) and **Embeddings 3D**. They're React, marked `@jsxImportSource react`, which the Solid plugin leaves to esbuild. A map opens its own engine with `onlyIndexers: ["nomic-embed-1.5"]` over its folder (`map/source.ts`). "Index and map" indexes the folder recursively, writing the same index docs the searchboard reads, and a folder already indexed opens straight onto its map. Cluster labels are embedded through `engine.ask`.

## Automerge Scaling Characteristics

Understanding Automerge's cost model is essential for index design decisions.

**Every Automerge map key has CRDT overhead.** Each key in a map carries metadata for conflict resolution, actor IDs, and logical timestamps. 1000 term-count entries = 1000 sets of CRDT metadata, not just 1000 numbers.

**History is append-only.** Every `change()` call appends to the document's history. A "single op" that replaces a large blob is NOT cheaper than many small ops — it adds the entire blob's worth of data to the history. Replacing a 50KB JSON string "in one op" adds 50KB to the history each time, whereas surgically changing 5 individual number values adds only those 5 small ops. The surgical approach wins on total history size when only a few values change (which is the common case for index updates).

**Compaction erases history but creates a new document.** Compaction rewrites the doc without history, resetting the op count. But it produces a new Automerge URL, so all references must be updated. Frequent compaction = frequent URL churn.

**Sync cost scales with doc size.** Larger docs take longer to sync. A 32MB fulltext index doc will fail to transfer entirely over slow connections. Many small docs are better than few large docs for sync reliability.

**Implications for index storage:**

- Prefer flat, per-doc-keyed storage (`data[docUrl] = T`) over deeply nested structures
- Use `ImmutableString` for values that change atomically (titles, types, URLs) — avoids collaborative text CRDT overhead
- Use surgical `write()` for data with many keys where only a few change per update (fulltext term counts)
- Never store large serialized blobs (JSON strings, base64) thinking "it's one op" — the history cost is proportional to blob size, not op count
- Keep individual index docs small enough to sync reliably (<1MB is a good target)

## V1 Limitations

The current system has three fundamental limitations:

1. **Full local indexing doesn't scale.** Every document in every folder must be indexed and loaded into memory at init. For 775 docs the fulltext index is ~880KB with 165k ops. At thousands of docs this becomes untenable — some index docs already grow too large to transfer.

2. **Folder-scoped indexes duplicate work.** A document in 5 folders gets indexed 5 times. Expensive operations (vector embeddings, text extraction) are repeated unnecessarily. Folders are an organizational concept, not a natural boundary for indexing.

3. **No sharing of indexing work between peers.** Each client independently indexes every document. If one device already computed an embedding, other devices redo the same work. There's no mechanism to share derived index data.

4. **Too many doc handles.** ~100 folders × 3 indexers = ~400 Automerge DocHandles. Each handle carries in-memory CRDT state, event listeners, sync state, and storage backend registration. This overhead is unbounded.

---

## V2 Design — Per-Account Forward Index

### Design Goals

- **Better on all metrics**: initial load time, search speed, in-memory size, network traffic, Automerge doc history size
- **Set and forget**: no browser refreshes, correct reactivity, background maintenance
- **Peer sharing**: one device indexes, all your devices (and optionally peers) benefit
- **Progressive enhancement**: always have something, improve with more data
- **Keyhive compatible**: per-doc access control, no information leakage via indexes
- **Simple indexer interface**: the engine handles complexity, indexers stay focused

### Non-Goals (for now)

- Full phrase search (requires positional inverted indexes — deferred)
- Corpus-level inverted indexes shared across peers (deferred, see "Forward vs Inverted" analysis)
- Optimal set reconciliation protocols (start simple, optimize later)

### Architecture Overview

```
┌───────────────────────────────────────────────────────────┐
│  Per-Account Index (private Automerge docs, per-device)   │
│                                                           │
│  Per partition:                                           │
│    Manifest doc  — { [docUrl]: {heads, status} }  (slow)  │
│    Bloom doc     — { [docUrl]: Uint8Array }        (med)  │
│    Indexer docs  — { [docUrl]: indexer data }      (lazy) │
└──────────────────────┬────────────────────────────────────┘
                       │ local read/write
┌──────────────────────┴────────────────────────────────────┐
│  Index Engine                                             │
│  - Extract, build, search (indexers manage own state)     │
│  - Dynamic partition management                           │
│  - Bloom filter construction from indexer tokens          │
│  - Background re-index loop                               │
│  - Peer reconciliation protocol                           │
└──────────────────────┬────────────────────────────────────┘
                       │ presence channel (Uint8Array)
┌──────────────────────┴────────────────────────────────────┐
│  Peer Exchange                                            │
│  1. Reconcile: exchange (docUrl, heads) sets              │
│  2. Optionally invert missing entries for compact wire    │
│  3. Transfer via presence channel                         │
│  4. Receiver integrates into local index                  │
└───────────────────────────────────────────────────────────┘
```

### Key Design Decisions

#### Per-account, not per-folder

The index is a flat map keyed by docUrl, scoped to the account holder. A document appears exactly once regardless of how many folders it is in. No folder tree traversal at init. No duplication of indexing work.

The account's doc list (or folder tree) is consulted only during the **indexing pass** to discover new docs, not during init. Init loads the index docs directly.

#### Private to the account holder

Index docs are Automerge documents but are not shared with peers. With Keyhive, read access is restricted to the account holder's own devices. This means:

- **Single writer**: no concurrent modifications, no CRDT conflict resolution needed for derived data
- **Free compaction**: no URL coordination — nobody else references these docs
- **No information leakage**: your index never reveals which docs you have or what they contain
- **Multi-device sync**: your index is available on all your devices via Automerge sync to your own account, without needing peers online

Peers exchange index data via explicit reconciliation over the presence channel, not by sharing index docs.

#### Why Automerge for private local index?

Even though the index is derived data and single-writer, Automerge provides value:

- **Multi-device availability**: your index syncs to your phone, laptop, desktop via your account doc. You don't need peers online — your own devices share the index like any other Automerge document.
- **Existing infrastructure**: Repo, DocHandle, persistence, and the sync layer are already built.
- **Compaction resets history**: since index docs are private, compaction (rewrite without history → new URL) has no coordination cost.

### Storage Layout

The storage is organized into partitions. Each partition covers a subset of docs and contains three layers with different change frequencies:

#### Manifest doc (loads first, slow-changing)

```typescript
type ManifestDoc = {
  "@patchwork": { type: "patchwork:index-manifest" };
  engineVersion: number;
  docs: {
    [docUrl: AutomergeUrl]: {
      heads: HeadsEntry;       // current + past heads (see "Heads Tracking")
      indexerStatus: {
        [indexerId: string]: "ok" | "failed" | "stale";
      };
    };
  };
};
```

The manifest is the first thing loaded at init. At ~100 bytes per entry (heads + status), a manifest covering 500 docs is ~50KB. Manifests change only when a doc is first indexed, re-indexed at a new version, or removed. This keeps history growth minimal.

Heads are stored once per doc, not per-indexer — eliminating the duplication in v1 (where heads were per folder per indexer). The heads model retains the `current` + `past` structure from v1 for correctness (see "Heads Tracking" below).

#### Bloom doc (loaded second, medium change frequency)

```typescript
type BloomDoc = {
  "@patchwork": { type: "patchwork:index-bloom" };
  blooms: { [docUrl: AutomergeUrl]: Uint8Array };  // ~1.2KB per doc
};
```

Bloom filters are stored separately from the manifest because they change whenever a doc's content changes significantly. Keeping them out of the manifest avoids polluting the manifest's history with ~1.2KB replacements on every re-index.

The bloom doc loads after the manifest and enables immediate approximate search before any indexer data has loaded. A bloom doc covering 500 docs is ~600KB.

#### Per-indexer data docs (loaded lazily, or never)

```typescript
type IndexerDataDoc = {
  "@patchwork": { type: "patchwork:index-data" };
  indexerId: string;
  indexerVersion: number;
  data: { [docUrl: AutomergeUrl]: unknown };
};
```

Each indexer gets one or more data docs per partition. These docs don't _need_ to be loaded at all if the bloom filter is sufficient or device memory is constrained. When loaded, they enable BM25 ranking and precise queries.

#### Dynamic Partitioning

Because index docs are private, the partition structure is purely a local implementation detail. No peer needs to agree on partition boundaries.

The engine manages partitioning transparently:

1. Start with one partition (one manifest + one bloom doc + one doc per indexer).
2. When a partition's docs exceed a size threshold, split by hash prefix of docUrl.
3. Splits are local: create new docs, move entries, update a local partition table.
4. Merges happen when partitions shrink (e.g., docs removed due to access revocation).

Indexers are unaware of partitioning. The engine presents a flat `Map<AutomergeUrl, T>` to indexers regardless of how many underlying docs store the data.

#### Heads Tracking

Staleness detection in a CRDT system is non-trivial. When the index syncs across the account holder's devices independently from source docs, the stored heads can be **ahead** of the local source doc (e.g., device A indexed a newer version, the manifest synced to device B, but the source doc hasn't synced yet). A simple "heads differ → re-index" would downgrade the index by re-extracting from an older local doc.

The v1 heads model (`current` + `past`) handles this correctly and is retained:

- `current`: the heads at the time of last indexing
- `past`: all heads ever seen

The staleness check (`shouldProceedWithIndexing`):
1. If all current doc heads are in the `past` set → already processed, skip
2. If the stored `current` heads are in the doc's history (`hasHeads`) → doc moved forward, re-index
3. Otherwise → stored heads are ahead of or concurrent with local doc, don't re-index

The v2 improvement: heads are stored once per doc in the manifest, not duplicated across indexers and folders. The staleness logic is the same; the storage is deduplicated.

**Known limitations**: the `past` set grows without bound. Checking staleness requires Automerge APIs that currently need full doc materialization (see `AUTOMERGE-FUTURE` comments in v1 source). Future Automerge APIs for cheap heads access would significantly improve the background re-index loop's efficiency.

### Bloom Filters

#### Every indexer contributes tokens to a single per-doc Bloom filter

When a document is indexed, each indexer contributes searchable tokens to a single Bloom filter stored in the bloom doc:

- Fulltext indexer contributes terms: `"lasagna"`, `"cheese"`, `"sauce"`, ...
- Datatype indexer contributes: `"type:recipe"` (namespaced)
- Title indexer contributes: `"title:grandmas"`, `"title:lasagna"` (namespaced)

Namespacing prevents cross-indexer collision (the word "recipe" in body text shouldn't match a `type:recipe` filter query).

#### Bloom filter properties

A Bloom filter is a bit array (stored as `Uint8Array`) that supports set membership queries:

- **No false negatives**: if a term was inserted, the filter always says YES. Every relevant document is found.
- **Some false positives**: the filter may say YES for a term that was never inserted (~1% probability at standard sizing). A few irrelevant docs may be included as candidates.

For search, this means: **you find every document you should find, plus occasionally a few you shouldn't.** False matches are filtered out when full index data is available, or shown as unranked candidates on constrained devices.

#### Sizing

| Terms per doc | False positive rate | Bytes (Uint8Array) | Hash functions |
| ------------- | ------------------- | ------------------ | -------------- |
| 500           | 1%                  | 600                | 7              |
| 1,000         | 1%                  | 1,200              | 7              |
| 1,000         | 0.1%                | 1,797              | 10             |

At 1% FPR with 1,000 terms: ~1.2KB per doc. For 10,000 docs: ~12MB total.

#### Bloom filters and progressive enhancement

Bloom filters are cheap enough that every device can hold them for every doc. They are the baseline capability tier:

| Device              | Data held                          | Search capability                                            |
| ------------------- | ---------------------------------- | ------------------------------------------------------------ |
| Phone / constrained | Manifest + bloom docs only         | Candidate filtering, metadata search, unranked results       |
| Laptop / normal     | Manifest + bloom + indexer data    | BM25 ranking for locally-indexed docs, candidates for remote |
| Full / server       | Everything                         | Full ranking, all query types                                |

### Peer Exchange via Set Reconciliation

Set reconciliation is an **optimization**, not a requirement. Every client can build its own indexes locally from whatever docs it has access to. Reconciliation lets peers skip redundant work by sharing already-computed index data.

#### Protocol walkthrough

**Setup**: Peer A has indexed docs {D1, D2, D3, D4, D5}. Peer B has indexed docs {D3, D4, D5, D6, D7}.

**Step 1 — Reconcile.** Exchange `(docUrl, heads)` sets to discover the symmetric difference. Both peers learn:

- A has {D1, D2} that B doesn't
- B has {D6, D7} that A doesn't
- D3-D5 are common (compare heads to detect stale entries)

For the near term, exchange the full list of `(docUrl, headsHash)` pairs. For 1,000 docs at ~50 bytes each, ~50KB. For 10,000 docs, ~500KB. Optimize later with Negentropy or [Rateless IBLT](https://arxiv.org/abs/2402.02668) if scale demands it.

**Step 2 — Exchange index data.** Send the missing entries to the peer. The baseline is sending forward entries directly. As an optional optimization, the sender can **invert** the batch from forward form (per-doc) into inverted form (per-term) before sending — this deduplicates term strings and saves 50-60% bandwidth for fulltext data.

**Bandwidth savings from inversion (optional optimization):**

For a batch of D docs, v unique terms per doc, V unique terms across the batch:

```
S_forward  = D × 37 + D × v × (t + c)     // t ≈ 8 bytes avg term, c ≈ 2 bytes count
S_inverted = D × 37 + V × t + D × v × (r + c)  // r = doc-index ref size
```

With 1-byte doc references (batch ≤ 255 docs):

| Batch size | Forward | Inverted (r=1) | Savings |
| ---------- | ------- | -------------- | ------- |
| 10 docs    | 53KB    | 37KB           | 30%     |
| 100 docs   | 504KB   | 218KB          | 57%     |
| 1,000 docs | 5.0MB   | 2.2MB          | 56%     |

Savings improve with batch size because vocabulary overlap increases (Heaps' law: unique terms grow as ~N^0.5 while total term occurrences grow as ~N).

When inverting, the doc-index lookup is implicit: both peers derived the same sorted list of docUrls from the reconciliation result. Position in the sorted list IS the integer index. No lookup table is sent.

**Step 3 — Integrate.** Receiver updates their local forward index docs and rebuilds in-memory state.

### Indexer Interface (v2)

```typescript
type Indexer<T, S = unknown> = {
  version: number;

  // Extract data from a document — the forward index entry
  extract(doc: unknown, meta: DocMeta, signal?: AbortSignal): Promise<T | null>;

  // Contribute tokens for the per-doc Bloom filter (optional)
  tokens?(data: T): string[];

  // Hydrate in-memory state from all stored entries
  build(entries: Iterable<[AutomergeUrl, T]>): S;

  // Incremental in-memory update (null = doc removed)
  update(state: S, docUrl: AutomergeUrl, entry: T | null): S;

  // Query in-memory state
  search(query: ParsedQuery, state: S): Promise<SearchResult[]>;

  // Per-doc metadata for UI display (optional)
  describe?(state: S, docUrl: AutomergeUrl): Record<string, unknown> | undefined;

  // Filter constraint for search (optional)
  filter?(query: ParsedQuery, state: S): Set<AutomergeUrl> | null;
};
```

Compared to v1:

- `write()` is removed — the engine handles storage uniformly (no surgical writes needed; the engine manages private docs and can compact freely)
- `shouldCompact()` is removed — the engine compacts its private docs as needed
- `tokens()` is new — contribute searchable tokens to the per-doc Bloom filter
- `build()` / `update()` / `search()` are retained — indexers manage their own in-memory query state (e.g., the fulltext indexer builds an inverted index in `build()` and queries it in `search()`; the engine shouldn't need to understand indexer-specific data structures)

Indexer IDs still come from the plugin registry.

### Forward vs Inverted: Analysis

The forward index (doc → data) and inverted index (term → docs) are two representations of the same information. They have different strengths:

| Property                | Forward                             | Inverted                                           |
| ----------------------- | ----------------------------------- | -------------------------------------------------- |
| **Production**          | Natural (index one doc at a time)   | Unnatural (must update many posting lists per doc) |
| **Per-doc sharing**     | Natural (self-contained entry)      | Unnatural (data scattered across posting lists)    |
| **Query lookup**        | Scan all docs: O(N)                 | Direct term lookup: O(1)                           |
| **Storage compactness** | Term strings duplicated across docs | Term strings stored once                           |
| **Corpus statistics**   | Must compute at query time          | Fall out of posting list lengths                   |
| **Phrase search**       | O(N × doc_length)                   | O(min posting list) — improves as corpus grows     |

**V2 uses forward storage with query-time inversion.** Forward entries are stored in Automerge (per-doc atoms, easy to produce and share). At query time, the engine builds an in-memory inverted index from the forward entries — this is identical to what v1's `build()` already does. The inverted structure exists only in memory, where map keys are free.

For peer exchange, forward entries are **inverted before sending** to reduce wire size (term string deduplication). The wire format is inverted; the storage format is forward. Each representation is used where it's strongest.

**Deferred**: corpus-level inverted indexes, phrase search with positional data. These would require either a shared inverted index structure (with CRDT overhead concerns) or a more sophisticated sync protocol. The v2 forward-with-query-time-inversion approach covers term search, metadata filtering, and title matching well.

### Relation to PVH's Merged-Inverted-Index Proposal

Peter's proposal: store an inverted index as an Automerge doc (`{ "lasagna": [docId1, docId2, ...] }`) and merge users' indexes via `repo.merge()`. Automerge's map/list merge gives union-of-postings naturally.

This is elegant but has practical issues:

- **CRDT overhead per term key**: 1000 terms = 1000 map keys with actor IDs, timestamps, tombstone tracking
- **Deletion resurrection**: removing a doc from a collection and merging with a peer who still has it will resurrect the entry
- **Collection statistics don't merge**: BM25 IDF depends on the collection, not individual postings. Two merged indexes have correct postings but incorrect IDF values — you'd need to recompute at query time anyway

V2 differs in where merge happens: Peter merges at storage level (Automerge merge of inverted docs), v2 merges at query time (combine forward entries, build inverted index in memory). The cursor/ref idea from Peter's proposal remains independently valuable for future positional indexing.

### BM25 and Collection Statistics

BM25 scoring requires corpus-level statistics:

- `df(t)` — document frequency (how many docs contain term t)
- `N` — total documents
- `avgdl` — average document length

In v2, these are computed from whatever forward entries exist locally. This means two users with different entry sets compute different IDF values.

**When this matters**: if a term is common corpus-wide but rare in your local sample, your IDF overestimates its importance. Example: "sauce" in 400/1000 docs globally but 8/200 locally → local IDF is ~3.2 vs true IDF of ~0.47. Rankings are distorted.

**When it doesn't matter**: IDF is logarithmic in df, so moderate sampling errors produce small ranking effects. For small-to-medium workspaces where you have most docs indexed, rankings are approximately correct.

**Mitigation** (future): peers could exchange compact collection statistics (e.g., a Count-Min Sketch of df values) separately from full index data. This would improve IDF estimates without requiring full forward entries from peers.

### Comparison to V1

For a workspace with 1,000 docs and 3 indexers:

| Metric                         | V1 (current)                                          | V2 (proposed)                                                |
| ------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------ |
| **Doc handles at init**        | ~400 (folders × indexers)                             | ~5 per partition (manifest + bloom + indexer docs)           |
| **Init load time**             | Sequential folder walk + parallel index loads (~2-5s) | Load manifests first (small), bloom + data lazily            |
| **Search speed**               | ~1ms (in-memory inverted index)                       | ~1ms (same approach)                                         |
| **Duplication**                | Doc in 5 folders → indexed 5×                         | Each doc indexed once                                        |
| **Heads storage**              | Per folder × per indexer (duplicated)                 | Once per doc in manifest                                     |
| **Automerge ops per re-index** | ~1600 per doc (per-term map keys for fulltext)        | ~5-10 per doc (surgical map updates, same as now)            |
| **Peer sharing**               | None (each client re-indexes independently)           | Set reconciliation + batch exchange via presence             |
| **Progressive enhancement**    | None (full index or nothing)                          | Bloom filter tier → full index (indexer data can never load) |
| **Privacy / Keyhive**          | Shared folder indexes may leak doc existence          | Private per-account, explicit peer exchange                  |

### Prior Art & References

- **Positional inverted indexes**: Manning, Raghavan, Schütze, [_Introduction to Information Retrieval_](https://nlp.stanford.edu/IR-book/), Ch. 2.4
- **BM25**: Robertson & Zaragoza, [_The Probabilistic Relevance Framework: BM25 and Beyond_](https://www.staff.city.ac.uk/~sbrp622/papers/foundations_bm25_review.pdf)
- **Bloom filters**: Bloom, [_Space/Time Trade-offs in Hash Coding with Allowable Errors_](https://dl.acm.org/doi/10.1145/362686.362692), 1970
- **Count-Min Sketch**: Cormode & Muthukrishnan, [_An Improved Data Stream Summary_](https://dl.acm.org/doi/10.1016/j.jalgor.2003.12.001), 2005
- **Set reconciliation**: [Negentropy](https://github.com/hoytech/negentropy) (range-based, used by Nostr); Eppstein et al., [Difference Digests](https://dl.acm.org/doi/10.1145/2018436.2018462) (IBLTs); Yang et al., [Rateless IBLT](https://arxiv.org/abs/2402.02668) (SIGCOMM 2024)
- **Prolly trees**: content-defined B-trees for deterministic structure (used by [Dolt](https://www.dolthub.com/blog/2024-03-08-prolly-trees/))
- **P2P search**: Cuenca-Acuna et al., [PlanetP](https://dl.acm.org/doi/10.1145/776985.776995) (gossip + Bloom filter summaries)
- **Federated search**: CORI algorithm for merging ranked results from independent indexes
- **CouchDB views**: Map/reduce views over documents, incrementally maintained — conceptually similar to `extract()` → forward index entry
- **Heaps' law**: vocabulary size grows as ~N^β (β ≈ 0.4–0.6) — explains why inverted batch deduplication improves with batch size

### Open Questions

- **Doc topology**: the three-layer-per-partition structure (manifest / bloom / indexer data) is conceptually clean but the concrete partitioning heuristics need working out. What size threshold triggers a split? How do we avoid thrashing near the threshold?
- **Past heads growth**: the `past` heads set grows without bound. Is this acceptable, or do we need a bounded replacement (LRU, periodic reset)? For expensive indexers (future: embeddings), an extraction cache keyed by `(docUrl, heads)` might be better than unbounded past heads.
- **Automerge heads API**: efficient staleness checking depends on future Automerge APIs for getting heads without full doc materialization. The design assumes this will exist.
- **Reactivity**: without folder doc subscriptions, how does the engine detect source doc changes? Options: background polling loop (already exists in v1), UI-layer notification for actively-viewed docs, repo-level change events. Needs concrete design.
- **Collection statistics sharing**: can peers exchange compact df approximations (Count-Min Sketch) separately from full index data to improve BM25 ranking?
- **Trust**: if you receive a peer's index entry, how do you verify it was computed correctly?
- **GC**: how are index entries for deleted or revoked-access documents cleaned up?
- **Reconciliation protocol scaling**: at what corpus size does exchanging full `(docUrl, heads)` lists become too expensive, requiring Negentropy or Rateless IBLT?
- **Keyhive integration**: how does the reconciliation protocol verify that a peer has read access to a doc before sharing its index entry? Can Keyhive capabilities be used for this?
