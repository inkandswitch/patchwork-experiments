// Patterns: a great many scenarios, said in one line.
//
// A sheet's scenarios are the combinations of its ambs' choices. A pattern picks some of
// them out by saying, for each amb (in sheet order), which of its choices are meant:
//
//   '*'      any of them
//   [2, 5]   the ones at 2, 3 and 4 in the amb's list (so [2, 3] is the one at 2, alone)
//
// In a sheet whose ambs are {1, 3, 5, 7}, {"church", "beach"} and {true, false}, the
// pattern [[0, 3], [0, 1], '*'] reads "1 to 5, church, anything": six scenarios. A range
// is of places in the amb's list, not of its values, which need not be numbers.
//
// This is how work on every scenario of a sheet is described to someone else (see
// pieces.ts): not by listing scenarios, but by a pattern that they all fit. Whoever has
// the sheet can visit the scenarios of a pattern, and nobody has to send them.
//
// Only an amb whose possibilities are numbered can be pinned down like this: a choice
// among known things, or a combination (whose ways of choosing are numbered in order, so
// [0, 1000] is its first thousand hands). The orders of a permutation are always '*'.

import { ambSize, isNumbered, type CompiledSheet } from './compile';

export type Pattern = ('*' | [from: number, to: number])[];

/** How many scenarios fit a pattern. */
export const patternSize = (compiled: CompiledSheet, pattern: Pattern): number =>
  compiled.ambs.reduce((n, amb, i) => {
    const only = pattern[i] ?? '*';
    return n * (only === '*' ? ambSize(amb.spec) : only[1] - only[0]);
  }, 1);

/**
 * Cuts all the scenarios of a sheet into patterns ("blocks") of at most `most` scenarios
 * each, where that can be done: every scenario fits exactly one of them. The blocks
 * depend on nothing but the sheet, so everyone who has it cuts it the same way.
 *
 * Ambs are pinned down one after another, in sheet order, until what is left free is
 * small enough. The last one to be pinned is given ranges, as wide as fit and as even as
 * they come; the ones before it, single choices. (For a sheet that has finitely many
 * scenarios, and few enough of them to want to visit: the number of blocks is about the
 * number of scenarios over `most`.)
 */
export function cut(compiled: CompiledSheet, most: number): Pattern[] {
  let blocks: Pattern[] = [compiled.ambs.map(() => '*')];
  let free = compiled.cardinality;
  for (let i = 0; i < compiled.ambs.length && free > most && Number.isFinite(free); i++) {
    const { spec } = compiled.ambs[i];
    if (!isNumbered(spec)) continue;
    const size = ambSize(spec);
    free /= size;
    const ranges = Math.ceil(size / Math.max(1, Math.floor(most / free)));
    const edge = (r: number) => Math.round((r * size) / ranges);
    blocks = blocks.flatMap((block) =>
      Array.from({ length: ranges }, (_, r): Pattern => block.map((only, j) => (j === i ? [edge(r), edge(r + 1)] : only))),
    );
  }
  return blocks;
}
