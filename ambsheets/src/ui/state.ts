// The state behind the UI: the document, its evaluation, the filters and the selection.

import { createContext, createEffect, createMemo, createSignal, onCleanup, untrack, useContext } from 'solid-js';
import type { AmbsheetDoc, AmbsheetHandle } from '../datatype';
import type { Host } from '../host';
import { moveRefs, shiftAddr, type StructuralEdit } from '../lang/rewrite';
import { MAX_COLS, addrOf, posOf, valueKey, type Pos, type RawValue } from '../lang/values';
import { cellText, compileSheet, type AmbInfo, type CellInfo, type CompiledSheet } from '../model/compile';
import {
  countMatching,
  isFiltering,
  distinctRows,
  passMask,
  summarize,
  type Filter,
  type Summary,
  type View,
} from '../model/analysis';
import { keepCount, keptCount, sheetName, worthKeeping } from '../model/answers';
import { BLOCK, blocksOf, canCountExactly, type ExactCount } from '../model/exact';
import type { Focus } from '../model/focus';
import type { Found } from '../model/remote';
import { decodeFilters, encodeFilters, filtersSignature } from '../model/savedFilters';
import { createAssist } from './assistState';
import { createBackend } from './backend';
import { cellsOf, countPiece, focusPiece, focusSize, samplePiece, sampleSize } from '../model/pieces';
import { NOTHING_HANDED, SharedWork, together, type Handed } from '../model/share';
import { History, type Change } from '../model/history';
import { checkEdit } from '../model/structure';
import {
  DEFAULT_SETTINGS,
  Evaluation,
  SAMPLE_SIZES,
  type EvalMode,
  type EvalSettings,
  type Run,
} from '../model/run';

export interface Selection {
  /** The active cell... */
  row: number;
  col: number;
  /** ...and the opposite corner of the selected range (the same cell if there is no range). */
  row2: number;
  col2: number;
  /** Set when a whole row or column was selected, which shouldn't scroll the grid. */
  quiet?: boolean;
}

/** A block of cells. */
export interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** The menu for inserting and deleting rows and columns, and where it is (in the tool). */
export interface ContextMenu {
  x: number;
  y: number;
  rows: boolean;
  cols: boolean;
}

export interface Edit {
  addr: string;
  text: string;
  /** Where the text is being typed: in the cell, or in the formula bar. */
  where: 'cell' | 'bar';
}

/** How long after the filters change they are written to the document. */
const SAVE_FILTERS_AFTER_MS = 400;

/** Look for matching scenarios when a sample has fewer than this many of them... */
const FOCUS_BELOW = 1_000;
/** ...and collect up to this many. */
const FOCUS_TARGET = 20_000;

export type SheetState = ReturnType<typeof createSheetState>;

/**
 * True for two runs that are the same work: the same in every respect but the `compiled`
 * they are shown with, which is of the same model (see `shownWith` below).
 */
function sameButShown(a: Run, b: Run): boolean {
  if (a === b) return true;
  if (a.compiled.model !== b.compiled.model) return false;
  const keys = Object.keys(a) as (keyof Run)[];
  return keys.length === Object.keys(b).length && keys.every((key) => key === 'compiled' || a[key] === b[key]);
}

