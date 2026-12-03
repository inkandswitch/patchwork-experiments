// The pool's side of being a good guest (see ../availability.ts): it hears
// what this browser's tabs report about their host (host-activity.ts), reads
// the CPU's pressure where the browser gives it, and decides, once a second
// and whenever a report comes, whether this browser's pool should take new
// tasks. It runs where the pool does, in the pool's worker, whose timers keep
// time in a hidden tab.

import {
  AVAILABILITY_CHANNEL,
  decideAvailability,
  DEFAULT_AVAILABILITY_MODE,
  type AvailabilityMessage,
  type AvailabilityStatus,
  type PressureState,
  type TabReport,
} from '../availability';

/** How long a tab that has said nothing is still counted: even one hidden for hours reports every minute. */
const TAB_GONE_MS = 10 * 60_000;

/**
 * Decides, and goes on deciding, whether this browser's pool takes tasks.
 * Calls `apply` with each decision that differs from the last (the first
 * included), and says it on the channel, there and again to any view that
 * asks. Returns how to stop.
 */
export function watchAvailability(apply: (status: AvailabilityStatus) => void, now: () => number = Date.now): () => void {
  const tabs = new Map<string, TabReport>();
  let pressure: PressureState | null = null;
  let status: AvailabilityStatus | null = null;
  // The mode is whatever the tabs last said. With none left to say, it is kept.
  let mode = DEFAULT_AVAILABILITY_MODE;
  const channel = new BroadcastChannel(AVAILABILITY_CHANNEL);

  const decide = () => {
    const at = now();
    let latest: TabReport | null = null;
    for (const [tabId, report] of tabs) {
      if (at - report.sentAt > TAB_GONE_MS) {
        tabs.delete(tabId); // closed without saying so
      } else if (report.sentAt > (latest?.sentAt ?? 0)) {
        latest = report;
      }
    }
    mode = latest?.mode ?? mode;
    const next: AvailabilityStatus = { mode, ...decideAvailability(mode, { tabs: [...tabs.values()], pressure }, at) };
    if (!status || next.available !== status.available || next.reason !== status.reason || next.mode !== status.mode) {
      status = next;
      apply(next);
      channel.postMessage({ type: 'status', status: next } satisfies AvailabilityMessage);
    }
  };

  channel.onmessage = ({ data }: MessageEvent<AvailabilityMessage>) => {
    if (data?.type === 'tab' && typeof data.tabId === 'string') {
      if (data.report) {
        tabs.set(data.tabId, data.report);
      } else {
        tabs.delete(data.tabId);
      }
      decide();
    } else if (data?.type === 'who' && status) {
      channel.postMessage({ type: 'status', status } satisfies AvailabilityMessage);
    }
  };

  const stopPressure = watchPressure((state) => {
    pressure = state;
    decide();
  });
  // time passing changes the answer too: "quiet for 30 seconds" comes true
  const timer = setInterval(decide, 1_000);
  decide();

  return () => {
    clearInterval(timer);
    stopPressure();
    channel.close();
  };
}

/** Passes on the CPU's pressure where the browser reports it (Chrome and Edge). Returns how to stop. */
function watchPressure(onState: (state: PressureState) => void): () => void {
  const PressureObserver = (globalThis as any).PressureObserver;
  if (!PressureObserver) {
    return () => {};
  }
  try {
    const observer = new PressureObserver((records: { state: PressureState }[]) => {
      const state = records.at(-1)?.state;
      if (state) {
        onState(state);
      }
    });
    Promise.resolve(observer.observe('cpu', { sampleInterval: 2_000 })).catch(() => {
      // no readings here
    });
    return () => observer.disconnect?.();
  } catch {
    return () => {}; // no readings here
  }
}
