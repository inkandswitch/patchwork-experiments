// How far along a run is, as its code says (progress.js): its sentence, and a
// thin bar for its fraction where it gives one. Shown where a run is shown:
// the badge's popover and the queue's page.

import { createSignal, onCleanup, Show } from 'solid-js';
import type { AutomergeUrl, Repo } from '@automerge/automerge-repo/slim';
import { listen } from './messages.js';
import { progressParts, type ProgressParts } from './progress.js';

/** A fraction as people read one: "40%", and "<1%" rather than a 0 that would say nothing has been done. */
export function percent(fraction: number): string {
  const whole = Math.round(fraction * 100);
  return whole === 0 && fraction > 0 ? '<1%' : `${whole}%`;
}

/** Progress in words: the code's sentence, with the fraction after it, or the fraction alone. */
export function progressWords(parts: ProgressParts): string {
  const fraction = parts.fraction === undefined ? null : percent(parts.fraction);
  return [parts.says, fraction].filter(Boolean).join(' · ');
}

/** A thin bar for a fraction, read out as the words beside it already say. */
export const ProgressBar = (props: { fraction: number | undefined }) => (
  <Show when={props.fraction !== undefined}>
    <span class="tq-bar" aria-hidden="true">
      <span class="tq-bar-fill" style={{ 'inline-size': `${Math.max(2, (props.fraction ?? 0) * 100)}%` }} />
    </span>
  </Show>
);

/**
 * What a run's code last said of its progress, heard as it says it: on the
 * task's channel, where its pool sends it at most every 100 ms, and on this
 * browser's own channel, so another tab of it hears the same with no server.
 * Only what the run with id `run` says counts: an earlier run of the task may
 * still be heard ending.
 */
export function useRunProgress(repo: Repo, taskUrl: () => AutomergeUrl, run: () => string | undefined) {
  const [parts, setParts] = createSignal<ProgressParts>({});
  let stop = () => {};
  let live = true;
  onCleanup(() => {
    live = false;
    stop();
  });
  void Promise.resolve()
    .then(() => repo.find(taskUrl()))
    .then(
    (handle) => {
      if (!live) return;
      stop = listen(handle, (message: any) => {
        if (message?.type !== 'task progress' || message.run !== run() || !('progress' in message)) return;
        setParts(progressParts(message.progress));
      });
    },
    () => {
      // a task whose document is not here says nothing; its row says what it can
    },
  );
  return parts;
}
