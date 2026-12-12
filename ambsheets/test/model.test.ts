// A sheet's model (CompiledSheet.model): what its scenarios depend on. The same for two
// sheets whose scenarios are the same, values and all, so that an edit that leaves them so
// starts no evaluation over; different for any edit that changes them.

import { describe, expect, test } from 'vitest';
import { compileSheet } from '../src/model/compile';
import { BUDGET, sheet } from './sheet';

const modelOf = (cells: Record<string, string>, rows?: number, cols?: number) => compileSheet(sheet(cells, rows, cols)).model;

describe("a sheet's model", () => {
  const base = modelOf(BUDGET);

  test('is the same with a label, a note, or a number that nothing varying reads', () => {
    expect(modelOf({ ...BUDGET, D2: 'Monthly costs' })).toBe(base);
    expect(modelOf({ ...BUDGET, F12: '42' })).toBe(base);
    expect(modelOf({ ...BUDGET, F12: '=6 * 7' })).toBe(base);
    // (a constant that reads only constants is folded away, and nothing varying reads it)
    expect(modelOf({ ...BUDGET, F12: '=B5 * 12' })).toBe(base);
    // the labels beside the cells (which name them in the filters) are not what they are
    expect(modelOf({ ...BUDGET, A3: 'Cars' })).toBe(base);
  });

  test('changes with a varying cell, or a value one reads', () => {
    expect(modelOf({ ...BUDGET, B3: '{500, 1300}' })).not.toBe(base);
    // Netflix is a constant that the total reads
    expect(modelOf({ ...BUDGET, B5: '19' })).not.toBe(base);
    // a varying cell that nothing else reads is still a column of every scenario
    expect(modelOf({ ...BUDGET, F12: '{1, 2}' })).not.toBe(base);
    expect(modelOf({ ...BUDGET, F12: '=B3 * 2' })).not.toBe(base);
  });

  test('changes with a constant that a varying cell reads through other constants', () => {
    const a = modelOf({ A1: '2', A2: '=A1 * 10', A3: '={1, 2} + A2' });
    expect(modelOf({ A1: '2', A2: '=A1 * 10', A3: '={1, 2} + A2', C7: 'note' })).toBe(a);
    expect(modelOf({ A1: '3', A2: '=A1 * 10', A3: '={1, 2} + A2' })).not.toBe(a);
  });

  test('changes when a reference starts leading somewhere', () => {
    // A30 is beyond a sheet of 20 rows, and an empty cell of one of 40
    const short = modelOf({ A1: '={1, 2} + A30' }, 20);
    const long = modelOf({ A1: '={1, 2} + A30' }, 40);
    expect(long).not.toBe(short);
    // and when a name it uses is declared, or moves
    const undeclared = modelOf({ A1: '={1, 2} + rate' });
    const declared = modelOf({ A1: '={1, 2} + rate', B1: 'rate = 3' });
    const other = modelOf({ A1: '={1, 2} + rate', B1: 'rate = 4' });
    expect(new Set([undeclared, declared, other]).size).toBe(3);
    expect(modelOf({ A1: '={1, 2} + rate', B1: 'rate = 3', C9: 'a note' })).toBe(declared);
    // (a name declared twice leads nowhere too, but for another reason, which the cell shows)
    const twice = modelOf({ A1: '={1, 2} + rate', B1: 'rate = 3', B2: 'rate = 3' });
    expect(new Set([undeclared, declared, twice]).size).toBe(3);
  });

  test('tells 0 from -0, which a division can tell apart', () => {
    expect(modelOf({ A1: '=0 * -1', A2: '={1, 2} / A1' })).not.toBe(modelOf({ A1: '=0', A2: '={1, 2} / A1' }));
  });

  test('tells apart what a range of constants holds, NaN, Infinity and -0 included', () => {
    const reading = (c1?: string) =>
      modelOf({ ...(c1 === undefined ? {} : { C1: c1 }), A1: '=C1:C1', B1: '={1, 2} * index(A1, 1)' });
    const keys = [reading(), reading('0'), reading('=0 * -1'), reading('=round(1, 400)'), reading('9'.repeat(400))];
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('is the same however many cells read a range, and changes with what the range holds', () => {
    const cells: Record<string, string> = {};
    for (let r = 1; r <= 200; r++) cells[`A${r}`] = String(r);
    for (let r = 1; r <= 20; r++) cells[`B${r}`] = `={1, 2} * ${r} + SUM(A1:A200)`;
    const model = modelOf(cells, 220);
    // (each of the 200 numbers is in it once, not once for each of the 20 cells)
    expect(model.length).toBeLessThan(10_000);
    expect(modelOf({ ...cells, A150: '151' }, 220)).not.toBe(model);
    expect(modelOf({ ...cells, C150: 'a note' }, 220)).toBe(model);
  });

  test('changes with what an error a varying cell reads says', () => {
    const a = modelOf({ A1: '=nosuch(1)', A2: '={1, 2} + A1' });
    const b = modelOf({ A1: '=nosuch(2)', A2: '={1, 2} + A1' });
    const c = modelOf({ A1: '=other(1)', A2: '={1, 2} + A1' });
    expect(b).toBe(a); // the same error, from another argument
    expect(c).not.toBe(a); // another error
  });
});
