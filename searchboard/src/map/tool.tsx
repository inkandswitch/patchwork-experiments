/** @jsxImportSource react */
// The embedding maps: a folder's documents laid out by meaning, in 2D (with
// clusters, search and live re-embedding) or 3D (coloured by folder). React,
// as they were written; the rest of the package is Solid.
//
// The vectors are the searchboard's embedding index (source.ts): "Index and
// map" indexes the folder, and a folder already indexed opens straight onto
// its map.
import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import type { AutomergeUrl, Repo } from '@automerge/automerge-repo/slim';
import type { ToolImplementation } from '@inkandswitch/patchwork-plugins';
import type { FolderDoc, DocLink } from '@inkandswitch/patchwork-filesystem';
import type { IndexEngine } from '../search/engine.ts';
import { projectToUMAP, projectToUMAP3D, type Projector } from './projection.ts';
import { clusterAndLabel, type Cluster } from './clustering.ts';
import type { MapPoint } from './MapView.tsx';
import { loadMapView } from './deck.ts';
import type { ScenePoint } from './SceneView3D.tsx';
import {
  INDEXABLE_TYPES,
  embedderOf,
  openIndex,
  reindexed,
  textsOf,
  vectorsOf,
  type Embed,
  type LeafDoc,
} from './source.ts';

// Each view's heavy library comes with it alone: three.js with the 3D view,
// deck.gl with the 2D map (through deck.ts, which lets it load beside other
// copies of deck.gl on the page).
const SceneView = lazy(() => import('./SceneView3D.tsx').then((m) => ({ default: m.SceneView })));
const MapView = lazy(() => loadMapView().then((m) => ({ default: m.MapView })));

type Progress =
  | { phase: 'opening' }
  | { phase: 'indexing'; current: number; total: number }
  | { phase: 'projecting' }
  | { phase: 'clustering' };

type ViewState =
  | { kind: 'table' }
  | { kind: 'working'; progress: Progress }
  | {
      kind: 'scene';
      points: MapPoint[];
      clusters: Cluster[];
      vectors: Map<AutomergeUrl, number[]>;
      projector: Projector;
    }
  | { kind: 'scene3d'; points: ScenePoint[] };

type Mode = '2d' | '3d';

// ---------------------------------------------------------------------------
// Which documents are on the map (kept per browser)
// ---------------------------------------------------------------------------

const LS_TYPE_FILTERS = 'embeddings-map:type-filters';
const LS_OVERRIDES = 'embeddings-map:overrides';
const DEFAULT_INCLUDED_TYPES = new Set(['essay']);

function loadMap<K, V>(key: string): Map<K, V> {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return new Map(JSON.parse(raw));
  } catch { /* none kept */ }
  return new Map();
}

function saveMap<K, V>(key: string, map: Map<K, V>): void {
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(map.entries())));
  } catch { /* not kept */ }
}

// ---------------------------------------------------------------------------
// The folder's documents
// ---------------------------------------------------------------------------

async function collectLeafDocs(repo: Repo, folderUrl: AutomergeUrl, path: string[] = []): Promise<LeafDoc[]> {
  try {
    const folder = (await repo.find<FolderDoc>(folderUrl)).doc();
    if (!folder?.docs) return [];
    const results: LeafDoc[] = [];
    await Promise.all(
      folder.docs.map(async (docLink: DocLink) => {
        if (docLink.type === 'folder') {
          results.push(...(await collectLeafDocs(repo, docLink.url, [...path, docLink.name])));
        } else {
          results.push({ doc: docLink, path });
        }
      }),
    );
    return results;
  } catch (e) {
    console.warn(`[embeddings-map] couldn't read folder ${folderUrl}`, e);
    return [];
  }
}

