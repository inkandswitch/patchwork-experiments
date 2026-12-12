import { describe, expect, it } from 'vitest';
import { ago, duration } from './time-words';
import { summary, taskName } from './overview';

describe('words for times', () => {
  it('a duration: "under 0.1 s" rather than "0.0 s", tenths under ten seconds, then as elapsed', () => {
    expect(duration(0)).toBe('under 0.1 s');
    expect(duration(49)).toBe('under 0.1 s');
    expect(duration(50)).toBe('0.1 s');
    expect(duration(800)).toBe('0.8 s');
    expect(duration(9_940)).toBe('9.9 s');
  });
  it('how long ago: "just now" under five seconds, then seconds, minutes, hours, days', () => {
    expect(ago(4_999)).toBe('just now');
    expect(ago(12_000)).toBe('12 s ago');
    expect(ago(3 * 60_000)).toBe('3 min ago');
    expect(ago(30 * 3_600_000)).toBe('yesterday');
  });
});

describe("a task's name in the popover", () => {
  it('is its title; untitled, the name of its code’s file; inline code is said to be inline', () => {
    expect(taskName({ title: '  Count block 3 ', importUrl: 'x.js' } as never)).toBe('Count block 3');
    expect(taskName({ importUrl: 'https://example.com/render-frame.js' } as never)).toBe('render-frame');
    expect(taskName({ importUrl: 'data:text/javascript,export default 1' } as never)).toBe('A task with inline code');
  });
});

describe("the popover's sentence, idle", () => {
  const pool = (done: number) =>
    ({ state: 'running', work: { name: null, slots: 2, runs: [], done: [], paused: false, serving: [] } }) as never;
  const tally = { queues: 2, nameOf: () => null };
  it('says what is still to do first; else when the last task ended, not how many did (a pool keeps only its last few); else that there is nothing', () => {
    expect(summary(pool(0), { ...tally, toDo: 3, lastEnded: 12_000 })).toBe('Idle here, with 3 tasks still to do in its 2 queues.');
    expect(summary(pool(0), { ...tally, toDo: 0, lastEnded: 12_000 })).toBe('Idle now. The last task here ended 12 s ago.');
    expect(summary(pool(0), { ...tally, toDo: 0, lastEnded: null })).toBe('Idle, with nothing to do in its 2 queues.');
  });
  it('another tab runs the pool and has not said what it does yet: says so, not that nothing runs', () => {
    const waiting = { state: 'waiting' } as never;
    expect(summary(waiting, { ...tally, toDo: 0, lastEnded: null })).toBe('This browser runs its tasks in another tab.');
    expect(summary({ state: 'out of sight' } as never, { ...tally, toDo: 0, lastEnded: null })).toBe('This view can’t see what this browser is running.');
    expect(summary({ state: 'serves nothing' } as never, { ...tally, toDo: 0, lastEnded: null })).toBe('This browser isn’t running tasks just now.');
  });
});
