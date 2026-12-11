// Patterns: one line that stands for many scenarios, and what is done with them. A
// sheet's scenarios are cut into blocks, the blocks are counted apart, and the counts add
// up to what one count of everything comes to. (How blocks get asked for is in
// share.test.ts.)

import { describe, expect, test } from 'vitest';
import { valueKey, type RawValue } from '../src/lang/values';
import type { Filter, Filters } from '../src/model/analysis';
import { compileSheet, engineWithin } from '../src/model/compile';
import { BLOCK, ExactEvaluation, MOST_EACH, blocksOf, canCountExactly, countExactly, type ExactCount } from '../src/model/exact';
import { cut, patternSize, type Pattern } from '../src/model/patterns';
import pieceTask from '../src/model/piece-task';
import { cellsOf, countPiece, pieceName, workOut } from '../src/model/pieces';
import { EvaluationServer, RemoteEvaluator } from '../src/model/remote';
import { DEFAULT_SETTINGS } from '../src/model/run';
import { sheet } from './sheet';

const only = (...vs: RawValue[]): Filter => ({ kind: 'values', keys: new Set(vs.map(valueKey)) });

/** A wedding: a size, a place, and whether there is a band. */
const WEDDING = sheet({
  A1: 'guests = {1, 3, 5, 7}',
  A2: 'place = {"church", "beach"}',
  A3: 'band = {true, false}',
  A4: '=guests * IF(place = "church", 10, 20) + IF(band, 100, 0)',
});
const dice = (n: number, more: Record<string, string> = {}) =>
  sheet({ ...Object.fromEntries(Array.from({ length: n }, (_, i) => ['A' + (i + 1), '{1 to 6}'])), ...more });

/** Every scenario that fits a pattern, as the choices its ambs made. */
function scenarios(data: unknown, pattern: Pattern): string[] {
  const compiled = compileSheet(data);
  const keys = compiled.ambs.map((amb) => amb.key);
  return [...engineWithin(compiled, pattern).sampler({ preferExhaustive: true })].map((scenario) =>
    keys.map((key) => scenario[key]).join(','),
  );
}

describe('a pattern', () => {
  test('stands for the scenarios that fit it: a range of an amb’s choices, or any of them', () => {
    const compiled = compileSheet(WEDDING);
    // "1 to 5, church, anything": three sizes, one place, band or no band
    const pattern: Pattern = [[0, 3], [0, 1], '*'];
    expect(patternSize(compiled, pattern)).toBe(6);
    expect(scenarios(WEDDING, pattern)).toEqual(['0,0,0', '0,0,1', '1,0,0', '1,0,1', '2,0,0', '2,0,1']);
    // and every formula is worked out in them as it is in any scenario
    const totals = [...engineWithin(compiled, pattern).sampler({ preferExhaustive: true })].map((s) => s.A4);
    expect(totals).toEqual([110, 10, 130, 30, 150, 50]);
    // all stars is every scenario
    expect(patternSize(compiled, ['*', '*', '*'])).toBe(compiled.cardinality);
    expect(scenarios(WEDDING, ['*', '*', '*'])).toHaveLength(16);
  });

  test('a sheet is cut into blocks that between them have every scenario once, none bigger than asked', () => {
    for (const [data, most] of [
      [WEDDING, 3],
      [WEDDING, 5],
      [WEDDING, 16],
      [WEDDING, 1],
      [dice(5), 100],
      [dice(5), 1_000],
    ] as const) {
      const compiled = compileSheet(data);
      const blocks = cut(compiled, most);
      for (const block of blocks) expect(patternSize(compiled, block)).toBeLessThanOrEqual(most);
      const all = blocks.flatMap((block) => scenarios(data, block));
      expect(all).toHaveLength(compiled.cardinality);
      expect(new Set(all).size).toBe(compiled.cardinality);
    }
    // few enough scenarios are one block
    expect(cut(compileSheet(WEDDING), 16)).toEqual([['*', '*', '*']]);
    // 7,776 scenarios in blocks of at most 1,000: the first die is pinned, and the second cut in two
    expect(cut(compileSheet(dice(5)), 1_000)).toHaveLength(12);
    expect(cut(compileSheet(dice(5)), 1_000)[1]).toEqual([[0, 1], [3, 6], '*', '*', '*']);
  });

  test('the ranges of the amb that is cut are as even as they come', () => {
    // ten choices, of which four fit in a block: three ranges, of 3, 4 and 3 (not 4, 4 and 2)
    const compiled = compileSheet(sheet({ A1: '{1 to 10}', A2: '{1 to 5}' }));
    expect(cut(compiled, 20).map((block) => block[0])).toEqual([[0, 3], [3, 7], [7, 10]]);
  });

  test('the orders of a permutation are not cut: only choices are', () => {
    const compiled = compileSheet(sheet({ A1: '=permutation(1, 2, 3, 4)', A2: '{1 to 6}', A3: '=INDEX(A1, 1) + A2' }));
    const blocks = cut(compiled, 30);
    expect(blocks).toEqual([['*', [0, 1]], ['*', [1, 2]], ['*', [2, 3]], ['*', [3, 4]], ['*', [4, 5]], ['*', [5, 6]]]);
    expect(blocks.flatMap((block) => scenarios(sheet({ A1: '=permutation(1, 2, 3, 4)', A2: '{1 to 6}' }), block))).toHaveLength(144);
  });
});

