// The example sheets: each one works, and the ones that ask about something rare give
// the search for it something to climb.

import { describe, expect, test } from 'vitest';
import { examples } from '../src/examples';
import { isError } from '../src/lang/values';
import { compileSheet } from '../src/model/compile';
import { evaluate } from '../src/model/run';
import { sheet } from './sheet';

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
      sheet({ ...examples.find((e) => e.name === 'Poker hands')!.cells, B3: 'deck = H2:H53', H2: 'A♠', H14: '6♠', H6: '2♠' }, 60, 12),
    );
    expect(low.cells.get('B15')?.value).toBe('Straight flush');
    expect(low.cells.get('B18')?.value).toBe(0);
  });

  test.each([
    ['Poker hands', 'B17'],
    ['Poker hands', 'B19'],
    ['Will the money last?', 'B6'],
    ['Kitchen renovation', 'D24'],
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
});
