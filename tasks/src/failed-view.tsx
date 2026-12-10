// What a view of this package shows when something in it throws: what went
// wrong, in the page and in the console, and that it tries again, where it
// used to show nothing at all (a blank page that said nothing of why). It
// tries again because what threw is often a document not yet arrived.

import { onCleanup } from 'solid-js';

/** How long a view that threw waits before it tries again. */
export const RETRY_MS = 2000;

/**
 * For an ErrorBoundary's fallback: says what went wrong and tries again in
 * RETRY_MS. Made once per boundary (not in its props, which Solid reads
 * again at every error), so that it knows what it said last.
 */
export function failedView(what: string) {
  const said = sayingOnce();
  return (error: unknown, reset: () => void) => {
    const timer = setTimeout(reset, RETRY_MS);
    onCleanup(() => clearTimeout(timer));
    const message = error instanceof Error ? error.message : String(error);
    const fresh = said(message);
    if (fresh) console.error(`tasks: showing ${what} failed`, error);
    return (
      <div class="tq tq-failed" role={fresh ? 'alert' : undefined}>
        <p class="tq-failed-what">Something went wrong showing {what}.</p>
        <p class="tq-failed-why">{message}</p>
        <p class="tq-muted">Trying again in a moment.</p>
      </div>
    );
  };
}

/**
 * Whether a failure is news, for a fallback to call as it is shown: a failure
 * that stays through tries is said once, not again at every try (in the
 * console, and to a screen reader as an alert); one that comes back after the
 * view has recovered is said again. A try that fails again shows the fallback
 * in the same tick its last one is cleaned up; one that recovers does not.
 */
export function sayingOnce(): (message: string) => boolean {
  let said: string | null = null;
  let shown = false;
  return (message) => {
    const fresh = message !== said;
    said = message;
    shown = true;
    onCleanup(() => {
      shown = false;
      queueMicrotask(() => {
        if (!shown) said = null;
      });
    });
    return fresh;
  };
}
