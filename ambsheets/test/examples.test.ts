// The example sheets: each one works, and the ones that ask about something rare give
// the search for it something to climb.

import { describe, expect, test } from 'vitest';
import { examples } from '../src/examples';
import { isError, valueKey } from '../src/lang/values';
import { compileSheet } from '../src/model/compile';
import { findMatching } from '../src/model/focus';
import { evaluate } from '../src/model/run';
import { sheet } from './sheet';

const sheet_ = (cells: Record<string, string>) => sheet(cells, 4, 4);

const compiled = (name: string) => compileSheet(sheet(examples.find((e) => e.name === name)!.cells, 60, 12));
const sampled = (name: string, samples: number) =>
  evaluate(compiled(name), { mode: 'montecarlo', samples, seed: 0.5 });

describe('the examples', () => {
  test.each(examples.map((example) => example.name))('%s: no cell is an error, in the sheet or in a scenario', (name) => {
    const sheet = compiled(name);
    expect([...sheet.cells.values()].filter((cell) => isError(cell.value)).map((cell) => cell.addr)).toEqual([]);
    expect(sheet.varying.length).toBeGreaterThan(0);
    const run = sampled(name, 200);
    const wrong = Object.entries(run.columns).filter(([, values]) => values.some(isError));
    expect(wrong.map(([id]) => id)).toEqual([]);
  });

  test('Poker hands: the kinds of hand come up as often as they do at a table', () => {
    const n = 20_000;
    const hands = sampled('Poker hands', n).columns.B15 as string[];
    const share = (kind: string) => hands.filter((hand) => hand === kind).length / n;
    // (of the 2,598,960 hands: 1,302,540, 1,098,240, 123,552, 54,912, 10,200 and 5,108)
    expect(share('High card')).toBeCloseTo(0.5012, 1);
    expect(share('One pair')).toBeCloseTo(0.4226, 1);
    expect(share('Two pair')).toBeCloseTo(0.0475, 2);
    expect(share('Three of a kind')).toBeCloseTo(0.0211, 2);
    expect(share('Straight')).toBeCloseTo(0.0039, 2);
    expect(share('Flush')).toBeCloseTo(0.002, 2);
  });

  test('Poker hands: a hand is a straight flush just when it is no way from one', () => {
    const run = sampled('Poker hands', 5_000);
    const hands = run.columns.B15 as string[];
    (run.columns.B19 as boolean[]).forEach((is, i) => expect(is).toBe(hands[i] === 'Straight flush'));
    // an ace counts low too: the five lowest spades are one
    const low = compileSheet(
      sheet({ ...examples.find((e) => e.name === 'Poker hands')!.cells, B3: 'hand = H2:H6', H2: 'A♠', H6: '2♠' }, 60, 12),
    );
    expect(low.cells.get('B15')?.value).toBe('Straight flush');
    expect(low.cells.get('B18')?.value).toBe(0);
  });

  test('Poker hands: a hand is five cards in no particular order, so a hand is one scenario', () => {
    const poker = compiled('Poker hands');
    expect(poker.cardinality).toBe(2_598_960); // (52 choose 5, not the 52! orders of a deck)
    const run = sampled('Poker hands', 2_000);
    for (let i = 0; i < 100; i++) {
      const cards = ['B5', 'C5', 'D5', 'E5', 'F5'].map((addr) => run.columns[addr][i]);
      expect(new Set(cards).size).toBe(5);
    }
    // a search for straight flushes moves from hand to hand, so it turns up most of the 40
    const focus = findMatching(poker, new Map([['B19', { kind: 'values', keys: new Set(['true']) }]]), {
      target: 5_000,
      seed: 0.5,
    });
    const found = new Set((focus.columns.B3 as string[][][]).map((range) => range[0].join(' ')));
    expect(found.size).toBeGreaterThanOrEqual(30);
    expect(found.size).toBeLessThanOrEqual(40);
    expect(found.has('10♠ J♠ Q♠ K♠ A♠')).toBe(true);
  }, 60_000);

  test.each(examples.map((example) => example.name))('%s opens on a cell that varies, and is labelled', (name) => {
    const example = examples.find((e) => e.name === name)!;
    const cell = compiled(name).cells.get(example.opensAt);
    expect(cell?.kind).not.toBe('const');
    expect(cell?.name ?? cell?.caption).toBeTruthy();
  });

  test('a label is borrowed across a row of cells, but not past a named one', () => {
    const sheet = compileSheet(sheet_({ A1: 'Car', B1: 'car = {1, 2}', C1: '=car * 2', A2: 'Dice', B2: '{1 to 6}', C2: '{1 to 6}' }));
    expect(sheet.cells.get('C1')?.caption).toBeUndefined();
    expect(sheet.cells.get('C2')?.caption).toBe('Dice');
  });

  test('the ones that ask about something rare open with the question asked', () => {
    const asked = examples.filter((e) => e.filters).map((e) => [e.name, ...Object.keys(e.filters!)]);
    expect(asked).toEqual([
      ['Ten dice', 'B6'],
      ['Poker hands', 'B19'],
      ['Will the money last?', 'B6'],
      ['Kitchen renovation', 'D24'],
      ['Sudoku', 'B17'],
    ]);
    // (and each is asked of a cell that is true in some scenarios and false in others)
    for (const example of examples.filter((e) => e.filters)) {
      const [addr, filter] = Object.entries(example.filters!)[0];
      expect(filter).toEqual({ kind: 'values', keys: ['true'] });
      expect(compiled(example.name).subjectsById.get(addr)?.margin).toBeTruthy();
    }
  });

  test.each([
    ['Ten dice', 'B6'],
    ['Poker hands', 'B17'],
    ['Poker hands', 'B19'],
    ['Will the money last?', 'B6'],
    ['Kitchen renovation', 'D24'],
    ['Sudoku', 'B17'],
  ])('%s: the rare question in %s says how far a scenario is from a yes', (name, addr) => {
    const sheet = compiled(name);
    const margin = sheet.subjectsById.get(addr)?.margin;
    expect(margin).toBeTruthy();
    const run = sampled(name, 300);
    // (every scenario's distance is a number, and they are not all the same)
    const scenario = (i: number) => Object.fromEntries(Object.entries(run.columns).map(([id, values]) => [id, values[i]]));
    const margins = Array.from({ length: 300 }, (_, i) => margin!(scenario(i)));
    expect(margins.every(Number.isFinite)).toBe(true);
    expect(new Set(margins).size).toBeGreaterThan(3);
  });

  test('Sudoku: of all the ways to fill it in, the search finds the one that is right', () => {
    const cells = examples.find((e) => e.name === 'Sudoku')!.cells;
    const solved = { kind: 'values' as const, keys: new Set([valueKey(true)]) };
    // (a small population, to be quick about it: one in three of those gets stuck a digit short)
    const found = findMatching(compiled('Sudoku'), new Map([['B17', solved]]), { target: 1, seed: 0.5, particles: 250 });
    expect(found.phase).toBe('sampling');
    const grid = Array.from({ length: 9 }, (_, r) => [...'ABCDEFGHI'].map((c) => found.columns[c + (r + 3)]?.[0] ?? cells[c + (r + 3)]).join(''));
    expect(grid).toEqual(['534678912', '672195348', '198342567', '859761423', '426853791', '713924856', '961537284', '287419635', '345286179']);
    // There are 6!^6 x 5!^3 = 2.4e23 ways to fill the rows in, which the search can only
    // estimate from how hard the one was to find. It lands within a few times of that.
    expect(Math.log10(found.probability)).toBeCloseTo(-23.4, 0);
  }, 60_000);
});
