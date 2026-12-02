// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUIET_AFTER_INPUT_MS, type AvailabilityMessage, type AvailabilityStatus, type TabReport } from '../availability';
import { watchAvailability } from './availability-watch';

/** Channels of one name that hear each other, as BroadcastChannels of one origin do: never themselves. */
class Channel {
  static open: Channel[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) {
    Channel.open.push(this);
  }
  postMessage(data: unknown) {
    for (const other of Channel.open) {
      if (other !== this && other.name === this.name) {
        other.onmessage?.({ data: structuredClone(data) });
      }
    }
  }
  close() {
    Channel.open = Channel.open.filter((it) => it !== this);
  }
}

const NOW = 1_000_000;
let stop: () => void;
let tab: Channel;
let heard: AvailabilityStatus[];
let applied: AvailabilityStatus[];

const report = (more: Partial<TabReport> = {}): AvailabilityMessage => ({
  type: 'tab',
  tabId: 't1',
  report: { sentAt: Date.now(), mode: 'polite', lastInputAt: null, focused: false, idle: null, ...more },
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  Channel.open = [];
  vi.stubGlobal('BroadcastChannel', Channel);
  applied = [];
  heard = [];
  stop = watchAvailability((status) => applied.push(status));
  tab = new Channel('patchwork-tasks-availability');
  tab.onmessage = ({ data }) => (data as AvailabilityMessage).type === 'status' && heard.push((data as any).status);
});

afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the pool's decision whether to take tasks", () => {
  it('with no tab heard: takes tasks, in the default mode, and says so once', () => {
    expect(applied).toEqual([{ mode: 'always', available: true, reason: 'whenever there are any' }]);
    vi.advanceTimersByTime(10_000);
    expect(applied).toHaveLength(1);
  });

  it("a tab in polite mode whose person is typing: paused at once; quiet for long enough, taking again, with no further word from the tab", () => {
    tab.postMessage(report({ lastInputAt: Date.now() }));
    expect(applied.at(-1)).toMatchObject({ mode: 'polite', available: false, reason: "you're using Patchwork" });
    expect(heard.at(-1)).toEqual(applied.at(-1));
    vi.advanceTimersByTime(QUIET_AFTER_INPUT_MS - 2_000);
    expect(applied.at(-1)!.available).toBe(false);
    vi.advanceTimersByTime(3_000);
    expect(applied.at(-1)).toMatchObject({ mode: 'polite', available: true });
  });

  it('a view that asks is told what was last decided', () => {
    tab.postMessage(report({ lastInputAt: Date.now() }));
    heard = [];
    tab.postMessage({ type: 'who' } satisfies AvailabilityMessage);
    expect(heard).toEqual([applied.at(-1)]);
  });

  it('the mode is the one the tabs last said, and is kept when the last tab says goodbye', () => {
    tab.postMessage(report({ mode: 'away', idle: 'active' }));
    expect(applied.at(-1)).toMatchObject({ mode: 'away', available: false, reason: "you're at the computer" });
    tab.postMessage({ type: 'tab', tabId: 't1', report: null });
    // nobody left to say whether the person is away: still away mode, and it cannot tell
    expect(applied.at(-1)).toMatchObject({ mode: 'away', available: false, reason: "can't tell whether you're away" });
    tab.postMessage(report({ mode: 'always' }));
    expect(applied.at(-1)).toMatchObject({ mode: 'always', available: true });
  });

  it('stopped, it decides and says nothing more', () => {
    stop();
    const before = applied.length;
    tab.postMessage(report({ lastInputAt: Date.now() }));
    vi.advanceTimersByTime(5_000);
    expect(applied).toHaveLength(before);
  });
});
