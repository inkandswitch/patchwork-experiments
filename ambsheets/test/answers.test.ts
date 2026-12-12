// Answers kept in the document: a long count is written down once, found again by anyone
// who asks the same thing of the same sheet, and never grows into more than a few numbers.

import { describe, expect, test } from 'vitest';
import { valueKey, type RawValue } from '../src/lang/values';
import type { Filter, Filters } from '../src/model/analysis';
import { keepCount, keptCount, sheetName, worthKeeping, type SavedAnswers } from '../src/model/answers';
import { BLOCK, type ExactCount } from '../src/model/exact';
import { compileSheet } from '../src/model/compile';
import { sheet } from './sheet';

const only = (...vs: RawValue[]): Filter => ({ kind: 'values', keys: new Set(vs.map(valueKey)) });
/** The name answers about a sheet with these cells are kept under. */
const nameOf = (cells: Parameters<typeof sheet>[0], rows?: number, cols?: number) => sheetName(compileSheet(sheet(cells, rows, cols)).model);
const SHEET = nameOf({ A1: '{1 to 6}', A2: '{1 to 6}', A3: '=A1 + A2 >= 11' });
const count = (filters: Filters, matching: number, cardinality = 10_000_000): ExactCount => ({
  filters,
  cardinality,
  checked: cardinality,
  matching,
  helped: 0,
  done: true,
});

describe('answers kept in the document', () => {
  const high: Filters = new Map([['A3', only(true)]]);

  test('a count that was kept is found again for the same sheet and the same filters, and for no others', () => {
    const doc: { answers?: SavedAnswers } = {};
    keepCount(doc, SHEET, count(high, 715));
    expect(keptCount(doc.answers, SHEET, high, 10_000_000)).toEqual(count(high, 715));
    // the same filters, made anew
    expect(keptCount(doc.answers, SHEET, new Map([['A3', only(true)]]), 10_000_000)?.matching).toBe(715);
    expect(keptCount(doc.answers, SHEET, new Map([['A3', only(false)]]), 10_000_000)).toBeNull();
    // a sheet with any other cell is another sheet
    const other = nameOf({ A1: '{1 to 6}', A2: '{1 to 6}', A3: '=A1 + A2 >= 12' });
    expect(other).not.toBe(SHEET);
    expect(keptCount(doc.answers, other, high, 10_000_000)).toBeNull();
    // and the same cells are the same sheet, however much empty space there is after them
    expect(nameOf({ A1: '{1 to 6}', A2: '{1 to 6}', A3: '=A1 + A2 >= 11' }, 90, 20)).toBe(SHEET);
    // as is a sheet with a label or a number besides, that nothing that varies reads
    expect(nameOf({ A1: '{1 to 6}', A2: '{1 to 6}', A3: '=A1 + A2 >= 11', B3: 'Eleven or more?', D9: '42' })).toBe(SHEET);
  });

  test('what is in a document could be anything: an answer that makes no sense is not one', () => {
    const doc: { answers?: SavedAnswers } = {};
    keepCount(doc, SHEET, count(high, 715));
    const name = Object.keys(doc.answers!.exact)[0];
    const kept = (answer: unknown, cardinality = 10_000_000) =>
      keptCount({ sheet: SHEET, exact: { [name]: answer } }, SHEET, high, cardinality);
    expect(kept([715, 10_000_000])?.matching).toBe(715);
    expect(kept([715, 10_000_000], 9_000_000)).toBeNull(); // (of a sheet with another number of scenarios)
    expect(kept([10_000_001, 10_000_000])).toBeNull();
    expect(kept([-1, 10_000_000])).toBeNull();
    expect(kept(['715', 10_000_000])).toBeNull();
    expect(kept(715)).toBeNull();
    for (const saved of [undefined, null, 'answers', { sheet: SHEET }, { sheet: SHEET, exact: null }]) {
      expect(keptCount(saved, SHEET, high, 10_000_000)).toBeNull();
    }
  });

  test('it stays small: an answer is a few numbers, there are only so many, and a changed sheet starts over', () => {
    const doc: { answers?: SavedAnswers } = {};
    for (let i = 0; i < 100; i++) keepCount(doc, SHEET, count(new Map([['A1', only(i)]]), i));
    expect(Object.keys(doc.answers!.exact).length).toBeLessThanOrEqual(16);
    expect(JSON.stringify(doc.answers).length).toBeLessThan(1_000);
    // the latest is there
    expect(keptCount(doc.answers, SHEET, new Map([['A1', only(99)]]), 10_000_000)?.matching).toBe(99);
    // an answer that is there already is not written again
    const before = JSON.stringify(doc.answers);
    keepCount(doc, SHEET, count(new Map([['A1', only(99)]]), 99));
    expect(JSON.stringify(doc.answers)).toBe(before);

    keepCount(doc, 'another sheet', count(high, 3));
    expect(doc.answers).toMatchObject({ sheet: 'another sheet' });
    expect(Object.keys(doc.answers!.exact)).toHaveLength(1);
  });

  test('only a count that took real work, and came to its end, is worth keeping', () => {
    expect(worthKeeping(count(high, 715))).toBe(true);
    expect(worthKeeping(count(high, 2, BLOCK))).toBe(false);
    expect(worthKeeping({ ...count(high, 715), done: false, checked: 5_000_000 })).toBe(false);
  });
});
