// What people are shown of a piece of a sheet's work, in the Tasks package's pages: its
// title, and how far along it is.

import { describe, expect, test } from 'vitest';
import { examples } from '../src/examples';
import type { Filters } from '../src/model/analysis';
import { compileSheet } from '../src/model/compile';
import { blocksOf } from '../src/model/exact';
import { pieceTitle, searched } from '../src/model/piece-words';
import { cellsOf, countPiece, focusPiece, PieceWork, samplePiece } from '../src/model/pieces';
import { decodeFilters } from '../src/model/savedFilters';
import { BUDGET, sheet } from './sheet';

const filters = (saved: object): Filters => decodeFilters(saved);
const yes = (id: string) => filters({ [id]: { kind: 'values', keys: ['true'] } });

/** Eight dice and their total: 1,679,616 scenarios, counted in two blocks. */
const dice: Record<string, string> = { B1: 'total = SUM(A3:A10)', A2: 'High?', B2: '=total >= 44' };
for (let r = 3; r <= 10; r++) dice[`A${r}`] = '{1 to 6}';
const DICE = cellsOf(sheet(dice));

describe('a piece’s title', () => {
  test('a piece of sampling says how many scenarios it draws, and which lot of them it is', () => {
    const cells = cellsOf(sheet(BUDGET));
    expect(pieceTitle(samplePiece(cells, 0.5, 2, 8_333), 2)).toBe('Draw 8,333 scenarios at random (lot 3)');
    expect(pieceTitle(samplePiece(cells, 0.5, 2, 8_333))).toBe('Draw 8,333 scenarios at random');
  });

  test('a search names the question, as the filters do: the cell by its name or label, and what it keeps', () => {
    const poker = examples.find((e) => e.name === 'Poker hands')!;
    const cells = cellsOf(sheet(poker.cells, 60, 26));
    expect(pieceTitle(focusPiece(cells, yes('B19'), 0.5, 0, 2_000), 0)).toBe(
      'Search for 2,000 scenarios where Straight flush? is true (island 1)',
    );
    // a named cell, a range, and a cell with nothing to call it but where it is
    const budget = cellsOf(sheet({ ...BUDGET, C9: '{1, 2, 3, 4, 5}' }));
    const two = filters({ B7: { kind: 'range', min: 3_000, max: 4_000 }, C9: { kind: 'values', keys: ['n1', 'n2', 'n5'] } });
    expect(pieceTitle(focusPiece(budget, two, 0.5, 4, 500), 4)).toBe(
      'Search for 500 scenarios where total is 3,000 to 4,000 and C9 is 1, 2 or 5 (island 5)',
    );
    const many = filters({ C9: { kind: 'values', keys: ['n1', 'n2', 'n3', 'n5'] }, B8: { kind: 'values', keys: ['false'] } });
    expect(pieceTitle(focusPiece(budget, many, 0.5, 0, 500))).toBe(
      'Search for 500 scenarios where Can afford? is false and C9 is 1, 2 or 2 others',
    );
  });

  test('a count says which of the scenarios it checks, in order, and the question', () => {
    const blocks = blocksOf(compileSheet(DICE));
    expect(blocks.length).toBe(2);
    expect(pieceTitle(countPiece(DICE, yes('B2'), blocks[0]))).toBe('Count scenarios 1–839,808 where High? is true');
    expect(pieceTitle(countPiece(DICE, yes('B2'), blocks[1]))).toBe('Count scenarios 839,809–1,679,616 where High? is true');
    // (a pattern that is not a run of scenarios in order says only how many)
    const spread = countPiece(DICE, yes('B2'), ['*', [0, 1]]);
    expect(pieceTitle(spread)).toBe('Count 279,936 scenarios where High? is true');
  });

  test('a title never names the sheet, and is kept to a line', () => {
    const long = 'x'.repeat(20);
    const cells = cellsOf(sheet({ A1: long + ' 1', B1: '{1, 2}', A2: long + ' 2', B2: '{1, 2}', A3: long + ' 3', B3: '{1, 2}' }));
    const all = filters(Object.fromEntries(['B1', 'B2', 'B3'].map((id) => [id, { kind: 'values', keys: ['n1'] }])));
    const title = pieceTitle(focusPiece(cells, all, 0.5, 0, 2_000), 0);
    expect(title).toBe(`Search for 2,000 scenarios where ${long} 1 is 1 and 2 more (island 1)`);
    expect(title.length).toBeLessThanOrEqual(90);
  });
});

describe('how far along a piece is', () => {
  test('a piece of sampling, or a count, says how many it has drawn or checked, of how many', () => {
    const sample = new PieceWork(samplePiece(cellsOf(sheet({ A1: '=normal(10, 2)' })), 0.5, 0, 20_000));
    expect(sample.progress).toEqual({ fraction: 0, says: 'Drew 0 of 20,000 scenarios' });
    const count = new PieceWork(countPiece(DICE, yes('B2'), blocksOf(compileSheet(DICE))[0]));
    count.advance(5);
    const { fraction, says } = count.progress;
    expect(fraction).toBeGreaterThan(0);
    expect(fraction).toBeLessThan(1);
    expect(says).toMatch(/^Checked [\d,]+ of 839,808 scenarios$/);
    count.advance();
    expect(count.progress).toEqual({ fraction: 1, says: 'Checked 839,808 of 839,808 scenarios' });
  });

  test('a search says which step of finding its way it is at, with no fraction (none can be told), and then how many it has found', () => {
    const at = { levels: 12, distance: 3.14159, evaluations: 40_000, n: 0, target: 2_000, done: false };
    expect(searched({ ...at, phase: 'searching' })).toEqual({ says: 'Homing in on matches: step 12, 3.1 away' });
    expect(searched({ ...at, phase: 'searching', levels: 0, distance: Infinity })).toEqual({
      says: 'Homing in on matches: 40,000 scenarios tried',
    });
    expect(searched({ ...at, phase: 'sampling', n: 340 })).toEqual({ fraction: 0.17, says: 'Found 340 of 2,000 matching scenarios' });
    expect(searched({ ...at, phase: 'failed', done: true })).toEqual({ fraction: 1, says: 'No matching scenarios found (40,000 tried)' });
  });

  test('a piece of a real search goes from finding its way to finding scenarios', () => {
    const cells = cellsOf(sheet(dice));
    const work = new PieceWork(focusPiece(cells, filters({ B1: { kind: 'range', min: 46, max: 48 } }), 0.5, 0, 200));
    const seen: { fraction?: number; says: string }[] = [];
    while (!work.done) {
      work.advance(5);
      seen.push(work.progress);
    }
    expect(seen.some((p) => p.says.startsWith('Homing in') && p.fraction === undefined)).toBe(true);
    expect(seen.at(-1)).toEqual({ fraction: 1, says: 'Found 200 of 200 matching scenarios' });
  });
});
