import { describe, expect, it } from 'vitest';
import { mayGive, parseLabels, ramLabels } from './labels';
import { satisfies } from './task-rules.js';

describe('labels a person gives a machine', () => {
  it('are plain words, separated by commas or spaces, each kept once and in order', () => {
    expect(parseLabels('gpu, near-the-database  ollama,gpu')).toEqual(['gpu', 'near-the-database', 'ollama']);
    expect(parseLabels('')).toEqual([]);
    expect(parseLabels(null)).toEqual([]);
    expect(parseLabels(['gpu'])).toEqual([]);
  });

  it('are never those a pool gives itself: nobody claims to be another machine, another kind, other rules or more memory', () => {
    for (const label of ['browser', 'node', 'pool:abc', 'pool:', 'rules:2', 'ram:64']) {
      expect(mayGive(label), label).toBe(false);
    }
    expect(parseLabels('gpu pool:someone-else node ram:256 unix')).toEqual(['gpu', 'unix']);
    expect(mayGive('nodejs')).toBe(true);
    expect(mayGive('x'.repeat(65))).toBe(false);
  });
});

describe("a machine's memory, as labels", () => {
  it('has every size up to its own, so a task that needs less runs there and one that needs more does not', () => {
    expect(ramLabels(32)).toEqual(['ram:1', 'ram:2', 'ram:4', 'ram:8', 'ram:16', 'ram:32']);
    expect(ramLabels(31.6)).toEqual(['ram:1', 'ram:2', 'ram:4', 'ram:8', 'ram:16']);
    expect(satisfies(ramLabels(32), ['ram:16'])).toBe(true);
    expect(satisfies(ramLabels(4), ['ram:16'])).toBe(false);
  });

  it('has none where the amount is not known', () => {
    for (const unknown of [undefined, null, NaN, 0, -4, 'much']) {
      expect(ramLabels(unknown)).toEqual([]);
    }
  });
});
