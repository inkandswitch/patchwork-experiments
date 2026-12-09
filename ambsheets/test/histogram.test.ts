// How a cell's numbers are put into bins, and how tall the bars are. These build their
// samples by hand: what is being checked is the picture, not the evaluation.

import { describe, expect, test } from 'vitest';
import { density, histogram, valueCounts, viewOf, type Filter, type Histogram, type View } from '../src/model/analysis';
import { valueKey } from '../src/lang/values';
import type { Run } from '../src/model/run';
import { compileSheet } from '../src/model/compile';
import { evaluate } from '../src/model/run';
import { sheet } from './sheet';

/** A sample with one column, A1. */
const sample = (values: unknown[]) => ({ columns: { A1: values }, n: values.length });
const viewOfValues = (values: unknown[], filter?: Filter): View =>
  viewOf(sample(values) as unknown as Run, new Map(filter ? [['A1', filter]] : []));
const bars = (values: unknown[], filter?: Filter) => histogram(viewOfValues(values, filter), 'A1')!;

/** How tall each bar is drawn, as a share of the chart's height. */
const heights = (h: Histogram) => h.bins.map((bin) => density(bin, bin.count) / h.peak.all);
const repeat = <T>(times: number, values: T[]): T[] => Array.from({ length: times }, () => values).flat();
const range = (from: number, to: number, by = 1) =>
  Array.from({ length: Math.round((to - from) / by) + 1 }, (_, i) => from + i * by);

describe('numbers on a grid', () => {
  test('every whole number from 12 to 98, equally often, is a flat histogram', () => {
    // 87 whole numbers in bins of 5: the last bin gets the 7 that are left over
    const h = bars(repeat(10, range(12, 98)));
    expect(h.bins.length).toBe(17);
    expect(h.bins.map((bin) => bin.x1 - bin.x0)).toEqual([...Array(16).fill(5), 7]);
    expect(h.bins.at(-1)!.count).toBe(70);
    for (const height of heights(h)) expect(height).toBeCloseTo(1, 10);
    // the bins are side by side, from half a step before the first number to half a step after the last
    expect(h.bins[0].x0).toBe(11.5);
    expect(h.bins.at(-1)!.x1).toBe(98.5);
    h.bins.slice(1).forEach((bin, i) => expect(bin.x0).toBe(h.bins[i].x1));
  });

  test('multiples of 100 are not binned as if every whole number between them could turn up', () => {
    // 51 values, 5,001 whole numbers apart from end to end: bins of 251 of those would
    // hold two or three of the values each, which shows as spikes
    const h = bars(repeat(4, range(1_000, 6_000, 100)));
    expect(h.bins.map((bin) => bin.count)).toEqual([...Array(16).fill(12), 12]);
    expect(h.bins[0].x1 - h.bins[0].x0).toBe(300);
    for (const height of heights(h)) expect(height).toBeCloseTo(1, 10);
  });

  test('steps that floating point cannot represent exactly: 0.1, 0.2, 0.30000000000000004', () => {
    const values = Array.from({ length: 11 }, (_, i) => i * 0.1);
    expect(values[3]).not.toBe(0.3);
    const h = bars(values);
    expect(h.bins.map((bin) => bin.count)).toEqual(Array(11).fill(1));
    // and each number is inside the bin it is counted in, well away from its edges
    values.forEach((value, i) => {
      expect(value).toBeGreaterThan(h.bins[i].x0 + 0.04);
      expect(value).toBeLessThan(h.bins[i].x1 - 0.04);
    });
  });

  test('mostly whole numbers, with a half now and then: bins of whole numbers and their halves', () => {
    // (80 points half a step apart, four to a bin: two whole numbers and two halves)
    const h = bars([...repeat(50, range(0, 39)), 7.5, 39.5]);
    expect(h.bins.length).toBe(20);
    expect(h.bins.map((bin) => bin.count)).toEqual(
      Array.from({ length: 20 }, (_, i) => (i === 3 || i === 19 ? 101 : 100)),
    );
    expect(h.whole).toBe(false);
  });

  test('two values are two bars', () => {
    const h = bars([500, 1200, 1200]);
    expect(h.bins.map((bin) => [bin.x0, bin.x1, bin.count])).toEqual([[150, 850, 1], [850, 1550, 2]]);
    expect(h.whole).toBe(true);
  });

  test('a few values far apart on a fine grid are a bar each, not slivers among empty bins', () => {
    // (on their grid of 100s these would be 3 bars among 15 bins, 12 of them empty)
    const h = bars([2800, 3700, 4200, 2800, 3700, 4200]);
    expect(h.bins.map((bin) => [bin.x0, bin.x1, bin.count])).toEqual([
      [2550, 3050, 2],
      [3450, 3950, 2],
      [3950, 4450, 2],
    ]);
    for (const height of heights(h)) expect(height).toBe(1);
    // ...and pointing at one filters on just its value
    expect(bars([2800, 3700, 4200], { kind: 'range', min: 3450, max: 3950, maxExclusive: true }).passing!.count).toBe(1);
  });

  test('a few values, two of them close together, share bins like any others', () => {
    const h = bars([1, 2, 1000]);
    expect(h.bins.length).toBe(20);
  });

  test('one value is one bar', () => {
    const h = bars([3, 3, 3]);
    expect(h.bins.map((bin) => [bin.x0, bin.x1, bin.count])).toEqual([[2.5, 3.5, 3]]);
  });
});

