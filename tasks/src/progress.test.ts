// @vitest-environment node
//
// How a reported progress value is read as the parts a view shows
// (progress.js): a fraction from 0 to 1, a sentence, both, or steps.

import { describe, expect, it } from 'vitest';
import { progressParts } from './progress.js';

describe('progressParts', () => {
  it('reads a number as the fraction done, brought into 0..1', () => {
    expect(progressParts(0)).toEqual({ fraction: 0 });
    expect(progressParts(0.3)).toEqual({ fraction: 0.3 });
    expect(progressParts(1)).toEqual({ fraction: 1 });
    expect(progressParts(1.5)).toEqual({ fraction: 1 });
    expect(progressParts(-2)).toEqual({ fraction: 0 });
    expect(Object.is(progressParts(-0).fraction, 0)).toBe(true);
  });

  it('reads a number that is not finite as nothing', () => {
    expect(progressParts(Number.NaN)).toEqual({});
    expect(progressParts(Infinity)).toEqual({});
    expect(progressParts(-Infinity)).toEqual({});
  });

  it('reads a string as the sentence, trimmed and cut to 200 characters; a blank one as nothing', () => {
    expect(progressParts('Sampling scenario 40')).toEqual({ says: 'Sampling scenario 40' });
    expect(progressParts('  Sampling  \n')).toEqual({ says: 'Sampling' });
    expect(progressParts('')).toEqual({});
    expect(progressParts('  \n\t ')).toEqual({});
    const long = 'x'.repeat(500);
    expect(progressParts(long)).toEqual({ says: 'x'.repeat(200) });
    // cut where a space falls, it ends with no space after it
    expect(progressParts(`${'y'.repeat(199)} and more`).says).toBe('y'.repeat(199));
  });

  it('reads { fraction, says } as both, and either alone', () => {
    expect(progressParts({ fraction: 0.5, says: 'Halfway' })).toEqual({ fraction: 0.5, says: 'Halfway' });
    expect(progressParts({ fraction: 0.25 })).toEqual({ fraction: 0.25 });
    expect(progressParts({ says: 'Loading the model' })).toEqual({ says: 'Loading the model' });
    expect(progressParts({ fraction: 7, says: ' Done ' })).toEqual({ fraction: 1, says: 'Done' });
    expect(progressParts({ says: 'x'.repeat(300) }).says).toHaveLength(200);
  });

  it('leaves out a part it cannot read, keeping the other', () => {
    expect(progressParts({ fraction: '0.5', says: 'Halfway' })).toEqual({ says: 'Halfway' });
    expect(progressParts({ fraction: Number.NaN, says: 'Halfway' })).toEqual({ says: 'Halfway' });
    expect(progressParts({ fraction: 0.5, says: 42 })).toEqual({ fraction: 0.5 });
    expect(progressParts({ fraction: 0.5, says: '   ' })).toEqual({ fraction: 0.5 });
    expect(progressParts({})).toEqual({});
    expect(progressParts({ other: 1 })).toEqual({});
  });

  it('reads { step, of } as the fraction step/of and the sentence "step of of"', () => {
    expect(progressParts({ step: 3, of: 10 })).toEqual({ fraction: 0.3, says: '3 of 10' });
    expect(progressParts({ step: 0, of: 4 })).toEqual({ fraction: 0, says: '0 of 4' });
    expect(progressParts({ step: 4, of: 4 })).toEqual({ fraction: 1, says: '4 of 4' });
    // a step past the end still reads as done, and says what it was told
    expect(progressParts({ step: 12, of: 10 })).toEqual({ fraction: 1, says: '12 of 10' });
  });

  it('with steps, a fraction or a sentence given as well is the one shown', () => {
    expect(progressParts({ step: 3, of: 10, says: 'Counting block 3' })).toEqual({ fraction: 0.3, says: 'Counting block 3' });
    expect(progressParts({ step: 3, of: 10, fraction: 0.35 })).toEqual({ fraction: 0.35, says: '3 of 10' });
    expect(progressParts({ step: 3, of: 10, fraction: 0.35, says: 'Nearly' })).toEqual({ fraction: 0.35, says: 'Nearly' });
    // ones it cannot read give way to the steps
    expect(progressParts({ step: 3, of: 10, fraction: 'lots', says: '' })).toEqual({ fraction: 0.3, says: '3 of 10' });
  });

  it('reads steps that cannot be counted (of not above 0, not numbers, not finite) as nothing', () => {
    for (const bad of [
      { step: 1, of: 0 },
      { step: 1, of: -3 },
      { step: '1', of: 3 },
      { step: 1, of: '3' },
      { step: 1 },
      { of: 3 },
      { step: Number.NaN, of: 3 },
      { step: 1, of: Infinity },
    ]) {
      expect(progressParts(bad), JSON.stringify(bad)).toEqual({});
    }
    // what else it says is still read
    expect(progressParts({ step: 1, of: 0, says: 'Starting' })).toEqual({ says: 'Starting' });
  });

  it('reads anything else as nothing, and never throws', () => {
    for (const value of [undefined, null, true, false, 10n, Symbol('s'), () => 0, [0.5], ['3 of 10'], new Date(0)]) {
      expect(progressParts(value), String(typeof value)).toEqual({});
    }
    // an object whose fields throw when read is not one a pool could have sent (they come through JSON); still, it is nothing
    const prying = Object.defineProperty({}, 'fraction', {
      enumerable: true,
      get() {
        throw new Error('no');
      },
    });
    expect(progressParts(prying)).toEqual({});
  });

  it('reads a value as a watcher hears it: through JSON, as a pool sends it', () => {
    const heard = (value: unknown) => progressParts(JSON.parse(JSON.stringify(value)));
    expect(heard({ step: 2, of: 5 })).toEqual({ fraction: 0.4, says: '2 of 5' });
    expect(heard({ fraction: 0.9, says: 'Almost', extra: [1, 2] })).toEqual({ fraction: 0.9, says: 'Almost' });
  });
});
