// Reading results out of a run: filters, per-cell summaries, histograms, pivot tables
// and line charts.
//
// Everything here looks at a *view*: the scenarios that stand for the whole possibility
// space, and the scenarios that satisfy the filters. Usually the second are just some of
// the first, picked out by a mask. But when hardly any sampled scenario satisfies the
// filters, Ambsheets goes looking for ones that do (see focus.ts), and then they are a
// sample of their own.
//
// Unfiltered summaries come straight from amb-engine's running analysis, which is kept
// up to date as scenarios are evaluated and costs nothing to read. Anything that involves
// filters is computed here, from stored scenarios.

import { isRange, printValue, valueKey, type RangeValue, type RawValue } from '../lang/values';
import {
  ambName,
  choiceLabel,
  options,
  isChoice,
  type AmbInfo,
  type AmbSpec,
  type CellInfo,
} from './compile';
import type { Run } from './run';

/** A filter keeps the scenarios in which a cell has one of some values, or is in a range. */
export type Filter =
  | { kind: 'values'; keys: ReadonlySet<string> }
  | { kind: 'range'; min: number; max: number; maxExclusive?: boolean };

/** Filters by cell address. A scenario has to satisfy all of them. */
export type Filters = ReadonlyMap<string, Filter>;

export function passes(filter: Filter, value: RawValue): boolean {
  if (filter.kind === 'values') return filter.keys.has(valueKey(value));
  return (
    typeof value === 'number' &&
    value >= filter.min &&
    (filter.maxExclusive ? value < filter.max : value <= filter.max)
  );
}

/** Some scenarios, stored by column. Only the first `n` entries of a column count. */
export interface Sample {
  columns: Record<string, any[]>;
  n: number;
}

export interface View {
  /** The scenarios that stand for all scenarios (and amb-engine's analysis of them). */
  all: Run;
  /**
   * Where the scenarios that satisfy the filters are: `all` itself, or a separate sample
   * of scenarios that were sought out because so few of `all` qualify.
   */
  matching: Sample;
  /** Which rows of `matching` count: mask[i] is 1 if row i does. Null means all of them. */
  mask: Uint8Array | null;
}

/** True if the matching scenarios are a sample of their own. */
export const isFocused = (view: View) => view.matching !== view.all;

/** True if any filter is in effect. */
export const isFiltering = (view: View) => isFocused(view) || view.mask !== null;

/**
 * Which scenarios of a sample satisfy the filters. Null means that no filter applies,
 * i.e. every scenario passes.
 */
export function passMask(sample: Sample, filters: Filters): Uint8Array | null {
  const active = [...filters].filter(([addr]) => addr in sample.columns);
  if (active.length === 0) return null;
  const mask = new Uint8Array(sample.n).fill(1);
  for (const [addr, filter] of active) {
    const column = sample.columns[addr];
    for (let i = 0; i < sample.n; i++) {
      if (mask[i] && !passes(filter, column[i])) mask[i] = 0;
    }
  }
  return mask;
}

/** The plain view of a run: its own scenarios, filtered. */
export function viewOf(run: Run, filters: Filters = new Map()): View {
  return { all: run, matching: run, mask: passMask(run, filters) };
}

/**
 * Where the scenarios that satisfy the filters are (rows of view.matching, in order), each
 * scenario once. Two rows are the same scenario when every choice (`choices`: the columns
 * of the ambs) has the same value in both, since everything else follows from the choices.
 *
 * A sample can hold a scenario many times over, and it should: how often is how likely.
 * (Scenarios that were sought out repeat a lot. A sudoku has one solution, and a search
 * that is asked for 20,000 matching scenarios finds it 20,000 times.) But to someone
 * looking at scenarios one at a time, the second time is nothing new.
 */
export function distinctRows(view: View, choices: string[]): number[] {
  const { matching, mask } = view;
  const columns = cannotRepeat(view) ? [] : choices.map((id) => matching.columns[id] ?? []);
  const seen = new Set<string>();
  const rows: number[] = [];
  for (let i = 0; i < matching.n; i++) {
    if (mask && !mask[i]) continue;
    if (columns.length > 0) {
      let key = '';
      for (const column of columns) key += valueKey(column[i]) + '\n';
      if (seen.has(key)) continue;
      seen.add(key);
    }
    rows.push(i);
  }
  return rows;
}

