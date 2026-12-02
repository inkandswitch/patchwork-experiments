/// <reference path="../patchwork-view.d.ts" />
import { makeDocumentProjection } from "solid-automerge";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { render } from "solid-js/web";
import type {
  AutomergeUrl,
  DocHandle,
  Repo,
} from "@automerge/automerge-repo/slim";
import type {
  OpenDocumentEventDetail,
  PatchworkViewElement,
} from "@inkandswitch/patchwork-elements";
import type { FolderDoc } from "@inkandswitch/patchwork-filesystem";

import type { PatchworkToolProps, SideboardAccountDoc } from "../types.ts";
import { setFolderIndexActions } from "./state.ts";
import { createOpenEvent } from "./events.ts";
import { SearchIcon, SquareLibraryIcon } from "./icons.tsx";
import { DocumentListPanel } from "./document-list-panel.tsx";
import { LoadingRows } from "./document-list/loading-row.tsx";
import { AccountBar } from "./account-bar.tsx";
import { IndexEngine } from "../search/engine.ts";
import {
  releaseSharedEngine,
  setSharedEngine,
} from "../search/engine-instance.ts";
import {
  parseQuery,
  getQuerySpans,
  type QuerySpan,
} from "../search/query-parser.ts";
import type {
  SearchResult,
  EngineStats,
  InitProgress,
} from "../search/types.ts";

type SearchboardDoc = SideboardAccountDoc | FolderDoc;

const EMBEDDING_INDEXER = "nomic-embed-1.5";

// Per-device preferences: whether the background reindex loop runs (on unless
// turned off) and whether to run the embedding model (off unless turned on —
// it downloads hundreds of MB on first use).
function pref(key: string): string | null {
  try {
    return localStorage.getItem(`searchboard:${key}`);
  } catch {
    return null;
  }
}

function setPref(key: string, value: string) {
  try {
    localStorage.setItem(`searchboard:${key}`, value);
  } catch {}
}

// ── Contenteditable search input helpers ──

function getCursorOffset(el: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return -1;
  const range = sel.getRangeAt(0);
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(range.startContainer, range.startOffset);
  return pre.toString().length;
}

function setCursorOffset(el: HTMLElement, offset: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  let cur = 0;
  function walk(node: Node): boolean {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.textContent?.length ?? 0;
      if (cur + len >= offset) {
        range.setStart(node, offset - cur);
        range.collapse(true);
        return true;
      }
      cur += len;
    } else {
      for (const child of node.childNodes) {
        if (walk(child)) return true;
      }
    }
    return false;
  }
  if (walk(el)) {
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

function escapeHTML(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildHighlightHTML(text: string, spans: QuerySpan[]): string {
  if (!text) return "";
  if (spans.length === 0) return escapeHTML(text);
  let html = "";
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) {
      html += escapeHTML(text.slice(cursor, span.start));
    }
    html += `<span class="dsl-${span.type}">${escapeHTML(text.slice(span.start, span.end))}</span>`;
    cursor = span.end;
  }
  if (cursor < text.length) {
    html += escapeHTML(text.slice(cursor));
  }
  return html;
}

/**
 * The searchboard: the sideboard's document list with an index-backed search
 * box in place of the title filter. Works on an account (searching its root
 * folder, with the account bar below) or directly on a folder.
 */