describe('combinations are cut into runs of their ways of choosing', () => {
  const data = sheet({ A1: '=combination(3, 1, 2, 3, 4, 5, 6, 7)', A2: '{1, 2}', A3: '=SUM(A1) * A2' });

  test('every way of choosing is in exactly one block', () => {
    const compiled = compileSheet(data);
    expect(compiled.cardinality).toBe(35 * 2);
    const blocks = cut(compiled, 10);
    expect(blocks.length).toBeGreaterThan(3);
    expect(blocks.every((block) => patternSize(compiled, block) <= 10)).toBe(true);
    const all = blocks.flatMap((block) => scenarios(data, block));
    expect(all).toHaveLength(70);
    expect(new Set(all).size).toBe(70);
  });

  test('and their counts add up to the count of everything', () => {
    const compiled = compileSheet(data);
    const filters: Filters = new Map([['A3', { kind: 'range', min: 30, max: 40 }]]);
    const whole = countExactly(compiled, filters);
    const pieces = cut(compiled, 7).map((block) => new ExactEvaluation(compiled, filters, [block]));
    for (const piece of pieces) piece.advance();
    expect(pieces.reduce((sum, piece) => sum + piece.count.matching, 0)).toBe(whole.matching);
    expect(whole.matching).toBeGreaterThan(0);
  });

  test('a run of them can be drawn from at random, too', () => {
    const compiled = compileSheet(data);
    const [, second] = cut(compiled, 10);
    const engine = engineWithin(compiled, second);
    const inRun = new Set(scenarios(data, second));
    const sampler = engine.sampler({ preferExhaustive: false, randomSeed: 0.5 });
    for (let i = 0; i < 50; i++) {
      const scenario = sampler.next().value as Record<string, any>;
      expect(inRun.has(compiled.ambs.map((amb) => scenario[amb.key]).join(','))).toBe(true);
    }
  });
});

