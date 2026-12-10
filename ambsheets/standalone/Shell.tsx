// The page around a sheet: what Patchwork is to the tool there, in as little as will do.
// A list of your sheets, the examples, and the ways of passing a sheet on.
//
// Every sheet has an address: the page's, then # and the sheet's id. The same place can
// also hold a sheet that someone sent (#sheet=..., see snapshot.ts) or the name of an
// example (#example=poker-hands); either becomes a sheet of your own, and the address
// becomes that sheet's.

import { parseAutomergeUrl, type AutomergeUrl } from '@automerge/automerge-repo';
import { For, Match, Show, Switch, createEffect, createSignal, onCleanup, onMount, untrack, type Accessor } from 'solid-js';
import { AmbsheetDatatype, type AmbsheetHandle } from '../src/datatype';
import { examples, type Example } from '../src/examples';
import type { Host } from '../src/host';
import { mount } from '../src/mount';
import type { Library, SheetHandle } from './library';
import { fromLink, snapshotOf, toLink, type Snapshot } from './snapshot';

const NOTES = 'https://www.inkandswitch.com/ambsheets/notebook/';
/** Where the sheet that was open last is remembered, to open it again on the next visit. */
const LAST = 'ambsheets:last';
/** Where it is remembered that the list of sheets is put away, on a screen that has room for it. */
const LIST_HIDDEN = 'ambsheets:list-hidden';
/**
 * Narrower than this, the list is a drawer over the sheet, shut until asked for (as in
 * shell.css): beside the sheet's own three columns, a fourth would leave the grid two wide.
 */
const NARROW = '(max-width: 1200px)';
/** A link longer than this is more than a link should be asked to carry: such a sheet goes as a file. */
const LONGEST_LINK = 12_000;

type Showing =
  | { kind: 'finding' }
  /** (`opensAt`: for an example just opened, the cell it opens on) */
  | { kind: 'sheet'; handle: SheetHandle; opensAt?: string }
  /** The address is of a sheet that this browser doesn't have... */
  | { kind: 'missing' }
  /** ...or of a sheet in a link, which could not be read. */
  | { kind: 'unreadable' };

const idOf = (url: AutomergeUrl) => parseAutomergeUrl(url).documentId;
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const asSnapshot = (example: Example): Snapshot => ({ title: example.name, cells: example.cells, filters: example.filters });

const recall = (key = LAST) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

