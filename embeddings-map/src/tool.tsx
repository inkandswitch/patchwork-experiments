import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import type { AutomergeUrl, Repo } from '@automerge/automerge-repo';
import { useDocument, useRepo } from '@automerge/automerge-repo-react-hooks';
import { RepoContext } from '@automerge/automerge-repo-react-hooks';
import { createRoot } from 'react-dom/client';
import type { ToolRender } from '@inkandswitch/patchwork-plugins';
import type { FolderDoc, DocLink } from '@inkandswitch/patchwork-filesystem';
import {
  computeEmbeddings,
  getCachedEmbeddings,
  type Embedder,
  loadExtractionRules,
  saveExtractionRules,
  previewExtraction,
  getActiveDevice,
  type EmbedProgress,
  type ExtractionRules,
} from './embeddings';
import { projectToUMAP, projectToUMAP3D, type Projector } from './projection';
import { clusterAndLabel, type Cluster } from './clustering';
import { embedderFor } from './task-embedder';
import { MapView, type MapPoint } from './MapView';
import type { ScenePoint } from './SceneView3D';

// three.js comes only with the 3D view, so the 2D map does not load it.
const SceneView = lazy(() => import('./SceneView3D').then((m) => ({ default: m.SceneView })));
import './index.css';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LeafDoc = {
  doc: DocLink;
  path: string[];
};

type ViewState =
  | { kind: 'table' }
  | { kind: 'embedding'; progress: EmbedProgress }
  | {
      kind: 'scene';
      points: MapPoint[];
      clusters: Cluster[];
      vectors: Map<AutomergeUrl, number[]>;
      projector: Projector;
    }
  | { kind: 'scene3d'; points: ScenePoint[] };

/** The 2D map (clusters, search, live re-embedding) or the 3D scene (coloured by folder). */
type Mode = '2d' | '3d';

// ---------------------------------------------------------------------------
// localStorage persistence for filters
// ---------------------------------------------------------------------------

const LS_TYPE_FILTERS = 'embeddings-map:type-filters';
const LS_OVERRIDES = 'embeddings-map:overrides';
const DEFAULT_INCLUDED_TYPES = new Set(['essay']);

function loadTypeFilters(): Map<string, boolean> {
  try {
    const raw = localStorage.getItem(LS_TYPE_FILTERS);
    if (raw) return new Map(JSON.parse(raw));
  } catch { /* ignore */ }
  return new Map();
}

function saveTypeFilters(filters: Map<string, boolean>): void {
  try {
    localStorage.setItem(LS_TYPE_FILTERS, JSON.stringify(Array.from(filters.entries())));
  } catch { /* ignore */ }
}

function loadOverrides(): Map<AutomergeUrl, boolean> {
  try {
    const raw = localStorage.getItem(LS_OVERRIDES);
    if (raw) return new Map(JSON.parse(raw));
  } catch { /* ignore */ }
  return new Map();
}