export function Searchboard(props: PatchworkToolProps<SearchboardDoc>) {
  const doc = makeDocumentProjection(props.handle);
  const isAccount = () => "rootFolderUrl" in doc;
  const rootUrl = (): AutomergeUrl | undefined =>
    isAccount() ? (doc as SideboardAccountDoc).rootFolderUrl : props.handle.url;

  const [searchQuery, setSearchQuery] = createSignal("");
  const [filter, setFilter] = createSignal("");
  const [searchResults, setSearchResults] = createSignal<SearchResult[]>([]);
  const [indexingProgress, setIndexingProgress] = createSignal<{
    current: number;
    total: number;
  } | null>(null);
  const [indexingStatus, setIndexingStatus] = createSignal<string>("");
  const [engineReady, setEngineReady] = createSignal(false);
  const [versionWarning, setVersionWarning] = createSignal<string | null>(null);
  const [reindexLoopRunning, setReindexLoopRunning] = createSignal(false);
  const [embeddings, setEmbeddings] = createSignal(pref("embeddings") === "on");
  const [initProgress, setInitProgress] = createSignal<InitProgress | null>(
    null
  );
  const [showIndexPanel, setShowIndexPanel] = createSignal(false);
  const [debugStats, setDebugStats] = createSignal<EngineStats | null>(null);
  const [reindexTarget, setReindexTarget] = createSignal<string>("");

  const isSearchMode = () => searchQuery().trim().length > 0;

  function open(detail: OpenDocumentEventDetail) {
    props.element.dispatchEvent(createOpenEvent(detail));
  }

  // ── Search input ──

  let searchEl: HTMLDivElement | undefined;
  let filterDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(filterDebounceTimer));

  function handleSearchInput() {
    const el = searchEl;
    if (!el) return;
    const text = el.textContent ?? "";
    const offset = getCursorOffset(el);

    setSearchQuery(text);

    clearTimeout(filterDebounceTimer);
    filterDebounceTimer = setTimeout(() => setFilter(text.toLowerCase()), 80);

    const spans = getQuerySpans(text);
    el.innerHTML = buildHighlightHTML(text, spans);
    if (offset >= 0) setCursorOffset(el, offset);
  }

  function clearSearch() {
    clearTimeout(filterDebounceTimer);
    if (searchEl) searchEl.textContent = "";
    setSearchQuery("");
    setFilter("");
  }

  function handleSearchPaste(e: ClipboardEvent) {
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain") ?? "";
    document.execCommand("insertText", false, text);
  }

  function handleSearchKeyDown(e: KeyboardEvent) {
    if (e.key === "Enter") e.preventDefault();
    if (e.key === "Escape") clearSearch();
  }

  // ── Engine lifecycle ──

  let engine: IndexEngine | undefined;

  createEffect(() => {
    const url = rootUrl();
    if (!url) return;

    const currentEngine = new IndexEngine({
      optionalIndexers: embeddings() ? [EMBEDDING_INDEXER] : [],
    });
    engine = currentEngine;
    currentEngine
      .init(url, props.repo, (progress) => {
        if (engine !== currentEngine) return;
        setInitProgress(progress);
      })
      .then(() => {
        if (engine !== currentEngine) return;
        setSharedEngine(currentEngine);
        setEngineReady(true);
        setInitProgress(null);
        setVersionWarning(currentEngine.versionWarning ?? null);
        setDebugStats(currentEngine.stats() ?? null);
        if (pref("reindex-loop") !== "off") currentEngine.reindexLoop.start();
        setReindexLoopRunning(currentEngine.reindexLoop.isRunning());
      });

    onCleanup(() => {
      releaseSharedEngine(currentEngine);
      currentEngine.destroy();
      if (engine === currentEngine) engine = undefined;
      setEngineReady(false);
    });
  });

  // Drop results from a search that a newer keystroke has superseded.
  let searchGeneration = 0;
  createEffect(() => {
    const q = searchQuery();
    const ready = engineReady();
    const generation = ++searchGeneration;
    if (!q.trim()) {
      setSearchResults([]);
      return;
    }
    if (!ready || !engine) return;
    engine.search(parseQuery(q)).then((results) => {
      if (generation === searchGeneration) setSearchResults(results);
    });
  });

  // Reindex a doc a little while after it's opened, so edits made in it are
  // picked up without a full reindex.
  let indexDocDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    if (!engineReady()) return;

    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail?.url || !engine) return;

      clearTimeout(indexDocDebounceTimer);
      indexDocDebounceTimer = setTimeout(() => {
        engine?.indexDoc(detail.url);
      }, 5000);
    };

    props.element.addEventListener("patchwork:open-document", handler);
    onCleanup(() => {
      clearTimeout(indexDocDebounceTimer);
      props.element.removeEventListener("patchwork:open-document", handler);
    });
  });

  const isIndexing = () => indexingProgress() !== null;

  function flashStatus(status: string, ms: number) {
    setIndexingStatus(status);
    setTimeout(() => setIndexingStatus(""), ms);
  }

  async function handleIndexFolder(
    folderUrl?: AutomergeUrl,
    options?: { recursive?: boolean }
  ) {
    const url = folderUrl ?? rootUrl();
    if (!engine || isIndexing() || !url) return;
    setIndexingProgress({ current: 0, total: 0 });
    setIndexingStatus("");
    try {
      await engine.indexFolder(url, {
        recursive: options?.recursive ?? true,
        onProgress: (current, total) => {
          setIndexingProgress({ current, total });
        },
      });
      setIndexingProgress(null);
      setDebugStats(engine?.stats() ?? null);
      flashStatus("Done!", 2000);
    } catch (e) {
      setIndexingProgress(null);
      flashStatus(`Error: ${e}`, 5000);
    }
  }

  async function handleReindexAll() {
    if (!engine || isIndexing()) return;
    const target = reindexTarget() || undefined;
    setIndexingProgress({ current: 0, total: 0 });
    setIndexingStatus(target ? `Reindexing ${target}…` : "Reindexing all…");
    try {
      await engine.reindexAll({
        indexerId: target,
        onProgress: (current, total) => {
          setIndexingProgress({ current, total });
        },
      });
      setIndexingProgress(null);
      setDebugStats(engine?.stats() ?? null);
      flashStatus("Done!", 2000);
    } catch (e) {
      setIndexingProgress(null);
      flashStatus(`Error: ${e}`, 5000);
    }
  }

  // Offer "Index" on folders in the item menu while the engine is up.
  createEffect(() => {
    if (!engineReady()) return;
    setFolderIndexActions({
      busy: isIndexing,
      index: (url, { recursive }) => handleIndexFolder(url, { recursive }),
    });
    onCleanup(() => setFolderIndexActions(null));
  });

  const searchInput = (
    <div class="document-list__filter-container searchboard__search">
      <SearchIcon />
      <div
        ref={searchEl}
        class="document-list__filter searchboard__filter"
        contentEditable={!initProgress()}
        role="textbox"
        aria-label="Search"
        data-placeholder={
          initProgress()
            ? initProgress()!.phase === "folders"
              ? "Loading folders…"
              : `Loading indexes ${initProgress()!.loaded}/${initProgress()!.total}`
            : 'Search (type:markdown, "exact")'
        }
        onInput={handleSearchInput}
        onPaste={handleSearchPaste}
        onKeyDown={handleSearchKeyDown}
      />
      <button
        type="button"
        class="searchboard__index-toggle"
        classList={{ "searchboard__index-toggle--active": showIndexPanel() }}
        onClick={() => setShowIndexPanel(!showIndexPanel())}
        title="Index management"
        aria-label="Index management"
        aria-pressed={showIndexPanel()}
      >
        <SquareLibraryIcon />
      </button>
    </div>
  );

  const banner = (
    <>
      <Show when={isSearchMode() && engineReady() && !searchResults().length}>
        <div class="searchboard__no-results">
          No indexed results; showing title matches
        </div>
      </Show>

      <Show when={versionWarning()}>
        <div class="searchboard__version-warning">{versionWarning()}</div>
      </Show>

      <Show when={showIndexPanel()}>
        <div class="searchboard__panel">
          <div class="searchboard__panel-stats">
            <Show when={debugStats()} fallback={<span>Engine not ready</span>}>
              {(stats) => (
                <span>
                  {stats().indexedFolders}/{stats().folders} folders &middot;{" "}
                  {stats().indexers} indexers &middot; {stats().trackedDocs}{" "}
                  docs
                </span>
              )}
            </Show>
          </div>
          <Show when={indexingStatus()}>
            <div class="searchboard__panel-status">{indexingStatus()}</div>
          </Show>
          <div class="searchboard__panel-actions">
            <div class="searchboard__panel-row">
              <select
                class="searchboard__panel-select"
                value={reindexTarget()}
                onChange={(e) => setReindexTarget(e.target.value)}
                disabled={isIndexing()}
              >
                <option value="">All indexers</option>
                <For each={debugStats()?.perIndexer ?? []}>
                  {(ix) => <option value={ix.id}>{ix.id}</option>}
                </For>
              </select>
              <button
                type="button"
                class="searchboard__panel-button"
                onClick={() => handleReindexAll()}
                disabled={isIndexing() || !engineReady() || !!versionWarning()}
              >
                <Show
                  when={isIndexing()}
                  fallback={
                    reindexTarget()
                      ? `Reindex ${reindexTarget()}`
                      : "Reindex all"
                  }
                >
                  {indexingProgress()!.current}/{indexingProgress()!.total}…
                </Show>
              </button>
            </div>
            <button
              type="button"
              class="searchboard__panel-button"
              onClick={() => handleIndexFolder(undefined, { recursive: true })}
              disabled={isIndexing() || !engineReady() || !!versionWarning()}
            >
              Index everything
            </button>
            <button
              type="button"
              class="searchboard__panel-button"
              onClick={async () => {
                const n = (await engine?.compactAll()) ?? 0;
                flashStatus(`Compacted ${n} index doc(s)`, 4000);
                setDebugStats(engine?.stats() ?? null);
              }}
              disabled={isIndexing() || !engineReady()}
            >
              Compact all
            </button>
            <button
              type="button"
              class="searchboard__panel-button searchboard__panel-button--danger"
              onClick={async () => {
                if (!confirm("Clear every search index under this folder?"))
                  return;
                await engine?.clearAll();
                setDebugStats(engine?.stats() ?? null);
              }}
              disabled={isIndexing() || !engineReady()}
            >
              Clear all indexes
            </button>
            <button
              type="button"
              class="searchboard__panel-button"
              classList={{
                "searchboard__panel-button--active": reindexLoopRunning(),
              }}
              onClick={() => {
                if (reindexLoopRunning()) {
                  engine?.reindexLoop.stop();
                } else {
                  engine?.reindexLoop.start();
                }
                const running = engine?.reindexLoop.isRunning() ?? false;
                setReindexLoopRunning(running);
                setPref("reindex-loop", running ? "on" : "off");
              }}
              disabled={!engineReady()}
              title="Slowly re-checks every indexed doc in the background"
            >
              {reindexLoopRunning()
                ? "Stop background reindexing"
                : "Start background reindexing"}
            </button>
            <label class="searchboard__panel-toggle">
              <input
                type="checkbox"
                checked={embeddings()}
                disabled={isIndexing()}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setPref("embeddings", on ? "on" : "off");
                  setEmbeddings(on);
                }}
              />
              Embeddings (downloads a large model on first use)
            </label>
          </div>
        </div>
      </Show>
    </>
  );

  const results = (
    <div class="searchboard__results">
      <div class="searchboard__results-header">
        {searchResults().length} result
        {searchResults().length !== 1 ? "s" : ""}
      </div>
      <For each={searchResults()}>
        {(result) => {
          const title = () =>
            String(engine?.stored("title", result.docUrl) ?? "") ||
            result.docUrl.slice(0, 16) + "...";
          const type = () => {
            const t = engine?.stored("type", result.docUrl);
            return t ? String(t) : undefined;
          };
          return (
            <button
              type="button"
              class="searchboard__result-item"
              onClick={() => open({ url: result.docUrl, type: type() })}
            >
              <span class="searchboard__result-name">{title()}</span>
              <span class="searchboard__result-meta">
                <Show when={type()}>
                  <span class="searchboard__result-type">{type()}</span>
                </Show>
                <span class="searchboard__result-score">
                  {result.score.toFixed(2)}
                </span>
              </span>
            </button>
          );
        }}
      </For>
    </div>
  );

  return (
    <div class="sideboard searchboard">
      <Show
        when={rootUrl()}
        keyed
        fallback={
          <aside class="document-list">
            <nav class="document-list__doclist document-list-widget">
              <LoadingRows depth={0} />
            </nav>
          </aside>
        }
      >
        {(folderUrl) => (
          <DocumentListPanel
            folderUrl={folderUrl}
            repo={props.repo}
            element={props.element}
            search={{
              input: searchInput,
              filter,
              clearFilter: clearSearch,
              banner,
              results,
              get showResults() {
                return isSearchMode() && searchResults().length > 0;
              },
            }}
          />
        )}
      </Show>
      <Show when={isAccount()}>
        <AccountBar
          handle={props.handle as DocHandle<SideboardAccountDoc>}
          repo={props.repo}
          element={props.element}
        />
      </Show>
    </div>
  );
}

// Kept here (rather than index.tsx) so the entry point never statically
// imports solid-js/web — the searchboard shouldn't load Solid until it's
// actually mounted.
export function renderSearchboard(
  handle: DocHandle<SearchboardDoc>,
  element: PatchworkViewElement & { repo: Repo }
) {
  return render(
    () => <Searchboard handle={handle} repo={element.repo} element={element} />,
    element
  );
}