/** The folder doc, kept current. */
function useFolder(repo: Repo, url: AutomergeUrl): FolderDoc | undefined {
  const [folder, setFolder] = useState<FolderDoc | undefined>();
  useEffect(() => {
    let off = () => {};
    let gone = false;
    repo.find<FolderDoc>(url).then((handle) => {
      if (gone) return;
      const update = () => setFolder(handle.doc());
      update();
      handle.on('change', update);
      off = () => handle.off('change', update);
    });
    return () => {
      gone = true;
      off();
    };
  }, [repo, url]);
  return folder;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

function mount(mode: Mode): ToolImplementation<FolderDoc> {
  return (handle, element) => {
    element.style.width = '100%';
    element.style.height = '100%';
    element.style.position = 'relative';
    element.style.overflow = 'hidden';
    const root = createRoot(element);
    root.render(<EmbeddingsMap repo={element.repo} docUrl={handle.url} hostElement={element} mode={mode} />);
    return () => root.unmount();
  };
}

export const renderEmbeddingsMap = mount('2d');
export const renderEmbeddings3D = mount('3d');

// ---------------------------------------------------------------------------
// Building the scene
// ---------------------------------------------------------------------------

function progressLabel(p: Progress): string {
  switch (p.phase) {
    case 'opening':
      return 'Reading the folder’s index…';
    case 'indexing':
      return `Indexing ${p.current}/${p.total} (the model runs in your Tasks pool when Tasks is installed)`;
    case 'projecting':
      return 'PCA + UMAP projection…';
    case 'clustering':
      return 'Clustering & labelling (c-TF-IDF)…';
  }
}

function buildClusterLookup(clusters: Cluster[], leaves: LeafDoc[]) {
  const lookup = new Map<AutomergeUrl, { clusterId: number; color: [number, number, number] }>();
  for (const cluster of clusters) {
    for (const idx of cluster.memberIndices) {
      const leaf = leaves[idx];
      if (leaf) lookup.set(leaf.doc.url, { clusterId: cluster.id, color: cluster.color });
    }
  }
  return lookup;
}

/** The view for `mode` from the folder's vectors, or null with fewer than two. */
async function buildView(
  mode: Mode,
  repo: Repo,
  leaves: LeafDoc[],
  vectors: Map<AutomergeUrl, number[]>,
  embed: Embed,
  onProgress: (p: Progress) => void,
): Promise<ViewState | null> {
  const embedded = leaves.filter((l) => vectors.has(l.doc.url));
  if (embedded.length < 2) return null;
  onProgress({ phase: 'projecting' });
  if (mode === '3d') {
    const positions = await projectToUMAP3D(vectors);
    const points: ScenePoint[] = embedded.map((leaf) => ({
      leaf,
      position: positions.get(leaf.doc.url) ?? [0, 0, 0],
    }));
    return { kind: 'scene3d', points };
  }
  const { positions, projector } = await projectToUMAP(vectors);
  onProgress({ phase: 'clustering' });
  const texts = await textsOf(repo, embedded);
  const clusters = await clusterAndLabel(embedded, positions, vectors, texts, (t) => embed(t, 'clustering'));
  const lookup = buildClusterLookup(clusters, embedded);
  const points: MapPoint[] = embedded.map((leaf) => {
    const info = lookup.get(leaf.doc.url);
    return {
      leaf,
      position: positions.get(leaf.doc.url) ?? [0, 0],
      clusterId: info?.clusterId ?? -1,
      color: info?.color ?? [120, 120, 120],
    };
  });
  return { kind: 'scene', points, clusters, vectors, projector };
}

// ---------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------

const EmbeddingsMap = ({ repo, docUrl, hostElement, mode }: {
  repo: Repo;
  docUrl: AutomergeUrl;
  hostElement: HTMLElement;
  mode: Mode;
}) => {
  const folder = useFolder(repo, docUrl);
  const [leafDocs, setLeafDocs] = useState<LeafDoc[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [overrides, setOverrides] = useState(() => loadMap<AutomergeUrl, boolean>(LS_OVERRIDES));
  const [typeFilters, setTypeFilters] = useState(() => loadMap<string, boolean>(LS_TYPE_FILTERS));
  const [view, setView] = useState<ViewState>({ kind: 'table' });

  // One engine for the life of the view, over this folder's embedding index.
  const engineRef = useRef<Promise<IndexEngine> | null>(null);
  const engine = useCallback(() => (engineRef.current ??= openIndex(docUrl, repo)), [docUrl, repo]);
  useEffect(() => () => {
    void engineRef.current?.then((e) => e.destroy());
    engineRef.current = null;
  }, [engine]);

  const refresh = useCallback(async () => {
    setLoadingDocs(true);
    setError(null);
    setLeafDocs(await collectLeafDocs(repo, docUrl));
    setLoadingDocs(false);
  }, [repo, docUrl]);

  useEffect(() => { if (folder) void refresh(); }, [folder, refresh]);

  const uniqueTypes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const leaf of leafDocs) counts.set(leaf.doc.type, (counts.get(leaf.doc.type) ?? 0) + 1);
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [leafDocs]);

  const typeEnabled = useCallback(
    (type: string) => INDEXABLE_TYPES.has(type) && (typeFilters.get(type) ?? DEFAULT_INCLUDED_TYPES.has(type)),
    [typeFilters],
  );

  const rows = useMemo(
    () =>
      leafDocs.map((leaf) => {
        const indexable = INDEXABLE_TYPES.has(leaf.doc.type);
        const override = overrides.get(leaf.doc.url);
        const included = indexable && (override ?? typeEnabled(leaf.doc.type));
        return { leaf, included, indexable };
      }),
    [leafDocs, overrides, typeEnabled],
  );

  const includedLeaves = useMemo(() => rows.filter((r) => r.included).map((r) => r.leaf), [rows]);
  const includedCount = includedLeaves.length;

  const show = useCallback(async (vectors: Map<AutomergeUrl, number[]>, e: IndexEngine) => {
    const shown = await buildView(mode, repo, includedLeaves, vectors, embedderOf(e), (progress) =>
      setView({ kind: 'working', progress }),
    );
    return shown;
  }, [mode, repo, includedLeaves]);

  // A folder already indexed opens onto its map.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || loadingDocs || includedLeaves.length === 0) return;
    opened.current = true;
    (async () => {
      try {
        const e = await engine();
        const vectors = await vectorsOf(e, includedLeaves);
        if (vectors.size < 2) return;
        const shown = await show(vectors, e);
        setView(shown ?? { kind: 'table' });
      } catch (err) {
        console.warn('[embeddings-map] reading the index failed', err);
        setView({ kind: 'table' });
      }
    })();
  }, [loadingDocs, includedLeaves, engine, show]);

  const indexAndMap = useCallback(async () => {
    setError(null);
    setView({ kind: 'working', progress: { phase: 'opening' } });
    try {
      const e = await engine();
      await e.indexFolder(docUrl, {
        recursive: true,
        onProgress: (current, total) => setView({ kind: 'working', progress: { phase: 'indexing', current, total } }),
      });
      const vectors = await vectorsOf(e, includedLeaves);
      const shown = await show(vectors, e);
      if (!shown) {
        setError(`The index has vectors for ${vectors.size} of these document(s); a map needs at least 2.`);
        setView({ kind: 'table' });
        return;
      }
      setView(shown);
    } catch (err) {
      setError(`Indexing failed: ${err instanceof Error ? err.message : String(err)}`);
      setView({ kind: 'table' });
    }
  }, [engine, docUrl, includedLeaves, show]);

  const toggleOverride = useCallback((url: AutomergeUrl, currentIncluded: boolean) => {
    setOverrides((prev) => {
      const next = new Map(prev);
      next.set(url, !currentIncluded);
      saveMap(LS_OVERRIDES, next);
      return next;
    });
  }, []);

  const toggleTypeFilter = useCallback((type: string) => {
    setTypeFilters((prev) => {
      const next = new Map(prev);
      next.set(type, !(next.get(type) ?? DEFAULT_INCLUDED_TYPES.has(type)));
      saveMap(LS_TYPE_FILTERS, next);
      return next;
    });
    // a type toggle wins over this type's per-document choices
    setOverrides((prev) => {
      const next = new Map(prev);
      let changed = false;
      for (const leaf of leafDocs) {
        if (leaf.doc.type === type && next.delete(leaf.doc.url)) changed = true;
      }
      if (changed) saveMap(LS_OVERRIDES, next);
      return changed ? next : prev;
    });
  }, [leafDocs]);

  const goBackToTable = useCallback(() => setView({ kind: 'table' }), []);

  const reembed = useCallback(async (url: AutomergeUrl) => reindexed(await engine(), url), [engine]);
  const embed = useCallback<Embed>(async (texts, purpose) => embedderOf(await engine())(texts, purpose), [engine]);

  if (!folder || loadingDocs) {
    return (
      <div className="emap emap--loading">
        <span className="spinner" />
        <span className="muted">Loading folder contents…</span>
      </div>
    );
  }

  if (view.kind === 'scene3d') {
    return (
      <Suspense fallback={<div className="emap emap--loading"><span className="spinner" /></div>}>
        <SceneView points={view.points} onBack={goBackToTable} />
      </Suspense>
    );
  }

  if (view.kind === 'scene') {
    return (
      <Suspense fallback={<div className="emap emap--loading"><span className="spinner" /></div>}>
      <MapView
        points={view.points}
        clusters={view.clusters}
        vectors={view.vectors}
        projector={view.projector}
        repo={repo}
        embed={embed}
        reembed={reembed}
        onBack={goBackToTable}
        hostElement={hostElement}
      />
      </Suspense>
    );
  }

  const working = view.kind === 'working' ? view.progress : null;

  return (
    <div className="emap">
      {error && (
        <div className="alert" data-tone="error">
          <span>{error}</span>
          <button className="button button--ghost button--xs" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      <div className="header">
        <h2>{mode === '3d' ? 'Embeddings 3D' : 'Embeddings Map'}</h2>
        <div className="header__actions">
          <span className="badge">{includedCount}/{rows.length} included</span>
          <button
            className="button button--primary"
            disabled={!!working || includedCount === 0}
            onClick={indexAndMap}
          >
            {working ? 'Working…' : 'Index and map'}
          </button>
        </div>
      </div>

      {uniqueTypes.length > 1 && (
        <div className="type-filters">
          <span className="type-filters__label">Types:</span>
          {uniqueTypes.map(([type, count]) => (
            <button
              key={type}
              className="button button--xs"
              data-active={typeEnabled(type) || undefined}
              disabled={!!working || !INDEXABLE_TYPES.has(type)}
              title={INDEXABLE_TYPES.has(type) ? undefined : 'The index doesn’t read text from this type'}
              onClick={() => toggleTypeFilter(type)}
            >
              {type}<span className="badge badge--count">{count}</span>
            </button>
          ))}
        </div>
      )}

      {working && (
        <div className="progress-block">
          <div className="progress-block__row">
            <span>{progressLabel(working)}</span>
            {working.phase === 'indexing' && (
              <span>{Math.round((working.current / Math.max(working.total, 1)) * 100)}%</span>
            )}
          </div>
          {working.phase === 'indexing'
            ? <progress className="progress" value={working.current} max={working.total} />
            : <progress className="progress" />}
        </div>
      )}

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
                      disabled={!!working || !row.indexable}
                      onChange={() => toggleOverride(row.leaf.doc.url, row.included)}
                    />
                  </td>
                  <td className="table__path">{row.leaf.path.length > 0 ? row.leaf.path.join('/') + '/' : ''}</td>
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