describe('numbers off any grid', () => {
  test('twenty bins, equally wide, from the smallest to the largest', () => {
    const h = bars([0.1234, 0.92, 0.5111, 0.3977, 0.7003, 0.123456]);
    expect(h.bins.length).toBe(20);
    expect(h.bins[0].x0).toBe(0.1234);
    expect(h.bins.at(-1)!.x1).toBe(0.92);
    expect(h.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(6);
    expect(h.peak.all).toBeCloseTo(2 / ((0.92 - 0.1234) / 20), 6);
  });

  test('a continuous distribution is not taken for a grid', () => {
    const run = evaluate(compileSheet(sheet({ A1: '=normal(0, 1)' })), { mode: 'auto', samples: 5_000, seed: 0.5 });
    const h = histogram(viewOf(run), 'A1')!;
    expect(h.bins.length).toBe(20);
    expect(new Set(h.bins.slice(0, -1).map((bin) => (bin.x1 - bin.x0).toFixed(9))).size).toBe(1);
  });

  test('nor are numbers that are close together and far from 0', () => {
    const run = evaluate(compileSheet(sheet({ A1: '=normal(1000000, 1)' })), { mode: 'auto', samples: 5_000, seed: 0.5 });
    const h = histogram(viewOf(run), 'A1')!;
    expect(h.bins.length).toBe(20);
    expect(h.all.stdev).toBeGreaterThan(0.95);
    expect(h.all.stdev).toBeLessThan(1.05);
  });

  test('whole numbers far from 0 are still whole numbers', () => {
    const h = bars(repeat(3, range(1e12, 1e12 + 8)));
    expect(h.bins.map((bin) => bin.count)).toEqual(Array(9).fill(3));
  });
});

describe('what is not a number', () => {
  test('errors, text, NaN and the infinities are left out, and do not break the chart', () => {
    const h = bars([1, 2, 3, NaN, Infinity, -Infinity, 'text', null, true, new Error('#DIV/0!')]);
    expect(h.all.count).toBe(3);
    expect([h.min, h.max]).toEqual([1, 3]);
    expect(h.bins.map((bin) => bin.count)).toEqual([1, 1, 1]);
  });

  test('nothing but those: no chart', () => {
    expect(histogram(viewOfValues([NaN, Infinity, 'text']), 'A1')).toBeNull();
  });
});

describe('the statistics', () => {
  test('a standard deviation of 1 around a billion', () => {
    const h = bars(repeat(1_000, [1e9 - 1, 1e9 + 1]));
    expect(h.all.avg).toBe(1e9);
    expect(h.all.stdev).toBeCloseTo(1, 9);
  });

  test('of all the scenarios, and of the ones that pass a filter', () => {
    const h = bars([1, 2, 3, 4], { kind: 'range', min: 3, max: 4 });
    expect(h.all).toEqual({ count: 4, avg: 2.5, min: 1, max: 4, stdev: Math.sqrt(1.25) });
    expect(h.passing).toEqual({ count: 2, avg: 3.5, min: 3, max: 4, stdev: 0.5 });
    expect(h.bins.map((bin) => bin.passing)).toEqual([0, 0, 1, 1]);
    expect(h.peak).toEqual({ all: 1, passing: 1 });
  });
});

describe('when the matching scenarios are a sample of their own', () => {
  const all = sample(repeat(100, range(10, 29)));
  const soughtOut = sample([...repeat(30, [30, 31]), ...repeat(10, [32, 33])]);
  const view = (mask: Uint8Array | null): View => ({ all: all as unknown as Run, matching: soughtOut, mask });

  test('the bins cover both samples, and each has its own scale', () => {
    const h = histogram(view(null), 'A1')!;
    expect(h.separate).toBe(true);
    expect([h.min, h.max]).toEqual([10, 33]);
    expect(h.bins.map((bin) => [bin.count, bin.passing])).toEqual([
      ...Array(10).fill([200, 0]),
      [0, 60],
      [0, 20],
    ]);
    expect(h.peak).toEqual({ all: 100, passing: 30 });
  });

  test('pointing at a bar narrows the matching ones down without moving the bins or rescaling the bars', () => {
    const plain = histogram(view(null), 'A1')!;
    // (the pointer is over the last bar: only 32 and 33 pass)
    const mask = Uint8Array.from(soughtOut.columns.A1 as number[], (value) => (value >= 32 ? 1 : 0));
    const pointedAt = histogram(view(mask), 'A1')!;
    expect(pointedAt.bins.map((bin) => [bin.x0, bin.x1])).toEqual(plain.bins.map((bin) => [bin.x0, bin.x1]));
    expect(pointedAt.peak).toEqual(plain.peak);
    expect(pointedAt.bins.map((bin) => bin.passing)).toEqual([...Array(11).fill(0), 20]);
    // (and nothing matching at all leaves them where they were too)
    const none = histogram(view(new Uint8Array(soughtOut.n)), 'A1')!;
    expect(none.bins.map((bin) => [bin.x0, bin.x1])).toEqual(plain.bins.map((bin) => [bin.x0, bin.x1]));
    expect(none.passing).toBeNull();
  });
});

describe('cells with too many values to list', () => {
  test('are counted from their column, most common first, with how many match the filters', () => {
    const names = [...repeat(3, ['Ann']), ...repeat(5, ['Bo']), 'Cy', ...repeat(2, ['Di'])];
    const filter: Filter = { kind: 'values', keys: new Set(['Bo', 'Cy'].map(valueKey)) };
    const counted = valueCounts(viewOfValues(names, filter), 'A1');
    expect(counted.map((v) => [v.value, v.count, v.passing])).toEqual([
      ['Bo', 5, 5],
      ['Ann', 3, 0],
      ['Di', 2, 0],
      ['Cy', 1, 1],
    ]);
  });
});