/** `opensAt`: the cell to select at first (an example's answer: see examples.ts). A1 otherwise. */
export function createSheetState(handle: AmbsheetHandle, host: Host, opensAt?: string) {
  // --- the document ---

  const [doc, setDoc] = createSignal<AmbsheetDoc | undefined>(handle.doc(), { equals: false });
  const onChange = () => setDoc(() => handle.doc());
  handle.on('change', onChange);
  onCleanup(() => handle.off('change', onChange));

  // Automerge keeps unchanged parts of a document identical from one version to the next,
  // so this memo (and the compilation that hangs off it) only reruns when cells change.
  const data = createMemo(() => doc()?.data);
  const numRows = createMemo(() => data()?.length ?? 0);
  const numCols = createMemo(() => {
    let cols = 0;
    for (const row of data() ?? []) cols = Math.max(cols, row?.length ?? 0);
    return Math.min(cols, MAX_COLS);
  });
  const text = (pos: Pos) => cellText(data(), pos.row, pos.col);

  // Every change to the cells goes through the history, which is what makes undo work.
  const history = new History({
    data: () => handle.doc()?.data ?? [],
    change: (fn) =>
      handle.change((d) => {
        if (!Array.isArray(d.data)) d.data = [];
        fn(d.data);
      }),
  });
  /** (bumped whenever the history changes, since the history itself isn't reactive) */
  const [historyVersion, setHistoryVersion] = createSignal(0);
  const canUndo = () => (historyVersion(), history.canUndo);
  const canRedo = () => (historyVersion(), history.canRedo);

  /** Writes cell texts, in one change (and one step of undo). */
  function setCells(updates: { row: number; col: number; text: string }[]) {
    history.setCells(updates);
    setHistoryVersion((v) => v + 1);
  }

  // --- evaluation ---

  const [seed, setSeed] = createSignal(DEFAULT_SETTINGS.seed);
  const mode = createMemo<EvalMode>(() => {
    const m = doc()?.evaluation?.mode;
    return m === 'exhaustive' || m === 'montecarlo' ? m : 'auto';
  });
  const samples = createMemo(() => {
    const n = doc()?.evaluation?.samples;
    return typeof n === 'number' && n >= 1 ? Math.floor(n) : DEFAULT_SETTINGS.samples;
  });
  const settings = (): EvalSettings => ({ mode: mode(), samples: samples(), seed: seed() });

  const compiled = createMemo(() => compileSheet(data()));
  /**
   * The sheet as far as its scenarios go: a new one only when the scenarios are different
   * (see CompiledSheet.model). Typing a label, a note, or a number that nothing varying
   * reads changes `compiled` and not this, and the evaluation, the search and the count
   * that are going on go on: what they work out still holds. (The run on screen is given
   * the newest `compiled`, for what the sheet shows.)
   */
  const model = createMemo(() => compiled(), undefined, { equals: (a, b) => a.model === b.model });
  /**
   * The text of the sheet's cells as it is now: what a piece of work about it says (see
   * pieces.ts). A piece is named by the sheet's model, not by this, so pieces asked for
   * after a label was typed are the same pieces as before it, for everyone.
   */
  const sheetText = createMemo(() => cellsOf(data()));
  /** What answers about this sheet are filed under in the document, and the answers that are there. */
  const sheetId = createMemo(() => sheetName(model().model));
  const answers = createMemo(() => doc()?.answers);

  const [run, setRun] = createSignal<Run>(
    new Evaluation(untrack(compiled), untrack(settings)).run,
  );
  /**
   * A run as it is to be shown with `sheet`, a sheet with the same scenarios: the same run,
   * with `sheet` to show. (A sheet with nothing that varies has no run to go on: its one
   * scenario is there at once, and what is said of it, empty or not, is said anew.)
   */
  const shownWith = (r: Run, sheet: CompiledSheet): Run =>
    sheet.engine ? { ...r, compiled: sheet } : new Evaluation(sheet, untrack(settings)).run;
  /** A run as it is to be shown: with the sheet as it is now, where the scenarios are the same. */
  const current = (r: Run): Run => {
    const sheet = untrack(compiled);
    return r.compiled !== sheet && r.compiled.model === sheet.model ? shownWith(r, sheet) : r;
  };
  /**
   * The run as the search and the count go by it: a new one only when there is more of
   * it, or another, and not when it is only shown with a newer `compiled` (see `current`).
   */
  const worked = createMemo(() => run(), undefined, { equals: sameButShown });
  const [focus, setFocus] = createSignal<Focus | null>(null);
  const [exact, setExact] = createSignal<ExactCount | null>(null);
  // The work is done by a backend: in a worker when there is one (see backend.ts).
  //
  // Sampling, searching for scenarios that match the filters, and counting them exactly
  // can also be shared with whoever the host has to help: the other cores of this
  // machine, and in Patchwork the other people who have the sheet open (see host.ts,
  // pool.ts and sharing.ts). Each is watched as it goes on here, and pieces of it are
  // asked for when there is a lot left to do; what comes back is added to it. Where
  // there is nobody to share with, nothing is ever asked for.
  const sharing = host.sharing(handle, doc);
  // Who helped with each kind of work: of the scenarios that came from pieces (each
  // work's `helped`), how many were done by other people rather than by this machine's
  // other cores. Counted as the pieces arrive, so that turning sharing on or off later
  // doesn't change who is credited with what was already done. (Back to nothing when
  // the work starts over, which is when its `helped` is back to nothing.)
  const [byOthers, setByOthers] = createSignal({ run: 0, focus: 0, exact: 0 });
  const tally = (work: keyof ReturnType<typeof byOthers>, found: Found) => {
    if (found.by === 'others') setByOthers((was) => ({ ...was, [work]: was[work] + found.n }));
  };
  const restart = (work: keyof ReturnType<typeof byOthers>, helped: number) => {
    if (helped === 0 && untrack(byOthers)[work] !== 0) setByOthers((was) => ({ ...was, [work]: 0 }));
  };
  // How much of each kind of work has been handed out to the people it is shared with,
  // as each SharedWork tells it: so that the person can be told whether any of it is.
  const [handed, setHanded] = createSignal({ run: NOTHING_HANDED, focus: NOTHING_HANDED, exact: NOTHING_HANDED });
  const told = (work: keyof ReturnType<typeof handed>) => (now: Handed) => setHanded((was) => ({ ...was, [work]: now }));
  const sharedRun = new SharedWork(
    sharing.env,
    (found) => {
      tally('run', found);
      backend.addToRun(found);
    },
    told('run'),
  );
  const sharedFocus = new SharedWork(
    sharing.env,
    (found) => {
      tally('focus', found);
      backend.addToFocus(found);
    },
    told('focus'),
  );
  /** How many blocks the count that is going on is of. Its k-th piece is the k-th block from the last. */
  let blocks = 0;
  const sharedExact = new SharedWork(
    sharing.env,
    (found, k) => {
      tally('exact', found);
      backend.addToExact(blocks - 1 - k, { checked: found.n, matching: found.matching ?? 0 });
    },
    told('exact'),
  );
  const backend = createBackend({
    onRun(run) {
      restart('run', run.helped);
      setRun(current(run));
      // (every scenario, checked one by one, is never handed out: there is nothing to tell of)
      if (run.mode === 'montecarlo') sharedRun.seen(run);
      else sharedRun.forget();
    },
    onFocus(focus) {
      restart('focus', focus.helped);
      setFocus(focus);
      sharedFocus.seen(focus);
    },
    onExact(count) {
      restart('exact', count.helped);
      setExact(count);
      sharedExact.seen({ n: count.checked, helped: count.helped, target: count.cardinality, done: count.done });
      // (a long count is kept in the document, for next time and for everyone: model/answers.ts)
      if (worthKeeping(count)) handle.change((d) => keepCount(d, untrack(sheetId), count));
    },
  });
  onCleanup(() => {
    sharedRun.end(false);
    sharedFocus.end(false);
    sharedExact.end(false);
    backend.dispose();
  });
  // Any change to the sheet's scenarios, or to the settings, starts the evaluation over.
  // The first slice of work happens right here, so small sheets are up to date
  // immediately; bigger ones keep publishing results as they go. A change to the cells
  // that leaves the scenarios as they were (see `model`) starts nothing: the run goes on,
  // and shows the sheet as it is now.
  createEffect((before: string | null) => {
    const how = settings();
    model();
    const [sheet, cells] = [untrack(compiled), untrack(data)];
    const size = sampleSize(sheet.columns.length);
    // When it is the scenarios that changed, the pieces that were asked for are of a sheet
    // that no longer exists, for everyone: they are stopped. (Other samples of the same
    // sheet, or more of them, leave what others may be waiting for alone.)
    sharedRun.begin(size, (k) => samplePiece(untrack(sheetText), how.seed, k, size), sheet.model !== before);
    backend.evaluate(sheet, cells, how);
    return sheet.model;
  }, null);
  // The run on screen shows the sheet as it is now, when only what the scenarios don't
  // depend on has changed.
  createEffect(() => {
    const sheet = compiled();
    const shown = untrack(run);
    if (shown.compiled !== sheet && shown.compiled.model === sheet.model) setRun(shownWith(shown, sheet));
  });

  function setEvaluation(changes: { mode?: EvalMode; samples?: number }) {
    handle.change((d) => {
      if (!d.evaluation) d.evaluation = {};
      if (changes.mode !== undefined) d.evaluation.mode = changes.mode;
      if (changes.samples !== undefined) d.evaluation.samples = changes.samples;
    });
  }

  // --- filters ---

  // The filters are kept in the document, so they survive a reload and everyone looking
  // at the sheet sees the same ones. They are read from it whenever it changes, and
  // written to it a moment after they change here (a moment, so that dragging a slider
  // isn't a write per pixel).
  const [filters, setLocalFilters] = createSignal<ReadonlyMap<string, Filter>>(new Map());
  const savedSignature = createMemo(() => filtersSignature(decodeFilters(doc()?.filters)));
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const saveFilters = () => {
    saveTimer = null;
    const current = untrack(filters);
    if (filtersSignature(current) === untrack(savedSignature)) return;
    handle.change((d) => {
      if (current.size > 0) d.filters = encodeFilters(current);
      else delete d.filters;
    });
  };

  const setFilters = (next: ReadonlyMap<string, Filter>) => {
    setLocalFilters(next);
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveFilters, SAVE_FILTERS_AFTER_MS);
  };

  createEffect(() => {
    // (the document's filters changed: loaded, or changed by someone else)
    if (savedSignature() === filtersSignature(untrack(filters))) return;
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = null;
    setLocalFilters(decodeFilters(untrack(doc)?.filters));
  });

  onCleanup(() => {
    if (saveTimer === null) return;
    clearTimeout(saveTimer);
    saveFilters();
  });
  /** Temporary filters, in effect while the pointer is over something (a bar, a row...). */
  const [hover, setHover] = createSignal<ReadonlyMap<string, Filter> | null>(null);

  const effectiveFilters = createMemo(() => {
    const h = hover();
    return h ? new Map([...filters(), ...h]) : filters();
  });

  // --- focused sampling ---
  //
  // Filtering is instant: it just picks out the sampled scenarios that satisfy the
  // filters. But a Monte Carlo sample may contain very few of those, or none. When that
  // happens a second, focused evaluation goes looking for scenarios that do satisfy the
  // filters (see focus.ts), and as soon as it finds them they take over as "the
  // scenarios that match".

  const [focusEnabled, setFocusEnabled] = createSignal(true);

  /** True when the filters leave too little of a finished Monte Carlo sample to go on. */
  const scarce = createMemo(() => {
    const r = run();
    if (!focusEnabled() || !r.done || r.mode !== 'montecarlo' || r.n === 0) return false;
    const mask = passMask(r, filters());
    if (mask === null) return false;
    let count = 0;
    for (let i = 0; i < r.n && count < FOCUS_BELOW; i++) count += mask[i];
    return count < FOCUS_BELOW;
  });

  /** What the search that is going on (if one is) is a search of: the sheet, and the filters. */
  let sought: [unknown, unknown] = [null, null];
  createEffect(() => {
    const [r, pinned, target, randomSeed] = [worked(), filters(), Math.min(samples(), FOCUS_TARGET), seed()];
    backend.stopFocus();
    // (a search of another sheet, or for other filters, is no good to anyone any more)
    sharedFocus.end(r.compiled.model !== sought[0] || pinned !== sought[1]);
    sought = [r.compiled.model, pinned];
    setFocus(null);
    if (!scarce()) {
      // (once the sample is there, and calls for no search, none will follow: until then, what
      // was told of the search before stands, as it most likely will be searched for again)
      if (r.done || r.mode !== 'montecarlo') sharedFocus.forget();
      return;
    }
    // (a short wait, so that dragging a slider doesn't start a search at every step)
    const timer = setTimeout(() => {
      const size = focusSize(r.compiled.columns.length);
      sharedFocus.begin(size, (k) => focusPiece(untrack(sheetText), pinned, randomSeed, k, size), false);
      backend.focus(r.compiled, pinned, { target, seed: randomSeed });
    }, 150);
    onCleanup(() => clearTimeout(timer));
  });

  // --- a second opinion ---
  //
  // A sheet that is being sampled, but has few enough scenarios to visit them all, gets
  // the true number that match the filters counted in the background (see exact.ts).
  // How many scenarios are few enough depends on how many hands there are to count
  // them: the count goes through its blocks from the first, and whoever is helping is
  // asked for blocks from the last. A count that someone's machine has already done, of
  // this sheet with these filters, is in the document, and is not done again.

  /**
   * Whether the sheet's scenarios are few enough to count, for the hands there are. (Who
   * is helping is read again whenever that changes: a count that is too much for this
   * machine is begun when help turns up, and given up when the help it needed goes.)
   */
  const countable = createMemo(() => {
    sharing.on(), sharing.others();
    return canCountExactly(compiled(), 1 + sharing.env.slots());
  });

  /** What the count that is going on (if one is) is a count of: the sheet, and the filters. */
  let counted: [unknown, unknown] = [null, null];
  createEffect(() => {
    const [r, pinned] = [worked(), filters()];
    const wanted = r.done && r.mode === 'montecarlo' && [...pinned.keys()].some((id) => id in r.columns);
    const kept = wanted ? keptCount(answers(), sheetId(), pinned, r.compiled.cardinality) : null;
    const same = r.compiled.model === counted[0] && pinned === counted[1];
    // (the count that has just come to its end here is the answer that is now kept: it stands)
    if (kept && same && untrack(exact)?.done) return;
    backend.stopExact();
    sharedExact.end(!same);
    counted = [r.compiled.model, pinned];
    setExact(kept);
    if (!wanted || kept || !countable()) {
      // (as with the search: once the sample is there, it is known that no count follows)
      if (r.done || r.mode !== 'montecarlo') sharedExact.forget();
      return;
    }
    const timer = setTimeout(() => {
      const patterns = blocksOf(r.compiled);
      blocks = patterns.length;
      // (a count of more than one block is seconds of work, for certain: help is asked for from the start)
      const make = (k: number) => (k < blocks ? countPiece(untrack(sheetText), pinned, patterns[blocks - 1 - k]) : null);
      sharedExact.begin(BLOCK, make, false, blocks > 1);
      backend.exact(r.compiled, pinned);
    }, 300);
    onCleanup(() => clearTimeout(timer));
  });

  const view = createMemo((): View => {
    const r = run();
    const f = focus();
    if (f && f.phase === 'sampling' && f.n > 0 && f.filters === filters()) {
      // Every scenario the focus found satisfies the filters; only hovering narrows them.
      const h = hover();
      return { all: r, matching: f, mask: h ? passMask(f, h) : null };
    }
    return { all: r, matching: r, mask: passMask(r, effectiveFilters()) };
  });
  const filtering = createMemo(() => isFiltering(view()));
  const passing = createMemo(() => countMatching(view()));

  // --- one scenario at a time ---
  //
  // Normally a cell shows everything it could be. Stepping through scenarios shows what
  // everything *is* in one of them: the whole sheet as an ordinary spreadsheet, for one
  // particular way things could turn out. The scenarios stepped through are the ones
  // that match the filters (all of them, if there are no filters), each of them once,
  // however many times the sample has it.

  /** Which of the matching scenarios is on show (counting from 0). Null: none, show them all. */
  const [scenario, setScenarioIndex] = createSignal<number | null>(null);
  /** Where the scenarios to step through are. (Worked out only while one is on show, or asked for.) */
  const steps = createMemo(() =>
    distinctRows(
      view(),
      run().compiled.ambs.map((amb) => amb.key),
    ),
  );
  const scenarioIndex = createMemo(() => {
    const k = scenario();
    return k === null || passing() === 0 ? null : Math.min(k, steps().length - 1);
  });
  const scenarioRow = createMemo(() => {
    const k = scenarioIndex();
    return k === null ? null : steps()[k];
  });
  /** The value of a cell (or of an amb inside a formula) in the scenario on show. */
  const scenarioValue = (id: string): RawValue | undefined => {
    const row = scenarioRow();
    return row === null ? undefined : view().matching.columns[id]?.[row];
  };
  const setScenario = (k: number | null) =>
    setScenarioIndex(k === null ? null : Math.max(0, Math.min(Math.round(k), steps().length - 1)));
  const stepScenario = (by: number) => {
    const [k, n] = [scenarioIndex(), steps().length];
    if (k !== null && n > 0) setScenarioIndex((k + by + n) % n);
  };
  /**
   * How a value that none of the matching scenarios has is shown (data-out): ruled out
   * (''), when every scenario was checked; only not seen yet ('unseen'), when they are a
   * sample, and it may yet turn up (a card in a straight flush, mid-search). Undefined for
   * a value some matching scenario has.
   */
  const outness = (passing: number): '' | 'unseen' | undefined =>
    passing > 0 ? undefined : run().mode === 'montecarlo' ? 'unseen' : '';
  /** The filters that apply to cells that (still) vary. */
  const activeFilters = createMemo(() => [...filters().keys()].filter((addr) => addr in run().columns));

  /** The order text values are listed in, by cell (see commonestFirst). */
  const textOrders = new Map<string, string[]>();
  const summaries = createMemo(() => {
    const r = run();
    const v = view();
    const f = focus();
    // (the order is settled once the counts are: the sample is in, and so are the scenarios
    // sought out, if they are being; and not while a value is pointed at, under the pointer)
    const settled = r.done && (!f || f.phase !== 'sampling' || f.done) && !hover();
    const filtered = filters().size > 0 && isFiltering(v);
    const result = new Map<string, Summary>();
    for (const { id, spec, margin } of r.compiled.subjects) {
      const summary = summarize({ addr: id, spec, margin }, v);
      result.set(id, spec?.kind === 'discrete' ? summary : commonestFirst(id, summary, settled, filtered));
    }
    return result;
  });

  /**
   * Text values are listed most common first (High card, One pair, ...): what is likely is
   * what is looked for first, and the bars behind them then read as a ranking. While
   * filtering, what is most common among the matching scenarios comes first: what the
   * filters leave is never behind a "Show more". (Numbers stay in order, and an amb's values
   * in the order they were written.) While samples are still arriving the counts shift, so
   * the order is kept as it was until they are settled: rows mustn't swap places under the
   * pointer.
   */
  function commonestFirst(id: string, summary: Summary, settled: boolean, filtered: boolean): Summary {
    const values = summary.values;
    if (!values || values.length < 2 || !values.every((v) => typeof v.value === 'string')) return summary;
    let order = textOrders.get(id);
    const same = order !== undefined && order.length === values.length && values.every((v) => order!.includes(v.key));
    if (settled || !same) {
      order = [...values]
        .sort((a, b) => (filtered ? b.passing - a.passing : 0) || b.count - a.count)
        .map((v) => v.key);
      textOrders.set(id, order);
    }
    const at = new Map(order!.map((key, i) => [key, i]));
    return { ...summary, values: [...values].sort((a, b) => at.get(a.key)! - at.get(b.key)!) };
  }

  function setFilter(addr: string, filter: Filter | null) {
    const next = new Map(filters());
    if (filter) next.set(addr, filter);
    else next.delete(addr);
    setFilters(next);
  }

  function toggleValue(addr: string, value: RawValue) {
    const key = valueKey(value);
    const current = filters().get(addr);
    const keys = new Set(current?.kind === 'values' ? current.keys : []);
    if (keys.has(key)) keys.delete(key);
    else keys.add(key);
    setFilter(addr, keys.size > 0 ? { kind: 'values', keys } : null);
  }

  const isValueSelected = (addr: string, key: string) => {
    const filter = filters().get(addr);
    return filter?.kind === 'values' && filter.keys.has(key);
  };

  const hoverValues = (addr: string, values: RawValue[]) =>
    setHover(new Map([[addr, { kind: 'values', keys: new Set(values.map(valueKey)) } as Filter]]));

  /**
   * Previews what the sheet looks like when some choices are made a certain way. (Only
   * for choices among values that are known up front.)
   */
  const hoverChoices = (choices: [AmbInfo, number][]) => {
    const preview = new Map<string, Filter>();
    for (const [amb, index] of choices) {
      if (amb.spec.kind !== 'discrete') continue;
      preview.set(amb.id, { kind: 'values', keys: new Set([valueKey(amb.spec.values[index])]) });
    }
    setHover(preview.size > 0 ? preview : null);
  };

  // --- selection and editing ---

  const start = opensAt ? posOf(opensAt) : { row: 0, col: 0 };
  const [selection, setSelection] = createSignal<Selection>({ ...start, row2: start.row, col2: start.col });
  const [edit, setEdit] = createSignal<Edit | null>(null);
  const activeAddr = createMemo(() => addrOf(selection()));
  const activeInfo = createMemo((): CellInfo | undefined => run().compiled.cells.get(activeAddr()));

  function select(pos: Pos, extend = false) {
    const row = Math.max(0, Math.min(numRows() - 1, pos.row));
    const col = Math.max(0, Math.min(numCols() - 1, pos.col));
    const s = selection();
    setSelection(extend ? { ...s, row2: row, col2: col } : { row, col, row2: row, col2: col });
  }

  const selectRow = (row: number) =>
    setSelection({ row, col: 0, row2: row, col2: Math.max(0, numCols() - 1), quiet: true });
  const selectCol = (col: number) =>
    setSelection({ row: 0, col, row2: Math.max(0, numRows() - 1), col2: col, quiet: true });
  /** Every cell of the sheet (Cmd/Ctrl+A, or the corner above the row numbers). */
  const selectAll = () =>
    setSelection({ row: 0, col: 0, row2: Math.max(0, numRows() - 1), col2: Math.max(0, numCols() - 1), quiet: true });

  const selectedRect = createMemo(() => {
    const s = selection();
    return {
      top: Math.min(s.row, s.row2),
      bottom: Math.max(s.row, s.row2),
      left: Math.min(s.col, s.col2),
      right: Math.max(s.col, s.col2),
    };
  });

  function beginEdit(where: Edit['where'], initialText?: string) {
    const s = selection();
    setSelection({ ...s, row2: s.row, col2: s.col });
    setEdit({ addr: activeAddr(), text: initialText ?? text(s), where });
  }

  function commitEdit() {
    const e = edit();
    if (!e) return;
    setEdit(null);
    const s = selection();
    if (e.addr === addrOf(s)) setCells([{ row: s.row, col: s.col, text: e.text }]);
  }

  const cancelEdit = () => setEdit(null);

  // --- help with formulas ---

  /** Completions and argument hints for the formula being typed. */
  const assist = createAssist({
    edit,
    setEdit,
    names: () =>
      [...run().compiled.cells.values()]
        .filter((info) => info.name !== null)
        .map((info) => ({ name: info.name!, addr: info.addr, text: text(info.pos) })),
  });

  /** What the side panel shows: the selected cell, the reference, or the example sheets. */
  const [panel, setPanel] = createSignal<'cell' | 'reference' | 'examples'>('cell');

  // --- filling ---

  const selectRect = (r: Rect) =>
    setSelection({ row: r.top, col: r.left, row2: r.bottom, col2: r.right, quiet: true });

  /**
   * Fills `target` with copies of the cells in `source` (which it contains), repeating
   * them like tiles. Formulas are adjusted for where they land: see moveRefs.
   */
  function fill(source: Rect, target: Rect) {
    const height = source.bottom - source.top + 1;
    const width = source.right - source.left + 1;
    const wrap = (offset: number, size: number) => ((offset % size) + size) % size;
    const updates = [];
    for (let row = target.top; row <= target.bottom; row++) {
      for (let col = target.left; col <= target.right; col++) {
        const from = {
          row: source.top + wrap(row - source.top, height),
          col: source.left + wrap(col - source.left, width),
        };
        if (from.row === row && from.col === col) continue;
        updates.push({ row, col, text: moveRefs(text(from), row - from.row, col - from.col) });
      }
    }
    setCells(updates);
  }

  /** Copies the top row of the selection down through it (or, for one cell, the cell above). */
  function fillDown() {
    const r = selectedRect();
    if (r.top < r.bottom) fill({ ...r, bottom: r.top }, r);
    else if (r.top > 0) fill({ ...r, top: r.top - 1, bottom: r.top - 1 }, { ...r, top: r.top - 1 });
  }

  /** Copies the left column of the selection across it (or, for one cell, the cell to its left). */
  function fillRight() {
    const r = selectedRect();
    if (r.left < r.right) fill({ ...r, right: r.left }, r);
    else if (r.left > 0) fill({ ...r, left: r.left - 1, right: r.left - 1 }, { ...r, left: r.left - 1 });
  }

  // --- inserting and deleting rows and columns ---

  const [menu, setMenu] = createSignal<ContextMenu | null>(null);

  /** Why a structural edit can't be made right now (null if it can). */
  const whyNot = (edit: StructuralEdit) => checkEdit(data() ?? [], edit);

  /** After rows or columns have moved: the filters follow their cells... */
  function afterStructuralEdit(edit: StructuralEdit) {
    const moved = new Map<string, Filter>();
    for (const [addr, filter] of filters()) {
      const to = shiftAddr(addr, edit);
      if (to !== null) moved.set(to, filter);
    }
    setFilters(moved);
    setHover(null);

    // ...and the selection stays where it was on screen, within the sheet.
    const sel = selection();
    const row = Math.max(0, Math.min(numRows() - 1, Math.min(sel.row, sel.row2)));
    const col = Math.max(0, Math.min(numCols() - 1, Math.min(sel.col, sel.col2)));
    setSelection({ row, col, row2: row, col2: col, quiet: true });
  }

  function structuralEdit(edit: StructuralEdit) {
    setEdit(null);
    if (history.structuralEdit(edit)) afterStructuralEdit(edit);
    setHistoryVersion((v) => v + 1);
  }

  // --- undo and redo ---

  /** After a change has been undone or redone: show where it was. */
  function afterTimeTravel(change: Change | null, undone: boolean) {
    setHistoryVersion((v) => v + 1);
    if (!change) return;
    setEdit(null);
    if (change.kind === 'structure') {
      const { edit } = change;
      afterStructuralEdit(undone ? { ...edit, kind: edit.kind === 'insert' ? 'delete' : 'insert' } : edit);
      return;
    }
    const rows = change.cells.map((c) => c.row);
    const cols = change.cells.map((c) => c.col);
    setSelection({
      row: Math.min(...rows),
      col: Math.min(...cols),
      row2: Math.min(Math.max(...rows), Math.max(0, numRows() - 1)),
      col2: Math.max(...cols),
    });
  }

  const undo = () => afterTimeTravel(history.undo(), true);
  const redo = () => afterTimeTravel(history.redo(), false);

  return {
    handle,
    doc,
    data,
    numRows,
    numCols,
    text,
    setCells,

    run,
    mode,
    samples,
    sharing,
    /**
     * Who helped with some work, of the `helped` scenarios that came from pieces: this
     * machine's other cores, and other people (see byOthers).
     */
    helpers: (work: 'run' | 'focus' | 'exact', helped: number) => {
      const others = Math.min(helped, byOthers()[work]);
      return { cores: helped - others, others };
    },
    /**
     * How much of the work that is going on (or last went on) has been handed out to the
     * people it is shared with: sampling, searching and counting, taken together.
     */
    handed: createMemo(() => together(Object.values(handed())), undefined, {
      equals: (a, b) => a.asked === b.asked && a.out === b.out && a.worth === b.worth,
    }),
    setEvaluation,
    resample: () => setSeed(Math.random()),
    sampleMore: () => backend.sampleMore(samples()),
    sampleSizes: SAMPLE_SIZES,

    filters,
    activeFilters,
    setFilter,
    clearFilters: () => setFilters(new Map()),
    toggleValue,
    isValueSelected,
    hover,
    setHover,
    hoverValues,
    hoverChoices,
    view,
    filtering,
    passing,
    scenarioIndex,
    /** How many scenarios there are to step through. */
    scenarioCount: () => steps().length,
    scenarioRow,
    scenarioValue,
    setScenario,
    stepScenario,
    outness,
    focus,
    exact,
    focusEnabled,
    setFocusEnabled,
    summaries,

    selection,
    selectedRect,
    activeAddr,
    activeInfo,
    assist,
    panel,
    setPanel,
    select,
    selectRect,
    fill,
    fillDown,
    fillRight,
    selectRow,
    selectAll,
    selectCol,
    menu,
    setMenu,
    whyNot,
    structuralEdit,
    undo,
    redo,
    canUndo,
    canRedo,
    edit,
    setEdit,
    beginEdit,
    commitEdit,
    cancelEdit,
  };
}

const SheetContext = createContext<SheetState>();
export const SheetProvider = SheetContext.Provider;

export function useSheet(): SheetState {
  const state = useContext(SheetContext);
  if (!state) throw new Error('no sheet state');
  return state;
}