/**
 * True where there is no need to look for repeats, which saves comparing 100,000 rows
 * choice by choice. An exhaustive run visits each scenario once. And draws made
 * independently don't come out the same twice when a choice is continuous, or when
 * there are so many scenarios that the chance of any two of the draws being the same is
 * under one in a million. (None of this holds for scenarios that were sought out: each
 * of those is a small change from another, or no change.)
 */
function cannotRepeat(view: View): boolean {
  if (isFocused(view)) return false;
  const { mode, compiled, n } = view.all;
  return mode === 'exhaustive' || compiled.continuous || compiled.cardinality > n * n * 500_000;
}

/** How many scenarios satisfy the filters (out of view.matching.n). */
export function countMatching(view: View): number {
  if (!view.mask) return view.matching.n;
  let count = 0;
  for (let i = 0; i < view.matching.n; i++) count += view.mask[i];
  return count;
}

export interface Stats {
  count: number;
  avg: number;
  min: number;
  max: number;
}

export interface ValueCount {
  value: RawValue;
  key: string;
  /** How many of all the scenarios have this value... */
  count: number;
  /** ...and how many of the matching ones do. */
  passing: number;
}

export interface Summary {
  /** How many scenarios there are in all, and how many matching ones. */
  n: number;
  passing: number;
  /** The distinct values of the cell. Null when there are too many to list. */
  values: ValueCount[] | null;
  /** Present when all of the cell's values are numbers. */
  stats: Stats | null;
  /** The same, over just the scenarios that satisfy the filters. */
  passingStats: Stats | null;
}

/**
 * What to show for a varying cell, or for anything else that has a column in a run (an
 * amb inside a formula does, under its id).
 */