describe('counting in blocks', () => {
  // seven dice: 279,936 scenarios, of which 8 total 41 or more. (A sheet's own blocks are
  // of up to a million scenarios, so this one would be a single block: it is cut in two.)
  const data = dice(7, { B1: 'total = SUM(A1:A7)', B2: '=total >= 41' });
  const filters: Filters = new Map([['B2', only(true)]]);
  const halves = (compiled: ReturnType<typeof compileSheet>) => cut(compiled, 150_000);

  test('the counts of the blocks add up to the count of everything', () => {
    const compiled = compileSheet(data);
    const blocks = halves(compiled);
    expect(blocks.length).toBeGreaterThan(1);
    const whole = countExactly(compiled, filters);
    expect(whole).toMatchObject({ cardinality: 6 ** 7, checked: 6 ** 7, matching: 8, helped: 0, done: true });
    const parts = blocks.map((block) => workOut(countPiece(cellsOf(data), filters, block)));
    expect(parts.reduce((n, part) => n + part.n, 0)).toBe(6 ** 7);
    expect(parts.reduce((n, part) => n + part.matching!, 0)).toBe(8);
    expect(parts.every((part) => Object.keys(part.rows).length === 0)).toBe(true);
  });

  test('a block that was counted elsewhere is not counted here, and one that was already counted is not added', () => {
    const compiled = compileSheet(data);
    const blocks = halves(compiled);
    const last = blocks.length - 1;
    const tally = (block: number) => {
      const found = workOut(countPiece(cellsOf(data), filters, blocks[block]));
      return { checked: found.n, matching: found.matching! };
    };
    const evaluation = new ExactEvaluation(compiled, filters, halves(compiled));
    evaluation.advance(1); // (somewhere in the first block)
    const before = evaluation.count.checked;
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThan(patternSize(compiled, blocks[0]));

    evaluation.add(last, tally(last));
    expect(evaluation.count).toMatchObject({ checked: before + tally(last).checked, helped: tally(last).checked, done: false });
    evaluation.add(last, tally(last)); // (again: nothing)
    expect(evaluation.count.helped).toBe(tally(last).checked);

    // the block that is being counted here arrives: what was counted of it here is let go of
    evaluation.add(0, tally(0));
    expect(evaluation.count.checked).toBe(tally(0).checked + tally(last).checked);

    evaluation.advance();
    expect(evaluation.count).toMatchObject({ checked: 6 ** 7, matching: 8, done: true });
    expect(evaluation.count.helped).toBe(tally(0).checked + tally(last).checked);
    evaluation.add(1, tally(1)); // (too late: nothing)
    expect(evaluation.count.checked).toBe(6 ** 7);
  });

  test('a count can be finished by the blocks that arrive', () => {
    const compiled = compileSheet(data);
    const evaluation = new ExactEvaluation(compiled, filters, halves(compiled));
    halves(compiled).forEach((block, i) => {
      const found = workOut(countPiece(cellsOf(data), filters, block));
      evaluation.add(i, { checked: found.n, matching: found.matching! });
    });
    expect(evaluation.count).toMatchObject({ checked: 6 ** 7, matching: 8, helped: 6 ** 7, done: true });
  });

  test('more hands can count more scenarios', () => {
    const big = { cardinality: MOST_EACH * 3, continuous: false, engine: {} } as any;
    expect(canCountExactly(big)).toBe(false);
    expect(canCountExactly(big, 2)).toBe(false);
    expect(canCountExactly(big, 3)).toBe(true);
    expect(BLOCK).toBeLessThan(MOST_EACH);
  });

  test('as a piece: it is named for its pattern, and as a task its result is two numbers and no document', async () => {
    const [a, b] = halves(compileSheet(data)).map((block) => countPiece(cellsOf(data), filters, block));
    expect(pieceName(a, 'code')).toBe(pieceName(structuredClone(a), 'code'));
    expect(pieceName(a, 'code')).not.toBe(pieceName(b, 'code'));
    const progress: { fraction?: number; says?: string }[] = [];
    const result = await pieceTask(a, {
      signal: new AbortController().signal,
      progressReports: true,
      progress: (value) => progress.push(value as { fraction?: number; says?: string }),
      repo: {
        create() {
          throw new Error('a count has no scenarios to carry');
        },
      },
    });
    expect(result).toEqual({ n: workOut(a).n, matching: workOut(a).matching });
    expect(progress.at(-1)?.fraction).toBe(1);
    expect(progress.at(-1)?.says).toMatch(/^Checked [\d,]+ of [\d,]+ scenarios$/);
  });

  test('in a worker: blocks that arrive are added, and a count that they finish says that it is done', async () => {
    const counts: ExactCount[] = [];
    let wake: () => void = () => {};
    const server: EvaluationServer = new EvaluationServer((message) => client.receive(structuredClone(message)));
    const client: RemoteEvaluator = new RemoteEvaluator(
      (message) => setTimeout(() => server.receive(structuredClone(message)), 0),
      { onRun() {}, onFocus() {}, onExact: (count) => (counts.push(count), wake()) },
    );
    const until = (condition: () => boolean) =>
      new Promise<void>((resolve) => {
        const check = () => (condition() ? resolve() : (wake = check));
        check();
      });
    // (eight dice: 1,679,616 scenarios, which is two blocks as a sheet's own are cut. 9 total 47 or more)
    const data = dice(8, { B1: 'total = SUM(A1:A8)', B2: '=total >= 47' });
    const compiled = compileSheet(data);
    expect(blocksOf(compiled).length).toBe(2);
    client.setSheet(compiled, data, DEFAULT_SETTINGS, false);
    client.exact(filters);
    await until(() => counts.length > 0);
    expect(counts.at(-1)!.done).toBe(false);
    blocksOf(compiled).forEach((block, i) => {
      const found = workOut(countPiece(cellsOf(data), filters, block));
      client.addToExact(i, { checked: found.n, matching: found.matching! });
    });
    await until(() => counts.at(-1)?.done === true);
    server.dispose();
    expect(counts.at(-1)).toMatchObject({ checked: 6 ** 8, matching: 9, done: true, filters });
    expect(counts.at(-1)!.helped).toBeGreaterThan(0);
  });
});