function saveOverrides(overrides: Map<AutomergeUrl, boolean>): void {
  try {
    localStorage.setItem(LS_OVERRIDES, JSON.stringify(Array.from(overrides.entries())));
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Recursive folder walker
// ---------------------------------------------------------------------------

async function collectLeafDocs(
  repo: Repo,
  folderUrl: AutomergeUrl,
  path: string[] = [],
): Promise<LeafDoc[]> {
  try {
    const handle = await repo.find<FolderDoc>(folderUrl);
    if (handle.isUnavailable() || handle.isDeleted()) return [];
    const folder = handle.doc();
    if (!folder?.docs) return [];

    const results: LeafDoc[] = [];
    await Promise.all(
      folder.docs.map(async (docLink: DocLink) => {
        try {
          if (docLink.type === 'folder') {
            const nested = await collectLeafDocs(repo, docLink.url, [...path, docLink.name]);
            results.push(...nested);
          } else {
            results.push({ doc: docLink, path });
          }
        } catch (e) {
          console.warn(`Skipping doc "${docLink.name}" (${docLink.url}):`, e);
        }
      }),
    );
    return results;
  } catch (e) {
    console.warn(`Failed to load folder ${folderUrl}:`, e);
    return [];
  }
}

// ---------------------------------------------------------------------------
// JSONPath placeholder examples per type
// ---------------------------------------------------------------------------

const JSONPATH_EXAMPLES: Record<string, string> = {
  essay: '$.content',
  markdown: '$.content',
  tldraw: '$.store.*.props.text',
  todo: '$.title, $.todos[*].description',
  chat: '$.title, $.messages[*].content.text',
  file: '$.content',
};

// ---------------------------------------------------------------------------
// React entry point
// ---------------------------------------------------------------------------

export const EmbeddingsMapTool: ToolRender = (handle, element) => {
  element.style.width = '100%';
  element.style.height = '100%';
  element.style.position = 'relative';
  element.style.overflow = 'hidden';

  const repo = element.repo;
  const root = createRoot(element);
  root.render(
    <RepoContext.Provider value={repo}>
      <EmbeddingsMap docUrl={handle.url} hostElement={element} mode="2d" />
    </RepoContext.Provider>,
  );
  return () => root.unmount();
};

/** The same folder, embeddings and cache as the map, shown as points in 3D. */
export const Embeddings3DTool: ToolRender = (handle, element) => {
  const repo = element.repo;
  const root = createRoot(element);
  root.render(
    <RepoContext.Provider value={repo}>
      <EmbeddingsMap docUrl={handle.url} hostElement={element} mode="3d" />
    </RepoContext.Provider>,
  );
  return () => root.unmount();
};

// ---------------------------------------------------------------------------
// Progress display helper
// ---------------------------------------------------------------------------

function progressLabel(p: EmbedProgress): string {
  const skippedNote = p.skipped ? ` (${p.skipped} unavailable)` : '';
  switch (p.phase) {
    case 'serializing':
      return `Loading docs... ${p.current}/${p.total}${skippedNote}`;
    case 'checking-cache':
      return `Checking cache... ${p.current}/${p.total}${skippedNote}`;
    case 'loading-model': {
      const detail = p.detail ? ` — ${p.detail}` : ' (first download ~137MB)';
      return `Loading model${detail}${skippedNote}`;
    }
    case 'embedding': {
      const device = p.device ?? getActiveDevice();
      const tag = device === 'webgpu' ? ' [GPU]' : ' [CPU]';
      return `Embedding ${p.current}/${p.total}${p.detail ? ` — ${p.detail}` : ''}${tag}${skippedNote}`;
    }
    case 'projecting':
      return `PCA + UMAP projection...${skippedNote}`;
    case 'clustering':
      return `Clustering & labeling (c-TF-IDF)...${skippedNote}`;
    case 'done':
      return `Done${skippedNote}`;
  }
}

// ---------------------------------------------------------------------------
// Cluster lookup helper
// ---------------------------------------------------------------------------

function buildClusterLookup(
  clusters: Cluster[],
  leaves: LeafDoc[],
): Map<AutomergeUrl, { clusterId: number; color: [number, number, number] }> {
  const lookup = new Map<AutomergeUrl, { clusterId: number; color: [number, number, number] }>();
  for (const cluster of clusters) {
    for (const idx of cluster.memberIndices) {
      const leaf = leaves[idx];
      if (leaf) {
        lookup.set(leaf.doc.url, { clusterId: cluster.id, color: cluster.color });
      }
    }
  }
  return lookup;
}

// ---------------------------------------------------------------------------
// Scene builder (shared between cache and fresh-embed paths)
// ---------------------------------------------------------------------------

async function buildScene(
  leaves: LeafDoc[],
  vectors: Map<AutomergeUrl, number[]>,
  docTexts: Map<AutomergeUrl, string>,
  embedder: Embedder,
): Promise<{ points: MapPoint[]; clusters: Cluster[]; projector: Projector } | null> {
  const embeddedLeaves = leaves.filter((l) => vectors.has(l.doc.url));
  if (embeddedLeaves.length < 2) return null;

  const { positions, projector } = await projectToUMAP(vectors);
  const clusters = await clusterAndLabel(embeddedLeaves, positions, vectors, docTexts, (texts) =>
    embedder.embedTexts(texts, 'clustering'),
  );
  const clusterLookup = buildClusterLookup(clusters, embeddedLeaves);

  const points: MapPoint[] = embeddedLeaves.map((leaf) => {
    const info = clusterLookup.get(leaf.doc.url);
    return {
      leaf,
      position: positions.get(leaf.doc.url) ?? [0, 0],
      clusterId: info?.clusterId ?? -1,
      color: info?.color ?? [120, 120, 120],
    };
  });

  return { points, clusters, projector };
}

/** The scene for `mode` from the folder's vectors, or null with fewer than two. */
async function buildView(
  mode: Mode,
  leaves: LeafDoc[],
  vectors: Map<AutomergeUrl, number[]>,
  docTexts: Map<AutomergeUrl, string>,
  embedder: Embedder,
): Promise<ViewState | null> {
  if (mode === '3d') {
    const embedded = leaves.filter((l) => vectors.has(l.doc.url));
    if (embedded.length < 2) return null;
    const positions = await projectToUMAP3D(vectors);
    const points: ScenePoint[] = embedded.map((leaf) => ({
      leaf,
      position: positions.get(leaf.doc.url) ?? [0, 0, 0],
    }));
    return { kind: 'scene3d', points };
  }
  const scene = await buildScene(leaves, vectors, docTexts, embedder);
  return scene && { kind: 'scene', vectors, ...scene };
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

const EmbeddingsMap = ({ docUrl, hostElement, mode }: { docUrl: AutomergeUrl; hostElement: HTMLElement; mode: Mode }) => {
  const repo = useRepo();
  const [folder] = useDocument<FolderDoc>(docUrl);
  const [leafDocs, setLeafDocs] = useState<LeafDoc[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [overrides, setOverrides] = useState<Map<AutomergeUrl, boolean>>(loadOverrides);
  const [typeFilters, setTypeFilters] = useState<Map<string, boolean>>(loadTypeFilters);

  const [extractionRules, setExtractionRules] = useState<ExtractionRules>(loadExtractionRules);
  const [previewResults, setPreviewResults] = useState<Map<string, { charCount: number; failed: boolean }>>(() => new Map());
  const [showRulesEditor, setShowRulesEditor] = useState(false);

  const [view, setView] = useState<ViewState>({ kind: 'table' });
  const cacheChecked = useRef(false);
  const [longDocs, setLongDocs] = useState<string[]>([]);

  // ---- Collect leaf docs ----

  const refresh = useCallback(async () => {
    setLoadingDocs(true);
    setError(null);
    try {
      setLeafDocs(await collectLeafDocs(repo, docUrl));
    } catch (e) {
      setError(`Failed to load folder contents: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoadingDocs(false);
    }
  }, [repo, docUrl]);

  useEffect(() => { if (folder) refresh(); }, [folder, refresh]);

  // ---- Type counts ----

  const uniqueTypes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const leaf of leafDocs) {
      counts.set(leaf.doc.type, (counts.get(leaf.doc.type) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [leafDocs]);

  // Initialize newly-discovered types: default to included only for essay, off for everything else
  useEffect(() => {
    if (leafDocs.length === 0) return;
    setTypeFilters((prev) => {
      const next = new Map(prev);
      let changed = false;
      for (const leaf of leafDocs) {
        if (!next.has(leaf.doc.type)) {
          next.set(leaf.doc.type, DEFAULT_INCLUDED_TYPES.has(leaf.doc.type));
          changed = true;
        }
      }
      if (changed) saveTypeFilters(next);
      return changed ? next : prev;
    });
  }, [leafDocs]);

  // ---- Derive included/excluded rows ----

  const rows = useMemo(
    () =>
      leafDocs.map((leaf) => {
        const override = overrides.get(leaf.doc.url);
        const typeEnabled = typeFilters.get(leaf.doc.type) ?? DEFAULT_INCLUDED_TYPES.has(leaf.doc.type);
        const included = override !== undefined ? override : typeEnabled;
        return { leaf, included };
      }),
    [leafDocs, overrides, typeFilters],
  );

  const includedLeaves = useMemo(
    () => rows.filter((r) => r.included).map((r) => r.leaf),
    [rows],
  );

  const includedCount = includedLeaves.length;

  // ---- Extraction rule preview ----

  const runPreview = useCallback(async (type: string, rule: string) => {
    const sampleLeaf = leafDocs.find((l) => l.doc.type === type);
    if (!sampleLeaf || !rule.trim()) {
      setPreviewResults((prev) => { const next = new Map(prev); next.delete(type); return next; });
      return;
    }
    const result = await previewExtraction(repo, sampleLeaf, rule);
    if (result) {
      setPreviewResults((prev) => { const next = new Map(prev); next.set(type, result); return next; });
    }
  }, [repo, leafDocs]);

  const updateRule = useCallback((type: string, rule: string) => {
    setExtractionRules((prev) => {
      const next = new Map(prev);
      if (rule.trim()) next.set(type, rule);
      else next.delete(type);
      saveExtractionRules(next);
      return next;
    });
    runPreview(type, rule);
  }, [runPreview]);

  // ---- Cache check on first load ----

  useEffect(() => {
    if (cacheChecked.current || loadingDocs || includedLeaves.length === 0) return;
    cacheChecked.current = true;

    (async () => {
      try {
        const cached = await getCachedEmbeddings(repo, includedLeaves, extractionRules);
        if (!cached || cached.vectors.size < 2) return;

        const shown = await buildView(mode, includedLeaves, cached.vectors, cached.docTexts, await embedderFor(repo));
        if (shown) setView(shown);
      } catch (e) {
        console.warn('Cache check failed:', e);
      }
    })();
  }, [loadingDocs, includedLeaves, repo, extractionRules, mode]);

  // ---- Start embedding pipeline ----

  const startEmbedding = useCallback(async () => {
    setError(null);
    setLongDocs([]);
    setView({ kind: 'embedding', progress: { phase: 'serializing', current: 0, total: includedCount } });

    try {
      const embedder = await embedderFor(repo);
      const result = await computeEmbeddings(repo, includedLeaves, extractionRules, embedder, (p) => {
        setView({ kind: 'embedding', progress: p });
        if (p.longDocs?.length) setLongDocs(p.longDocs);
      });

      const { vectors, docTexts } = result;

      setView({ kind: 'embedding', progress: { phase: 'projecting', current: vectors.size, total: vectors.size } });
      const shown = await buildView(mode, includedLeaves, vectors, docTexts, embedder);

      if (!shown) {
        setError(`Only ${vectors.size} document(s) could be embedded — need at least 2.`);
        setView({ kind: 'table' });
        return;
      }

      setView(shown);
    } catch (e) {
      setError(`Embedding failed: ${e instanceof Error ? e.message : String(e)}`);
      setView({ kind: 'table' });
    }
  }, [repo, includedLeaves, includedCount, extractionRules]);

  // ---- Filter toggles (persisted) ----

  const toggleOverride = useCallback((url: AutomergeUrl, currentIncluded: boolean) => {
    setOverrides((prev) => {
      const next = new Map(prev);
      next.set(url, !currentIncluded);
      saveOverrides(next);
      return next;
    });
  }, []);

  const toggleTypeFilter = useCallback((type: string) => {
    setTypeFilters((prev) => {
      const next = new Map(prev);
      next.set(type, !(next.get(type) ?? DEFAULT_INCLUDED_TYPES.has(type)));
      saveTypeFilters(next);
      return next;
    });
    // Clear per-doc overrides for this type so the type toggle takes effect cleanly
    setOverrides((prev) => {
      const next = new Map(prev);
      let changed = false;
      for (const leaf of leafDocs) {
        if (leaf.doc.type === type && next.has(leaf.doc.url)) {
          next.delete(leaf.doc.url);
          changed = true;
        }
      }
      if (changed) saveOverrides(next);
      return changed ? next : prev;
    });
  }, [leafDocs]);

  const goBackToTable = useCallback(() => {
    cacheChecked.current = false;
    setView({ kind: 'table' });
  }, []);

  // ---- Render ----

  if (!folder || loadingDocs) {
    return (
      <div className="emap emap--loading">
        <span className="spinner" />
        <span className="muted">Loading folder contents...</span>
      </div>
    );
  }

  if (view.kind === 'scene3d') {
    return (
      <Suspense fallback={<div className="emap emap--loading"><span className="spinner"></span></div>}>
        <SceneView points={view.points} onBack={goBackToTable} />
      </Suspense>
    );
  }

  if (view.kind === 'scene') {
    return (
      <MapView
        points={view.points}
        clusters={view.clusters}
        vectors={view.vectors}
        projector={view.projector}
        repo={repo}
        extractionRules={extractionRules}
        onBack={goBackToTable}
        hostElement={hostElement}
      />
    );
  }

  const isEmbedding = view.kind === 'embedding';
  const progress = isEmbedding ? view.progress : null;

  return (
    <div className="emap">
      {error && (
        <div className="alert" data-tone="error">
          <span>{error}</span>
          <button className="button button--ghost button--xs" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      {longDocs.length > 0 && (
        <div className="alert" data-tone="warning">
          <span>
            {longDocs.length} doc(s) exceed ~6 000 words and may be truncated:
            {' '}{longDocs.slice(0, 5).join(', ')}
            {longDocs.length > 5 ? ` (+${longDocs.length - 5} more)` : ''}
          </span>
          <button className="button button--ghost button--xs" onClick={() => setLongDocs([])}>Dismiss</button>
        </div>
      )}

      {/* Header */}
      <div className="header">
        <h2>{mode === '3d' ? 'Embeddings 3D' : 'Embeddings Map'}</h2>
        <div className="header__actions">
          <span className="badge">{includedCount}/{rows.length} included</span>
          <button
            className="button button--xs"
            data-active={showRulesEditor || undefined}
            onClick={() => setShowRulesEditor((v) => !v)}
            disabled={isEmbedding}
          >
            Extraction Rules
          </button>
          <button
            className="button button--primary"
            disabled={isEmbedding || includedCount === 0}
            onClick={startEmbedding}
          >
            {isEmbedding ? 'Embedding...' : 'Compute Embeddings'}
          </button>
        </div>
      </div>

      {/* Extraction rules editor */}
      {showRulesEditor && (
        <div className="rules">
          <div className="rules__head">
            <span className="rules__title">Per-type JSONPath extraction</span>
            <a href="https://goessner.net/articles/JsonPath/" target="_blank" rel="noopener noreferrer" className="link">
              Syntax reference
            </a>
          </div>
          {uniqueTypes.map(([type, count]) => {
            const enabled = typeFilters.get(type) ?? DEFAULT_INCLUDED_TYPES.has(type);
            if (!enabled) return null;
            const currentRule = extractionRules.get(type) ?? '';
            const preview = previewResults.get(type);
            const placeholder = JSONPATH_EXAMPLES[type] ?? '$.content';
            return (
              <div key={type} className="rule">
                <span className="badge badge--type">
                  {type}<span className="badge__count">({count})</span>
                </span>
                <input
                  type="text"
                  className="input input--mono"
                  placeholder={placeholder}
                  value={currentRule}
                  onChange={(e) => updateRule(type, e.target.value)}
                  disabled={isEmbedding}
                />
                {preview && (
                  <span className="preview" data-tone={preview.failed ? 'warning' : 'success'}>
                    {preview.failed ? 'fallback: ' : ''}{preview.charCount} chars
                  </span>
                )}
                {!preview && currentRule && (
                  <button className="button button--ghost button--xs" onClick={() => runPreview(type, currentRule)}>Preview</button>
                )}
              </div>
            );
          })}
          <div className="rules__hint">
            Leave empty to use recursive string extraction (universal fallback). Comma-separate multiple JSONPath expressions.
          </div>
        </div>
      )}

      {/* Type filters */}
      {uniqueTypes.length > 1 && (
        <div className="type-filters">
          <span className="type-filters__label">Types:</span>
          {uniqueTypes.map(([type, count]) => {
            const enabled = typeFilters.get(type) ?? DEFAULT_INCLUDED_TYPES.has(type);
            return (
              <button
                key={type}
                className="button button--xs"
                data-active={enabled || undefined}
                disabled={isEmbedding}
                onClick={() => toggleTypeFilter(type)}
              >
                {type}<span className="badge badge--count">{count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Progress */}
      {progress && (
        <div className="progress-block">
          <div className="progress-block__row">
            <span>{progressLabel(progress)}</span>
            <span>{Math.round((progress.current / Math.max(progress.total, 1)) * 100)}%</span>
          </div>
          <progress className="progress" value={progress.current} max={progress.total} />
        </div>
      )}

      {/* Table */}
      <div className="table-scroll">
        {rows.length === 0 ? (
          <div className="empty">No documents found</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th className="table__tick" />
                <th>Path</th>
                <th>Name</th>
                <th>Type</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={`${row.leaf.doc.url}-${i}`} data-excluded={row.included ? undefined : true}>
                  <td>
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={row.included}
                      disabled={isEmbedding}
                      onChange={() => toggleOverride(row.leaf.doc.url, row.included)}
                    />
                  </td>
                  <td className="table__path">
                    {row.leaf.path.length > 0 ? row.leaf.path.join('/') + '/' : ''}
                  </td>
                  <td className="table__name">{row.leaf.doc.name}</td>
                  <td><span className="badge badge--type">{row.leaf.doc.type}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
