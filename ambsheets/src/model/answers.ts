// Answers that are kept, so that nobody has to work them out twice.
//
// Counting exactly how many scenarios match the filters can keep several machines busy
// for a while (exact.ts), and what it comes to is two numbers. So those are kept in the
// document. Whoever looks at the same filters again has the answer at once, and so has
// everyone else who has the sheet open, whichever machine did the counting.
//
// What is kept is small on purpose, and stays small:
//
//   - Answers only, never scenarios. A sample of a sheet is megabytes; a count is two
//     numbers under a short name.
//   - Only about the sheet as it is. Answers are filed under a name for the sheet's
//     scenarios (its model: compile.ts), so that a label or a note typed since doesn't
//     lose them, and the first answer about a sheet whose scenarios have changed
//     replaces all the answers about the one before.
//   - No more than MOST of them.
//   - Only what took real work: a count that is done in a moment is done again.
//
// An Automerge document remembers everything that was ever written to it, so what
// matters is how much gets written over the document's life, not only how much is in it
// at a time. An answer is written once, when a long count comes to its end: about a
// hundred bytes, a few times in a sitting.

import type { Filters } from './analysis';
import { BLOCK, type ExactCount } from './exact';
import { fingerprint } from './pieces';
import { filtersSignature } from './savedFilters';

export interface SavedAnswers {
  /** A name for the sheet that these are answers about (see sheetName). */
  sheet: string;
  /** How many scenarios satisfy some filters, by a name for the filters: how many do, of how many. */
  exact: Record<string, [matching: number, cardinality: number]>;
}

const MOST = 16;
/** (Counted in: answers that were worked out in a way that has since changed are not found.) */
const VERSION = 2;

/**
 * A name for a sheet that is the same for the same scenarios, and different for any
 * others: from its model (CompiledSheet.model).
 */
export const sheetName = (model: string) => fingerprint(JSON.stringify([VERSION, model]));

const filtersName = (filters: Filters) => fingerprint(filtersSignature(filters));

/** True for a count that took enough work to be worth keeping. */
export const worthKeeping = (count: ExactCount) =>
  count.done && count.checked === count.cardinality && count.cardinality > BLOCK;

/**
 * The count that is kept in `saved` (a document's answers, which could be anything) of
 * the scenarios of the sheet called `sheet` that satisfy `filters`, if there is one.
 * `cardinality` is how many scenarios the sheet has: an answer that disagrees is not one.
 */
export function keptCount(saved: unknown, sheet: string, filters: Filters, cardinality: number): ExactCount | null {
  const answers = saved as Partial<SavedAnswers> | null | undefined;
  if (answers?.sheet !== sheet || typeof answers.exact !== 'object' || answers.exact === null) return null;
  const answer: unknown = answers.exact[filtersName(filters)];
  if (!Array.isArray(answer)) return null;
  const [matching, of] = answer;
  if (!Number.isInteger(matching) || of !== cardinality || matching < 0 || matching > cardinality) return null;
  return { filters, cardinality, checked: cardinality, matching, helped: 0, done: true };
}

/** Keeps a count in a document, as an answer about the sheet called `sheet`. (To be called in a change.) */
export function keepCount(doc: { answers?: SavedAnswers }, sheet: string, count: ExactCount): void {
  if (doc.answers?.sheet !== sheet) doc.answers = { sheet, exact: {} };
  const { exact } = doc.answers!;
  const name = filtersName(count.filters);
  if (name in exact) return; // (someone else's machine got there first)
  const names = Object.keys(exact);
  if (names.length >= MOST) delete exact[names[0]];
  exact[name] = [count.matching, count.cardinality];
}