export function summarize(
  info: { addr: string; spec: AmbSpec | null; margin?: unknown },
  view: View,
): Summary {
  const run = view.all;
  const analysis = run.analysis[info.addr];
  const n = run.n;
  const stats: Stats | null = analysis?.stats && n > 0 ? { count: n, ...analysis.stats } : null;

  let passing = n;
  let passingStats = stats;
  let passingCounts: Map<any, number> | null = null;

  if (isFiltering(view)) {
    // One pass over the matching scenarios for everything that depends on the filters.
    const { matching, mask } = view;
    const column = matching.columns[info.addr];
    passingCounts = analysis?.histogram ? new Map() : null;
    passing = 0;
    let numbers = 0;
    let [sum, min, max] = [0, Infinity, -Infinity];
    for (let i = 0; i < matching.n; i++) {
      if (mask && !mask[i]) continue;
      passing++;
      const value = column[i];
      if (passingCounts) passingCounts.set(value, (passingCounts.get(value) ?? 0) + 1);
      if (typeof value === 'number') {
        numbers++;
        sum += value;
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }
    passingStats =
      passing > 0 && numbers === passing ? { count: passing, avg: sum / passing, min, max } : null;
  }

  let values: ValueCount[] | null = null;
  if (analysis?.histogram) {
    values = [];
    for (const [value, count] of analysis.histogram) {
      values.push({
        value,
        key: valueKey(value),
        count,
        passing: passingCounts ? (passingCounts.get(value) ?? 0) : count,
      });
    }
    if (info.margin) {
      // A yes-or-no formula can be both, even if only one has been seen so far. Listing
      // the other anyway is what makes it possible to filter on it (and so to go looking
      // for the scenarios where it holds).
      for (const value of [false, true]) {
        if (!analysis.histogram.has(value)) {
          values.push({ value, key: valueKey(value), count: 0, passing: passingCounts?.get(value) ?? 0 });
        }
      }
    }
    if (passingCounts && isFocused(view)) {
      // values that only turned up among the scenarios that were sought out
      for (const [value, count] of passingCounts) {
        if (!analysis.histogram.has(value) && !(info.margin && typeof value === 'boolean')) {
          values.push({ value, key: valueKey(value), count: 0, passing: count });
        }
      }
    }
    sortValues(values, info);
  }

  return { n, passing, values, stats, passingStats };
}

/**
 * Every distinct value of a cell, counted from its column, most common first: for cells
 * with too many values for amb-engine to list (see Summary.values), so that they can still
 * be filtered on. Costs a pass over the scenarios, so callers keep the result.
 */
export function valueCounts(view: View, addr: string): ValueCount[] {
  const counts = new Map<string, ValueCount>();
  const column = view.all.columns[addr];
  if (!column) return [];
  for (let i = 0; i < view.all.n; i++) {
    const value = column[i];
    const key = valueKey(value);
    const entry = counts.get(key);
    if (entry) entry.count++;
    else counts.set(key, { value, key, count: 1, passing: 0 });
  }
  const { matching, mask } = view;
  const matched = matching.columns[addr] ?? [];
  for (let i = 0; i < matching.n; i++) {
    if (mask && !mask[i]) continue;
    const value = matched[i];
    const key = valueKey(value);
    const entry = counts.get(key);
    if (entry) entry.passing++;
    // (a value that only turned up among the scenarios that were sought out)
    else counts.set(key, { value, key, count: 0, passing: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || b.passing - a.passing);
}

/**
 * Puts a cell's distinct values in a stable order, so they don't jump around while
 * samples are still arriving: an amb's values in the order they were written, numbers
 * ascending, and everything else alphabetically.
 */
function sortValues(values: ValueCount[], info: { spec: AmbSpec | null }) {
  if (info.spec?.kind === 'discrete') {
    const order = new Map<string, number>();
    info.spec.values.forEach((value, i) => {
      const key = valueKey(value);
      if (!order.has(key)) order.set(key, i);
    });
    values.sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));
    return;
  }
  const rank = (v: RawValue) => (typeof v === 'number' ? 0 : typeof v === 'boolean' ? 1 : 2);
  values.sort((a, b) => {
    const [ra, rb] = [rank(a.value), rank(b.value)];
    if (ra !== rb) return ra - rb;
    if (ra === 0) return (a.value as number) - (b.value as number);
    if (ra === 1) return Number(a.value) - Number(b.value);
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
}

export interface Bin {
  /** The numbers the bin covers: from x0 up to, but not including, x1. */
  x0: number;
  x1: number;
  count: number;
  passing: number;
}

export interface NumberSummary extends Stats {
  stdev: number;
}

export interface Histogram {
  /**
   * In order, from `bins[0].x0` to the last one's `x1`: side by side, except when there are
   * only a few numbers, which get a bin each (see `layOut`). Not all need be as wide: see `density`.
   */
  bins: Bin[];
  /** The smallest and the largest number there is (among all the scenarios, and the matching ones). */
  min: number;
  max: number;
  /** True if every number is a whole number. */
  whole: boolean;
  all: NumberSummary;
  passing: NumberSummary | null;
  /**
   * True when the matching scenarios are a sample of their own. Then `count` and
   * `passing` aren't on the same scale, and each should be drawn relative to itself.
   */
  separate: boolean;
  /**
   * The density of the densest bin, which is what the tallest bar stands for: of all
   * the scenarios, and of the matching ones. These are the same unless the matching
   * scenarios are a sample of their own. Then theirs is of that whole sample, whatever
   * the mask leaves of it, so that the bars don't rescale under the pointer.
   */
  peak: { all: number; passing: number };
}

/**
 * How tall a bar for `count` scenarios in a bin is: the scenarios per unit of what the
 * bin covers. With bins that are equally wide that is just the count, scaled. But a bin
 * that covers more than the others (see `layOut`) would otherwise be taller for it.
 */
export const density = (bin: Bin, count: number) => count / (bin.x1 - bin.x0);

/**
 * A histogram of the numbers in a cell, ignoring any other values it has. (Among them
 * NaN and the infinities, which have no place on an axis.)
 */
export function histogram(view: View, addr: string, numBins = 20): Histogram | null {
  const { all: run, matching, mask } = view;
  if (!run.columns[addr] || !matching.columns[addr]) return null;
  const separate = isFocused(view);
  const matches = (row: number) => !mask || mask[row] === 1;
  const numbers = (sample: Sample, each: (value: number, row: number) => void) => {
    const column = sample.columns[addr];
    for (let row = 0; row < sample.n; row++) {
      const value = column[row];
      if (typeof value === 'number' && Number.isFinite(value)) each(value, row);
    }
  };

  // First, what there is: the numbers of all the scenarios, and of the matching ones...
  const all = new Accumulator();
  const passing = new Accumulator();
  // ...and what the bins have to cover. That is every number of both samples, whether
  // its scenario matches or not: the mask changes with what the pointer is over, and the
  // bins mustn't move under the pointer.
  const span = new Span();
  numbers(run, (value, row) => {
    all.add(value);
    span.add(value);
    if (!separate && matches(row)) passing.add(value);
  });
  if (separate) {
    numbers(matching, (value, row) => {
      span.add(value);
      if (matches(row)) passing.add(value);
    });
  }
  if (all.count === 0) return null;

  // Then, which bin each of them falls in.
  const { bins, indexOf } = layOut(span, numBins);
  /** (per bin, the numbers of the sample that was sought out: all of them, masked or not) */
  const sought = bins.map(() => 0);
  numbers(run, (value, row) => {
    const bin = bins[indexOf(value)];
    bin.count++;
    if (!separate && matches(row)) bin.passing++;
  });
  if (separate) {
    numbers(matching, (value, row) => {
      const i = indexOf(value);
      sought[i]++;
      if (matches(row)) bins[i].passing++;
    });
  }

  const densest = (count: (bin: Bin, i: number) => number) =>
    bins.reduce((most, bin, i) => Math.max(most, density(bin, count(bin, i))), 0);
  const peak = densest((bin) => bin.count);

  return {
    bins,
    min: span.min,
    max: span.max,
    whole: span.whole,
    all: all.summary()!,
    passing: passing.summary(),
    separate,
    peak: { all: peak, passing: separate ? densest((_, i) => sought[i]) : peak },
  };
}

/**
 * The bins for numbers that span `span`, and which of them a number belongs in.
 *
 * Ordinarily that is `numBins` bins, equally wide, from the smallest number to the
 * largest. But numbers that lie on a grid (whole numbers; or 40, 60, 80; or 0.1, 0.2,
 * 0.3) get bins that each cover the same number of its points: 2-4, 5-7, ... Dividing
 * their range evenly instead would give some bins a point more than others, which shows
 * up as gaps and spikes that aren't in the data. When the points don't divide evenly
 * among the bins, the last bin takes the ones left over, and is that much wider.
 *
 * (Such a bin's edges are halfway between points of the grid, so each point is in the
 * middle of its share of a bar, and no number is ever right on an edge.)
 */
function layOut(span: Span, numBins: number): { bins: Bin[]; indexOf: (value: number) => number } {
  const { min, max, step } = span;
  const bin = (x0: number, x1: number): Bin => ({ x0, x1, count: 0, passing: 0 });
  if (max === min) return { bins: [bin(min - 0.5, min + 0.5)], indexOf: () => 0 };

  // A few numbers (2,800, 3,700 and 4,200) get a bar each, centred on it and as wide as
  // the closest two are apart. On their grid (of 100s) they would be three slivers among
  // a dozen empty bins, which is mostly a picture of numbers that can't happen. The space
  // left between bars is still to scale: 3,700 is closer to 4,200 than to 2,800.
  // (Unless two of them are so close that their bars would be slivers anyway: then they
  // share bins as any other numbers do.)
  const few = span.distinct();
  if (few && few.length > 1 && few.length <= numBins) {
    let gap = Infinity;
    for (let i = 1; i < few.length; i++) gap = Math.min(gap, few[i] - few[i - 1]);
    if (gap >= (max - min) / numBins) {
      const index = new Map(few.map((value, i) => [value, i]));
      return {
        bins: few.map((value) => bin(value - gap / 2, value + gap / 2)),
        indexOf: (value) => index.get(value) ?? 0,
      };
    }
  }

  if (step > 0) {
    const pointOf = (value: number) => Math.round((value - min) / step);
    const points = pointOf(max) + 1;
    const perBin = Math.ceil(points / numBins);
    const count = Math.floor(points / perBin);
    const edge = (i: number) => min + ((i < count ? i * perBin : points) - 0.5) * step;
    return {
      bins: Array.from({ length: count }, (_, i) => bin(edge(i), edge(i + 1))),
      indexOf: (value) => Math.min(count - 1, Math.floor(pointOf(value) / perBin)),
    };
  }

  const width = (max - min) / numBins;
  const edge = (i: number) => (i < numBins ? min + i * width : max);
  return {
    bins: Array.from({ length: numBins }, (_, i) => bin(edge(i), edge(i + 1))),
    indexOf: (value) => Math.min(numBins - 1, Math.floor((value - min) / width)),
  };
}

/** Numbers on a grid with more points than this are binned like any others: it would make no visible difference. */
const MAX_GRID_POINTS = 10_000;

/** Up to how many different numbers a Span keeps track of them (more than a histogram has bins). */
const FEW_NUMBERS = 64;

/** What some numbers span, and the grid they lie on, if they lie on one. */
class Span {
  min = Infinity;
  max = -Infinity;
  /** True as long as every number has been a whole number. */
  whole = true;
  /**
   * How far apart the points of the grid are: the largest step that all the numbers so
   * far are a whole number of steps apart by. 0 when they aren't on a grid, and until
   * there are two different numbers to tell by.
   */
  step = 0;
  /** One of the numbers, which the others' distances are measured from. */
  private origin: number | null = null;
  private onGrid = true;
  /** The different numbers, as long as there are only a few. */
  private few: Set<number> | null = new Set();

  /** The different numbers in order, if there are no more than FEW_NUMBERS of them. */
  distinct(): number[] | null {
    return this.few && [...this.few].sort((a, b) => a - b);
  }

  add(value: number) {
    if (this.few && !this.few.has(value)) {
      this.few.add(value);
      if (this.few.size > FEW_NUMBERS) this.few = null;
    }
    if (value < this.min) this.min = value;
    if (value > this.max) this.max = value;
    if (this.whole && !Number.isInteger(value)) this.whole = false;
    if (!this.onGrid) return;
    if (this.origin === null) {
      this.origin = value;
      return;
    }
    // Whole numbers are exact. Anything else may be off by floating point's rounding
    // (3 * 0.1 is not quite 0.3), so a remainder as small as that counts as none.
    const exact = Number.isInteger(value) && Number.isInteger(this.origin) && Number.isInteger(this.step);
    const noise = exact ? 0 : 1e-10 * Math.max(Math.abs(value), Math.abs(this.origin));
    this.step = commonStep(this.step, Math.abs(value - this.origin), noise);
    // (the points only get more numerous from here, so there is no need to look further)
    if (this.step > 0 && (this.max - this.min) / this.step >= MAX_GRID_POINTS) {
      this.onGrid = false;
      this.step = 0;
    }
  }
}

/**
 * The largest step that `a` and `b` are both a whole number of: 10 for 20 and 50, 0.1
 * for 0.3 and 0.5. (Euclid's algorithm, with remainders below `noise` taken for 0.)
 */
function commonStep(a: number, b: number, noise: number): number {
  while (b > noise) [a, b] = [b, a % b];
  return a;
}

class Accumulator {
  count = 0;
  min = Infinity;
  max = -Infinity;
  /**
   * The sums are of each value's distance from the first one, not of the values
   * themselves: for numbers like 1,000,000,000 ± 1 the squares of the values are too
   * large for what tells them apart to survive in a sum.
   */
  private first = 0;
  private sum = 0;
  private sumOfSquares = 0;

  add(value: number) {
    if (this.count === 0) this.first = value;
    const distance = value - this.first;
    this.count++;
    this.sum += distance;
    this.sumOfSquares += distance * distance;
    if (value < this.min) this.min = value;
    if (value > this.max) this.max = value;
  }

  summary(): NumberSummary | null {
    if (this.count === 0) return null;
    const avg = this.sum / this.count;
    const variance = Math.max(0, this.sumOfSquares / this.count - avg * avg);
    return { count: this.count, avg: this.first + avg, min: this.min, max: this.max, stdev: Math.sqrt(variance) };
  }
}

/** What to show in each cell of a table: for numbers, an average and so on; for true/false, how often it is true. */
export type Aggregation = 'avg' | 'sum' | 'count' | 'min' | 'max' | 'true';

export interface PivotCell {
  /** Scenarios in this cell of the table, and how many matching scenarios fall in it. */
  scenarios: number;
  passing: number;
  /**
   * True when the aggregates below are of the matching scenarios only: while filtering,
   * for a cell that has some. (One that has none keeps those of all its scenarios, shown
   * as out of play.)
   */
  matched: boolean;
  /** Aggregates over the numeric values of those scenarios. */
  count: number;
  sum: number;
  min: number;
  max: number;
  /** Of those scenarios, in how many the value is true or false, and in how many true. */
  booleans: number;
  trues: number;
}

export interface Pivot {
  xLabels: string[];
  /** A single unlabeled row when there is no second dimension. */
  yLabels: string[];
  /** A choice index for each column and each row, for filtering on what it stands for. */
  xChoices: number[];
  yChoices: number[];
  /** cells[y][x] */
  cells: PivotCell[][];
  /** What the cell's values are, which decides what a table of them can show. */
  kind: 'number' | 'boolean' | 'other';
}

/** The ambs a cell depends on that can serve as the axes of a table. */
export function tableDimensions(run: Run, info: CellInfo): AmbInfo[] {
  return info.deps
    .map((id) => run.compiled.ambsById.get(id)!)
    .filter((amb) => amb && isChoice(amb.spec));
}

/** Breaks a cell's values down by the choices made in one or two ambs. */
export function pivot(view: View, addr: string, x: AmbInfo, y: AmbInfo | null): Pivot {
  const { all: run, matching, mask } = view;
  const separate = isFocused(view);
  const filtering = isFiltering(view);
  // (a value that is repeated in an amb, or weighted, gets one column, not several)
  const xOptions = options(x.spec);
  const yOptions = y ? options(y.spec) : null;
  const xSize = xOptions.first.length;
  const ySize = yOptions ? yOptions.first.length : 1;
  const blank = () => ({ count: 0, sum: 0, min: Infinity, max: -Infinity, booleans: 0, trues: 0 });
  type Tally = ReturnType<typeof blank>;
  const add = (t: Tally, value: unknown) => {
    if (typeof value === 'number') {
      t.count++;
      t.sum += value;
      if (value < t.min) t.min = value;
      if (value > t.max) t.max = value;
    } else if (typeof value === 'boolean') {
      t.booleans++;
      if (value) t.trues++;
    }
  };
  // Of every scenario in each cell of the table, and of the matching ones: a cell that has
  // matching scenarios shows what they come to (under a filter of "54 or more", the totals
  // of 54 or more), and one that has none what all of its scenarios do, out of play.
  const grid = <T,>(make: () => T) => Array.from({ length: ySize }, () => Array.from({ length: xSize }, make));
  const alls = grid(blank);
  const matchings = grid(blank);
  const scenarios = grid(() => 0);
  const passing = grid(() => 0);

  const column = run.columns[addr];
  const xs = run.columns[x.key];
  const ys = y ? run.columns[y.key] : null;
  for (let i = 0; i < run.n; i++) {
    const [r, c] = [ys ? yOptions!.slot[ys[i]] : 0, xOptions.slot[xs[i]]];
    scenarios[r][c]++;
    add(alls[r][c], column[i]);
    if (!separate && filtering && (!mask || mask[i])) {
      passing[r][c]++;
      add(matchings[r][c], column[i]);
    }
  }
  if (separate) {
    const [mcolumn, mxs] = [matching.columns[addr], matching.columns[x.key]];
    const mys = y ? matching.columns[y.key] : null;
    for (let i = 0; i < matching.n; i++) {
      if (mask && !mask[i]) continue;
      const [r, c] = [mys ? yOptions!.slot[mys[i]] : 0, xOptions.slot[mxs[i]]];
      passing[r][c]++;
      add(matchings[r][c], mcolumn[i]);
    }
  }
  const cells: PivotCell[][] = alls.map((row, r) =>
    row.map((all, c) => {
      const matched = filtering && passing[r][c] > 0;
      return {
        scenarios: scenarios[r][c],
        passing: filtering ? passing[r][c] : scenarios[r][c],
        matched,
        ...(matched ? matchings[r][c] : all),
      };
    }),
  );

  return {
    xLabels: xOptions.labels,
    yLabels: yOptions ? yOptions.labels : [''],
    xChoices: xOptions.first,
    yChoices: yOptions ? yOptions.first : [],
    cells,
    kind: cells.some((row) => row.some((cell) => cell.count > 0))
      ? 'number'
      : cells.some((row) => row.some((cell) => cell.booleans > 0))
        ? 'boolean'
        : 'other',
  };
}

export function aggregate(cell: PivotCell, aggregation: Aggregation): number | null {
  if (aggregation === 'count') return cell.matched ? cell.passing : cell.scenarios;
  if (aggregation === 'true') return cell.booleans === 0 ? null : cell.trues / cell.booleans;
  if (cell.count === 0) return null;
  switch (aggregation) {
    case 'avg':
      return cell.sum / cell.count;
    case 'sum':
      return cell.sum;
    case 'min':
      return cell.min;
    case 'max':
      return cell.max;
  }
}

/** True if the cell's values are ranges (like =A1:B5), which get charted as lines. */
export function isRangeValued(run: Run, addr: string): boolean {
  return run.n > 0 && isRange(run.columns[addr]?.[0]);
}

export interface Series {
  /** Which choices this line is for, like "car=500, apartment=2,800". */
  label: string;
  /** The choices themselves: [amb, index of the choice]. */
  choices: [AmbInfo, number][];
  points: [number, number][];
  /** Whether any scenario that draws this line satisfies the filters. */
  passing: boolean;
}

export interface LineChart {
  series: Series[];
  /** How many distinct lines there are (there may be more than are drawn). */
  total: number;
  /** The labels along the x axis when x isn't numeric (then x is an index into these). */
  categories: string[] | null;
  x: [number, number];
  y: [number, number];
}

/**
 * Lines for a range-valued cell: one per combination of the choices the cell depends on
 * (or, when it depends on a continuous distribution, one per sampled scenario). A range
 * with two columns is a list of (x, y) points; a single column or row is a list of ys.
 */
export function lineChart(view: View, info: CellInfo, maxSeries = 150): LineChart | null {
  const { all: run, matching, mask } = view;
  if (!run.columns[info.addr]) return null;
  const separate = isFocused(view);
  const deps = info.deps.map((id) => run.compiled.ambsById.get(id)!).filter(Boolean);
  const discrete = deps.every((dep) => isChoice(dep.spec));

  const categories = new Map<string, number>();
  let categorical: boolean | null = null;
  const toPoints = (range: RangeValue): [number, number][] => {
    const rows = range.length;
    const cols = rows > 0 ? range[0].length : 0;
    const pairs: [unknown, unknown][] =
      cols >= 2 && rows > 1
        ? range.map((row) => [row[0], row[1]])
        : (rows === 1 ? range[0] : range.map((row) => row[0])).map((y, i) => [i + 1, y]);
    const points: [number, number][] = [];
    for (const [x, y] of pairs) {
      if (typeof y !== 'number') continue;
      if (categorical === null) categorical = typeof x !== 'number';
      if (!categorical) {
        if (typeof x === 'number') points.push([x, y]);
        continue;
      }
      const label = printValue(x as RawValue);
      if (!categories.has(label)) categories.set(label, categories.size);
      points.push([categories.get(label)!, y]);
    }
    return points;
  };

  const byKey = new Map<string, Series | null>();
  const series: Series[] = [];
  /** Adds the lines of a sample; `counts` says whether its rows can make a line "passing". */
  const add = (sample: Sample, prefix: string, counts: (i: number) => boolean) => {
    const column = sample.columns[info.addr];
    const depColumns = deps.map((dep) => sample.columns[dep.key]);
    const depOptions = deps.map((dep) => options(dep.spec));
    for (let i = 0; i < sample.n; i++) {
      const value = column[i];
      if (!isRange(value)) continue;
      // (without discrete choices to go by, every scenario is a line of its own)
      // (choices of the same value, in an amb that repeats it, draw the same line)
      const key = discrete ? depColumns.map((choices, d) => depOptions[d].slot[choices[i]]).join(',') : prefix + i;
      let s = byKey.get(key);
      if (s === undefined) {
        s = null;
        if (series.length < maxSeries) {
          const choices = discrete ? deps.map((dep, d): [AmbInfo, number] => [dep, depColumns[d][i]]) : [];
          s = {
            label: choices
              .map(([dep, index]) => `${ambName(dep, run.compiled)}=${choiceLabel(dep.spec, index)}`)
              .join(', '),
            choices,
            points: toPoints(value),
            passing: false,
          };
          series.push(s);
        }
        byKey.set(key, s);
      }
      if (s && counts(i)) s.passing = true;
    }
  };

  if (separate) {
    // the lines that were sought out go first, so that they are sure to be drawn
    add(matching, 'm', (i) => !mask || mask[i] === 1);
    add(run, 'a', () => false);
  } else {
    add(run, 'a', (i) => !mask || mask[i] === 1);
  }

  const x: [number, number] = [Infinity, -Infinity];
  const y: [number, number] = [Infinity, -Infinity];
  for (const s of series) {
    for (const [px, py] of s.points) {
      x[0] = Math.min(x[0], px);
      x[1] = Math.max(x[1], px);
      y[0] = Math.min(y[0], py);
      y[1] = Math.max(y[1], py);
    }
  }
  if (x[0] === Infinity) return null;

  return {
    series,
    total: byKey.size,
    categories: categorical ? [...categories.keys()] : null,
    x,
    y,
  };
}