export function Shell(props: { library: Library; host: Host }) {
  const { library } = props;
  const [sheets, setSheets] = createSignal(library.sheets());
  onCleanup(library.watch(() => setSheets(library.sheets())));

  const [showing, setShowing] = createSignal<Showing>({ kind: 'finding' });
  const current = () => {
    const s = showing();
    return s.kind === 'sheet' ? s.handle : null;
  };

  /** What the address says to show. */
  async function find(fragment: string): Promise<Showing> {
    if (fragment.startsWith('sheet=')) {
      const snapshot = await fromLink(fragment);
      return snapshot ? { kind: 'sheet', handle: await library.adopt(snapshot) } : { kind: 'unreadable' };
    }
    const example = fragment.startsWith('example=') && examples.find((e) => slug(e.name) === fragment.slice(8));
    if (example) return { kind: 'sheet', handle: await library.adopt(asSnapshot(example)), opensAt: example.opensAt };
    let id = fragment.startsWith('example=') ? '' : fragment;
    if (id === '') {
      // No sheet in particular: the one that was open last, or the newest. Someone who
      // has none (a first visit) gets the first example, rather than an empty grid.
      const [urls, last] = [library.sheets(), recall() as AutomergeUrl];
      const url = urls.includes(last) ? last : urls[0];
      if (!url) return { kind: 'sheet', handle: await library.adopt(asSnapshot(examples[0])), opensAt: examples[0].opensAt };
      id = idOf(url);
    }
    const handle = await library.find('automerge:' + id);
    return handle && Array.isArray(handle.doc()?.data)
      ? { kind: 'sheet', handle: library.keep(handle) }
      : { kind: 'missing' };
  }

  /** (which reading of the address is the latest: an earlier one that finishes later is dropped) */
  let reading = 0;
  async function readAddress() {
    const mine = ++reading;
    const next = await find(decodeURIComponent(location.hash.slice(1)));
    if (mine !== reading) return;
    setShowing(next);
    if (next.kind !== 'sheet') return;
    // The address becomes the sheet's own, without a step in the history: going back
    // shouldn't make the same sheet out of the same link again.
    history.replaceState(null, '', '#' + idOf(next.handle.url));
    try {
      localStorage.setItem(LAST, next.handle.url);
    } catch {
      // (then the next visit starts from the newest sheet)
    }
  }
  window.addEventListener('hashchange', readAddress);
  onCleanup(() => window.removeEventListener('hashchange', readAddress));
  void readAddress();

  // The list of sheets and examples can be put away, to leave the sheet the room. On a
  // wide screen that is remembered. On a narrow one the list is a drawer over the sheet
  // (`menu`), which shuts again when something in it is picked.
  const [menu, setMenu] = createSignal(false);
  const [hidden, setHidden] = createSignal(recall(LIST_HIDDEN) === 'yes');
  const narrowScreen = window.matchMedia(NARROW);
  const [narrow, setNarrow] = createSignal(narrowScreen.matches);
  const onResize = () => setNarrow(narrowScreen.matches);
  narrowScreen.addEventListener('change', onResize);
  onCleanup(() => narrowScreen.removeEventListener('change', onResize));
  const listShown = () => (narrow() ? menu() : !hidden());
  const toggleList = () => {
    if (narrow()) return setMenu(!menu());
    setHidden(!hidden());
    try {
      localStorage.setItem(LIST_HIDDEN, hidden() ? 'yes' : 'no');
    } catch {
      // (it is shown again the next time)
    }
  };
  // A drawer shuts on Escape, or on a click on the sheet beside it.
  const shut = (e: Event) => {
    if (!menu()) return;
    if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as Element).closest?.('.shelf, .menu-button')) {
      setMenu(false);
    }
  };
  document.addEventListener('pointerdown', shut, true);
  document.addEventListener('keydown', shut, true);
  onCleanup(() => {
    document.removeEventListener('pointerdown', shut, true);
    document.removeEventListener('keydown', shut, true);
  });
  // The list here has the examples, so the sheet need not offer them as well.
  const host: Host = { ...props.host, listsExamples: true };
  const go = (fragment: string) => {
    setMenu(false);
    if (location.hash.slice(1) === fragment) void readAddress();
    else location.hash = fragment;
  };
  const open = (handle: SheetHandle) => go(idOf(handle.url));

  // A sheet that is taken off the shelf (here, or in another tab) is no longer shown.
  createEffect(() => {
    const handle = current();
    if (handle && !sheets().includes(handle.url)) go('');
  });

  // --- what can be done with the sheet that is showing ---

  /** A word about what just happened ("Link copied"), for a moment. */
  const [notice, setNotice] = createSignal<string | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const say = (text: string, ms = 4_000) => {
    clearTimeout(noticeTimer);
    setNotice(text);
    noticeTimer = setTimeout(() => setNotice(null), ms);
  };
  onCleanup(() => clearTimeout(noticeTimer));

  async function copyLink(handle: SheetHandle) {
    const link = location.href.replace(/#.*$/, '') + '#' + (await toLink(snapshotOf(handle.doc()!)));
    if (link.length > LONGEST_LINK) {
      return say('This sheet is too big to fit in a link. Download it and send the file instead.', 8_000);
    }
    try {
      await navigator.clipboard.writeText(link);
      say('Link copied. Whoever opens it gets a copy of this sheet as it is now.', 6_000);
    } catch {
      window.prompt('A link to a copy of this sheet as it is now:', link);
    }
  }

  async function download(handle: SheetHandle) {
    const name = AmbsheetDatatype.getTitle(handle.doc()!).replace(/[^\p{L}\p{N} _.-]+/gu, ' ').trim() || 'ambsheet';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([await library.toFile(handle)], { type: 'application/json' }));
    a.download = name + '.ambsheet';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  async function openFile(file: File | undefined) {
    if (!file) return;
    try {
      open(await library.fromFile(await file.text()));
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), 8_000);
    }
  }

  function remove(handle: SheetHandle) {
    const title = AmbsheetDatatype.getTitle(handle.doc()!);
    if (!window.confirm(`Delete “${title}”? It is kept only in this browser, so it will be gone for good.`)) return;
    setShowing({ kind: 'finding' });
    library.remove(handle.url);
    go('');
  }

  let filePicker!: HTMLInputElement;

  return (
    <div class="shell" data-menu={menu() ? '' : undefined} data-list-hidden={hidden() ? '' : undefined}>
      {/* One bar across the top: the list's button, then the sheet that is showing, with what
          can be done with it. (What Ambsheets is goes at the top of the list, where it is seen
          on a first visit, and not in a bar of its own above every sheet ever after.) */}
      <header class="masthead">
        <button
          class="menu-button"
          aria-expanded={listShown()}
          title={listShown() ? 'Put the list of sheets and examples away' : 'Show the list of sheets and examples'}
          onClick={toggleList}
        >
          Sheets
        </button>
        <Show when={current()} keyed>
          {(handle) => {
            const title = useTitle(handle);
            createEffect(() => (document.title = `${title()} · Ambsheets`));
            onCleanup(() => (document.title = 'Ambsheets'));
            return (
              <>
                <input
                  class="title"
                  aria-label="The sheet's title"
                  spellcheck={false}
                  value={title()}
                  onChange={(e) => {
                    const title = e.currentTarget.value.trim();
                    handle.change((doc) => AmbsheetDatatype.setTitle(doc, title));
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                />
                <Show when={notice()}>
                  <span class="notice" role="status">
                    {notice()}
                  </span>
                </Show>
                <span class="sheet-actions">
                  <button
                    title="Copy a link that holds this sheet as it is now. Whoever opens it gets a copy of their own."
                    onClick={() => void copyLink(handle)}
                  >
                    Copy link
                  </button>
                  <button
                    title="Save this sheet as a file, with its history. Opened where the sheet already is, the two are merged."
                    onClick={() => void download(handle)}
                  >
                    Download
                  </button>
                  <button title="Make a copy of this sheet" onClick={() => open(library.duplicate(handle))}>
                    Duplicate
                  </button>
                  {/* (set apart, and quiet until pointed at: it is the one that can't be taken back) */}
                  <button class="delete" title="Delete this sheet from this browser" onClick={() => remove(handle)}>
                    Delete
                  </button>
                </span>
              </>
            );
          }}
        </Show>
      </header>

      <nav class="shelf">
        <div class="about">
          <h1>Ambsheets</h1>
          <p>A spreadsheet where a cell can hold several values at once, and every formula is worked out for all of them.</p>
        </div>
        <h2>Your sheets</h2>
        <ul>
          <For each={sheets()}>
            {(url) => (
              <li>
                <a href={'#' + idOf(url)} aria-current={current()?.url === url ? 'page' : undefined} onClick={() => setMenu(false)}>
                  <SheetTitle library={library} url={url} />
                </a>
              </li>
            )}
          </For>
        </ul>
        <div class="shelf-actions">
          <button onClick={() => open(library.create())}>New sheet</button>
          <button onClick={() => filePicker.click()}>Open a file…</button>
          <input
            ref={filePicker}
            type="file"
            accept=".ambsheet,application/json"
            hidden
            onChange={(e) => {
              void openFile(e.currentTarget.files?.[0]);
              e.currentTarget.value = '';
            }}
          />
        </div>

        <h2>Examples</h2>
        <ul class="examples">
          <For each={examples}>
            {(example) => (
              <li>
                <a href={'#example=' + slug(example.name)} onClick={() => setMenu(false)}>
                  <b>{example.name}</b>
                  <span>{example.blurb}</span>
                </a>
              </li>
            )}
          </For>
        </ul>

        <p class="kept">
          Your sheets are kept in this browser and are sent nowhere. To pass one on, copy its link or download it.
          <a href={NOTES}>Lab notes</a> on how Ambsheets came about.
        </p>
      </nav>

      <main>
        <Switch>
          <Match when={current()} keyed>
            {(handle) => {
              const s = untrack(showing);
              return <Sheet handle={handle} host={host} opensAt={s.kind === 'sheet' ? s.opensAt : undefined} />;
            }}
          </Match>
          <Match when={showing().kind === 'missing'}>
            <div class="nothing">
              <h2>This sheet isn't in this browser</h2>
              <p>
                Sheets are kept in the browser they were made in, so the address of one only works there. To pass a
                sheet on, whoever has it can use <b>Copy link</b> (the link carries a copy) or <b>Download</b> (the
                sheet itself, as a file).
              </p>
            </div>
          </Match>
          <Match when={showing().kind === 'unreadable'}>
            <div class="nothing">
              <h2>This link couldn't be read</h2>
              <p>It should hold a sheet, but part of it seems to be missing. It may have been cut short on its way here.</p>
            </div>
          </Match>
        </Switch>
      </main>
    </div>
  );
}

/** The sheet itself: the same thing that is a tool in Patchwork (../src/mount.tsx). */
function Sheet(props: { handle: SheetHandle; host: Host; opensAt?: string }) {
  let element!: HTMLDivElement;
  onMount(() => onCleanup(mount(props.handle as unknown as AmbsheetHandle, element, props.host, props.opensAt)));
  return <div class="sheet" ref={element} />;
}

/** A sheet's title, kept up to date. */
function useTitle(handle: SheetHandle): Accessor<string> {
  const read = () => {
    const doc = handle.doc();
    return doc ? AmbsheetDatatype.getTitle(doc) : '';
  };
  const [title, setTitle] = createSignal(read());
  const onChange = () => setTitle(read());
  handle.on('change', onChange);
  onCleanup(() => handle.off('change', onChange));
  return title;
}

function SheetTitle(props: { library: Library; url: AutomergeUrl }) {
  const [handle, setHandle] = createSignal<SheetHandle | null>(null);
  let here = true;
  onCleanup(() => (here = false));
  void props.library.find(props.url).then((found) => here && setHandle(found));
  return (
    <Show when={handle()} keyed fallback="…">
      {(handle) => <>{useTitle(handle)()}</>}
    </Show>
  );
}
