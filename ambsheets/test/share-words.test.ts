// What the sharing switch says: that work is handed out only when some is, and why none
// is when none is.

import { describe, expect, test } from 'vitest';
import { NOTHING_HANDED, type Handed } from '../src/model/share';
import { WHICH_WORK, shareLabel, shareTitle } from '../src/ui/share-words';

const none: Handed = NOTHING_HANDED;
const quick: Handed = { asked: 0, out: 0, worth: 'no' };
const unknown: Handed = { asked: 0, out: 0, worth: 'unknown' };
const slow: Handed = { asked: 0, out: 0, worth: 'yes' };
const out = (asked: number, back: number): Handed => ({ asked, out: asked - back, worth: 'yes' });
/** What was handed out of the work before, standing while this is found to be quick or not. */
const before = (asked: number): Handed => ({ asked, out: 0, worth: 'no' });

describe('the sharing switch', () => {
  test('off: as it always was, whatever is going on', () => {
    for (const handed of [none, quick, slow, out(3, 0)])
      for (const everyScenario of [false, true]) {
        expect(shareLabel({ on: false, others: 0, handed, everyScenario })).toBe('Share the work');
        expect(shareLabel({ on: false, others: 1, handed, everyScenario })).toBe('Join 1 other sharing the work');
        expect(shareLabel({ on: false, others: 3, handed, everyScenario })).toBe('Join 3 others sharing the work');
        expect(shareTitle({ on: false, others: 2, handed, everyScenario })).toBe('Share the work of this sheet with the others who have it open.');
      }
  });

  test('on, with others: who, as before; the tooltip says how much is handed out', () => {
    expect(shareLabel({ on: true, others: 1, handed: quick })).toBe('Sharing with 1 other');
    expect(shareLabel({ on: true, others: 2, handed: out(4, 1) })).toBe('Sharing with 2 others');
    expect(shareTitle({ on: true, others: 2, handed: out(4, 1) })).toBe(
      `2 others have this sheet open and share its work; this browser helps with theirs. 4 pieces of this sheet's work handed out (3 not back yet). ${WHICH_WORK} Click to stop.`,
    );
    expect(shareTitle({ on: true, others: 1, handed: quick })).toBe(
      `1 other has this sheet open and shares its work; this browser helps with theirs. Nothing is handed out: this sheet's work is quick enough to do here. ${WHICH_WORK} Click to stop.`,
    );
    expect(shareTitle({ on: true, others: 1, handed: slow })).toBe(
      `1 other has this sheet open and shares its work; this browser helps with theirs. Nothing is handed out yet. ${WHICH_WORK} Click to stop.`,
    );
  });

  test('on, alone, with work handed out: that it is, in the switch; how many pieces, in its tooltip', () => {
    for (const handed of [out(1, 0), out(12, 9), out(12, 12), before(3)]) {
      expect(shareLabel({ on: true, others: 0, handed })).toBe('Sharing · work handed out');
      expect(shareLabel({ on: true, others: 0, handed, everyScenario: true })).toBe('Sharing · work handed out');
    }
    expect(shareTitle({ on: true, others: 0, handed: out(12, 9) })).toBe(
      `12 pieces of this sheet's work handed out (3 not back yet). Nobody else is sharing it right now, so this browser does them. ${WHICH_WORK} Click to stop.`,
    );
    expect(shareTitle({ on: true, others: 0, handed: out(1, 1) })).toBe(
      `1 piece of this sheet's work handed out. Nobody else is sharing it right now, so this browser does them. ${WHICH_WORK} Click to stop.`,
    );
  });

  test('on, alone, with nothing handed out: because it is quick, because every scenario is checked here, or not yet', () => {
    expect(shareLabel({ on: true, others: 0, handed: quick })).toBe('Sharing · quick enough to do here');
    expect(shareTitle({ on: true, others: 0, handed: quick })).toBe(
      `Nothing is handed out: this sheet's work is quick enough to do here. ${WHICH_WORK} Click to stop.`,
    );
    for (const handed of [none, quick, unknown, slow]) {
      expect(shareLabel({ on: true, others: 0, handed, everyScenario: true })).toBe('Sharing · every scenario checked here');
      expect(shareTitle({ on: true, others: 0, handed, everyScenario: true })).toBe(
        `Every scenario is checked here, one by one: that is never split up and handed out. ${WHICH_WORK} Click to stop.`,
      );
    }
    for (const handed of [none, unknown, slow]) {
      expect(shareLabel({ on: true, others: 0, handed })).toBe('Sharing · nothing handed out yet');
      expect(shareTitle({ on: true, others: 0, handed })).toBe(`Nothing is handed out yet. ${WHICH_WORK} Click to stop.`);
    }
  });

  test('it never says work is handed out when none is, or that none is when some is, or why when that is not known', () => {
    for (const others of [0, 1, 4])
      for (const everyScenario of [false, true])
        for (const handed of [none, quick, unknown, slow, out(1, 0), out(5, 5), before(2)]) {
          const now = { on: true, others, handed, everyScenario };
          const [label, title] = [shareLabel(now), shareTitle(now)];
          expect(/handed out/.test(label) && !/nothing handed out/.test(label)).toBe(handed.asked > 0 && others === 0);
          if (/nothing handed out/.test(label)) expect(handed.asked).toBe(0);
          expect(/quick enough/.test(label)).toBe(handed.asked === 0 && !everyScenario && handed.worth === 'no' && others === 0);
          expect(/every scenario/.test(label)).toBe(handed.asked === 0 && everyScenario && others === 0);
          if (/Nothing is handed out/.test(title)) expect(handed.asked).toBe(0);
          expect(/quick enough/.test(title)).toBe(handed.asked === 0 && !everyScenario && handed.worth === 'no');
          expect(/\d+ pieces? of this sheet's work handed out/.test(title)).toBe(handed.asked > 0);
        }
  });
});
