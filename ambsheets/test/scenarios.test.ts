// Going through every scenario of an engine, lazily (AmbEngine.scenarios): what an exact
// count does (model/exact.ts). They are the exhaustive sampler's scenarios, in its order,
// with formulas that are worked out only when they are read.

import { describe, expect, test } from 'vitest';
import { AmbEngine } from '../src/engine/amb-engine';

describe('every scenario of an engine, one after another', () => {
  const calls = { total: 0, slow: 0 };
  const engine = new AmbEngine<any, any>(
    (amb) => ({ a: amb.range(1, 3), order: amb.permutationOf(['x', 'y']), b: amb.oneOf([10, 20]) }),
    {
      total: (s) => (calls.total++, s.a + s.b),
      label: (s) => s.order.join('') + s.total,
      slow: () => calls.slow++,
    },
  );
  const read = (s: any) => ({ a: s.a, order: s.order, b: s.b, total: s.total, label: s.label });

  test('they are the exhaustive sampler’s scenarios, in the same order', () => {
    const sampled = [...engine.sampler({ preferExhaustive: true })].map(read);
    const visited = [...engine.scenarios()].map(read);
    expect(visited.length).toBe(3 * 2 * 2);
    expect(visited).toEqual(sampled);
    expect(visited[0]).toEqual({ a: 1, order: ['x', 'y'], b: 10, total: 11, label: 'xy11' });
    expect(visited[1].b).toBe(20); // (the last amb turns fastest)
  });

  test('a formula is worked out when it is read, once, and not otherwise', () => {
    calls.total = calls.slow = 0;
    for (const scenario of engine.scenarios()) {
      scenario.label;
      scenario.total;
    }
    expect(calls).toEqual({ total: 12, slow: 0 });
  });

  test('an engine with no ambs has one scenario; one with an amb that is not finite has none to go through', () => {
    expect([...new AmbEngine<any, any>(() => ({}), { one: () => 1 }).scenarios()].map((s) => s.one)).toEqual([1]);
    const endless = new AmbEngine<any, any>((amb) => ({ x: amb.normal(0, 1) }), {});
    expect(() => [...endless.scenarios()]).toThrow(/finite/);
  });
});
