// When this browser's pool takes tasks (see availability.ts), chosen here,
// and what the pool has decided just now. The choice is this browser's
// alone: it is not in the queue or the account, because a computer's manners
// are its own.

import { createSignal, For, onCleanup, Show } from 'solid-js';
import { AVAILABILITY_CHANNEL, type AvailabilityMessage, type AvailabilityMode, type AvailabilityStatus } from './availability';
import {
  getAvailabilityMode,
  idleDetectionSupported,
  onAvailabilityModeChange,
  requestIdleDetection,
  setAvailabilityMode,
} from './browser/host-activity';
import { browserLabels, giveLabels, givenLabels, onLabelsChange } from './browser/pool-labels';

const MODES: { mode: AvailabilityMode; label: string; explanation: string }[] = [
  {
    mode: 'never',
    label: 'Never',
    explanation: "This browser sits out: it takes no tasks, whatever your other browsers serve. What it is already running is left to finish.",
  },
  { mode: 'always', label: 'Always', explanation: 'Takes tasks whenever there are any.' },
  {
    mode: 'polite',
    label: "When I'm not busy",
    explanation:
      "Pauses while you're using Patchwork and, in Chrome and Edge, while the computer is under load. It can't tell when you're busy in another app.",
  },
  {
    mode: 'away',
    label: "Only when I'm away",
    explanation: "Waits until you've left the computer alone for a minute, or locked the screen.",
  },
];

/** What the pool's decision reads as, for the person whose computer this is. */
export function describeAvailability(status: AvailabilityStatus | undefined): string {
  if (!status) {
    return "This browser's pool has not said whether it is taking tasks: it says once it runs.";
  }
  if (status.available) {
    return `Taking tasks ${status.mode === 'always' ? '' : 'because '}${status.reason}.`;
  }
  // "can't tell…" reads as a sentence after "because" only with a subject
  const reason = status.reason.startsWith("can't") ? `this browser ${status.reason}` : status.reason;
  return `Paused because ${reason}. A task already running is left to finish.`;
}

/** What this browser's pool last decided, once it has said; it is asked as the view mounts. */
export function useAvailabilityStatus() {
  const [status, setStatus] = createSignal<AvailabilityStatus | undefined>(undefined, {
    equals: (a, b) => a?.available === b?.available && a?.reason === b?.reason && a?.mode === b?.mode,
  });
  const channel = new BroadcastChannel(AVAILABILITY_CHANNEL);
  channel.onmessage = ({ data }: MessageEvent<AvailabilityMessage>) => {
    if (data?.type === 'status') {
      setStatus(data.status);
    }
  };
  channel.postMessage({ type: 'who' } satisfies AvailabilityMessage);
  onCleanup(() => channel.close());
  return status;
}

export const HostManners = () => {
  const [mode, setMode] = createSignal(getAvailabilityMode());
  onCleanup(onAvailabilityModeChange(() => setMode(getAvailabilityMode())));
  const status = useAvailabilityStatus();
  const [refused, setRefused] = createSignal<string | null>(null);
  const canTellAway = idleDetectionSupported();

  async function choose(chosen: AvailabilityMode) {
    setRefused(null);
    // The browser asks the person's leave to know when they're away, and only from a click: this one.
    if (chosen === 'away' && !(await requestIdleDetection())) {
      setRefused("The browser didn't allow this site to know when you're away, so nothing changed.");
      return;
    }
    try {
      setAvailabilityMode(chosen);
    } catch {
      setRefused('This browser has nowhere to keep the choice, so nothing changed.');
    }
  }

  // What this browser has, for tasks that need something of a machine: what it knows of itself, and what its person says.
  const [given, setGiven] = createSignal(givenLabels().join(', '));
  const [has, setHas] = createSignal(browserLabels());
  onCleanup(
    onLabelsChange(() => {
      setGiven(givenLabels().join(', '));
      setHas(browserLabels());
    }),
  );
  const [labelsRefused, setLabelsRefused] = createSignal(false);
  function give(text: string) {
    setLabelsRefused(false);
    try {
      giveLabels(text);
    } catch {
      setLabelsRefused(true);
    }
  }

  return (
    <section class="tq-section">
      <h2 class="tq-section-title">This browser takes tasks</h2>
      <div class="tq-choice" role="radiogroup" aria-label="When this browser takes tasks">
        <For each={MODES}>
          {(option) => (
            <button
              role="radio"
              aria-checked={mode() === option.mode}
              class="tq-choice-option"
              classList={{ 'tq-choice-option--chosen': mode() === option.mode }}
              disabled={option.mode === 'away' && !canTellAway}
              title={option.mode === 'away' && !canTellAway ? "This browser can't tell when you're away" : undefined}
              onClick={() => choose(option.mode)}
            >
              {option.label}
            </button>
          )}
        </For>
      </div>
      <p class="tq-choice-note">
        {MODES.find((option) => option.mode === mode())?.explanation}
        {canTellAway ? null : " “Only when I'm away” needs Chrome or Edge."}
      </p>
      <Show when={refused()}>
        <p class="tq-error">{refused()}</p>
      </Show>
      <p
        class="tq-guest"
        classList={{
          'tq-guest--unknown': !status(),
          'tq-guest--taking': !!status()?.available,
          'tq-guest--paused': !!status() && !status()!.available,
        }}
      >
        <span class="tq-dot" />
        <span>{describeAvailability(status())}</span>
      </p>
      <label class="tq-field tq-labels">
        <span class="tq-field-label">This browser has</span>
        <input
          class="tq-input-line"
          type="text"
          value={given()}
          placeholder="gpu, near-the-database"
          onChange={(event) => give(event.currentTarget.value)}
        />
        <span class="tq-field-hint">
          Words for what this machine has that a task may need, separated by commas. A task that needs one runs only on a
          machine that has it. Besides these it has: {['browser', ...has().filter((label) => !givenLabels().includes(label))].join(', ')}.
        </span>
      </label>
      <Show when={labelsRefused()}>
        <p class="tq-error">This browser has nowhere to keep them, so nothing changed.</p>
      </Show>
    </section>
  );
};
