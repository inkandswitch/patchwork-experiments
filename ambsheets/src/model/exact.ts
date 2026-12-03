// Counting exactly how many scenarios satisfy the filters, by checking every one.
//
// This is a second opinion for sampled results. When a sheet is being sampled but has
// few enough scenarios to enumerate (it was sampled because that was asked for, or
// because enumerating looked too slow to do on every edit), the true share of scenarios
// that match the filters can still be worked out in the background, and shown next to
// the estimate.
//
// The scenarios are counted a block at a time. A block is a pattern (patterns.ts): a
// line that says which scenarios are meant. What a block's count comes to depends on
// nothing but the sheet, the filters and the block, so anyone can work it out (as a
// piece: pieces.ts), and a block that was counted somewhere else is added to the count
// here (add), which then has that block not to do. Here the blocks are gone through from
// the first. Help is asked for from the last (ui/state.ts), and the two meet in between.

import { passes, type Filter, type Filters } from './analysis';
import { engineWithin, type CompiledSheet, type Scenario } from './compile';
import { cut, patternSize, type Pattern } from './patterns';

export interface ExactCount {
  /** The filters that were counted. */
  filters: Filters;
  /** How many scenarios there are, how many have been checked, and how many of those match. */
  cardinality: number;
  checked: number;
  matching: number;
  /** How many of those checked were checked somewhere else (see ExactEvaluation.add). */
  helped: number;
  done: boolean;
}

/** What a count of some scenarios came to. */
export interface Tally {
  checked: number;
  matching: number;
}

/**
 * How many scenarios a block has, at most: a second or so of counting. (It is the size of
 * what is asked of someone else, so it should be worth the asking. Nothing is carried
 * back but two numbers, so that is all that bounds it from below.)
 */
export const BLOCK = 1_000_000;

/** The blocks a sheet's scenarios are counted in: the same for everyone who has the sheet. */
export const blocksOf = (compiled: CompiledSheet): Pattern[] => cut(compiled, BLOCK);

/**
 * How many scenarios one machine (or core) is asked to count, at most: ten seconds or so
 * of it. This is more than an evaluation will visit (run.ts), because a count keeps
 * nothing of a scenario, and works out only the cells that the filters are on.
 */
export const MOST_EACH = 10_000_000;

/** True if every scenario of the sheet can be visited, by `hands` machines (or cores) between them. */
export const canCountExactly = (compiled: CompiledSheet, hands = 1) =>
  compiled.engine !== null && !compiled.continuous && compiled.cardinality <= MOST_EACH * hands;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * A count in progress: call advance() until it is done. It counts the scenarios of
 * `blocks`: all of the sheet's, unless told otherwise (a piece counts one block).
 */
export class ExactEvaluation {
  readonly count: ExactCount;
  private readonly checks: [string, Filter][];
  private readonly blocks: Pattern[] = [];
  /** Which blocks have been counted, here or elsewhere. */
  private readonly counted: boolean[] = [];
  /** The block that is being counted here: which, its scenarios that are left, and its tally so far. */
  private at: ({ block: number; scenarios: Iterator<Scenario> } & Tally) | null = null;

  constructor(
    private readonly compiled: CompiledSheet,
    filters: Filters,
    blocks?: Pattern[],
  ) {
    this.checks = [...filters].filter(([id]) => compiled.subjectsById.has(id));
    // a filter on a cell with a single value passes in every scenario or in none
    const impossible = [...filters].some(([id, filter]) => {
      const cell = compiled.cells.get(id);
      return cell?.kind === 'const' && !passes(filter, cell.value);
    });
    const countable = compiled.engine !== null && !compiled.continuous && !impossible;
    if (countable) this.blocks = blocks ?? blocksOf(compiled);
    this.counted = this.blocks.map(() => false);
    const cardinality = blocks ? this.blocks.reduce((n, block) => n + patternSize(compiled, block), 0) : compiled.cardinality;
    this.count = { filters, cardinality, checked: countable ? 0 : cardinality, matching: 0, helped: 0, done: !countable };
  }

  advance(budgetMs = Infinity): void {
    const { count, checks, counted } = this;
    const start = now();
    while (!count.done) {
      const at = (this.at ??= this.begin(counted.indexOf(false)));
      for (let i = 0; i < 64; i++) {
        const { done, value: scenario } = at.scenarios.next();
        if (done) {
          counted[at.block] = true;
          this.at = null;
          count.done = !counted.includes(false);
          break;
        }
        at.checked++;
        count.checked++;
        if (checks.every(([id, filter]) => passes(filter, scenario[id]))) {
          at.matching++;
          count.matching++;
        }
      }
      if (now() - start >= budgetMs) break;
    }
  }

  private begin(block: number): NonNullable<ExactEvaluation['at']> {
    // (only the cells that the filters are on get worked out, and what they read)
    const scenarios = engineWithin(this.compiled, this.blocks[block]).scenarios();
    return { block, scenarios, checked: 0, matching: 0 };
  }

  /**
   * Adds what the count of a block came to somewhere else, which is then not counted
   * here. (If it has been counted already, there is nothing to add. If it was being
   * counted here, that much was counted for nothing.)
   */
  add(block: number, tally: Tally): void {
    const { count, counted, at } = this;
    if (count.done || counted[block] !== false) return;
    counted[block] = true;
    if (at?.block === block) {
      count.checked -= at.checked;
      count.matching -= at.matching;
      this.at = null;
    }
    count.checked += tally.checked;
    count.matching += tally.matching;
    count.helped += tally.checked;
    count.done = !counted.includes(false);
  }
}

/** Counts in one go. (The UI uses an ExactCounter instead, to stay responsive.) */
export function countExactly(compiled: CompiledSheet, filters: Filters): ExactCount {
  const evaluation = new ExactEvaluation(compiled, filters);
  evaluation.advance();
  return evaluation.count;
}

const SLICE_MS = 8;
const PUBLISH_EVERY_MS = 200;

/** Runs an ExactEvaluation in slices, publishing progress to `onUpdate`. */
export class ExactCounter {
  private evaluation: ExactEvaluation | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastPublished = 0;

  constructor(private readonly onUpdate: (count: ExactCount) => void) {}

  start(compiled: CompiledSheet, filters: Filters): void {
    this.stop();
    this.evaluation = new ExactEvaluation(compiled, filters);
    this.lastPublished = now();
    this.timer = setTimeout(this.step, 0);
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.evaluation = null;
  }

  /** A block that was counted somewhere else, for the count that is going on (see ExactEvaluation.add). */
  add(block: number, tally: Tally): void {
    this.evaluation?.add(block, tally);
  }

  private step = (): void => {
    this.timer = null;
    const evaluation = this.evaluation;
    if (!evaluation) return;
    evaluation.advance(SLICE_MS);
    const { count } = evaluation;
    if (count.done || now() - this.lastPublished >= PUBLISH_EVERY_MS) {
      this.lastPublished = now();
      this.onUpdate({ ...count });
    }
    if (!count.done) this.timer = setTimeout(this.step, 4);
  };
}
