// Which pool is this browser's, for the pool host and for views that mark it.
// The key it is kept under is the client's, since an asking page reads it there
// to say which pool it is next to.

import { POOL_ID_KEY } from '../task-client.js';

let fallback: string | undefined;

/**
 * This browser profile's pool id: made once and kept in localStorage, so the
 * pool of whichever tab holds the pool's lock next has the same id and
 * records the runs the last one did not finish (lost, or interrupted where
 * that one noted it was ended on purpose: see `notePoolLeft`).
 *
 * Where localStorage cannot be used (blocked site data, a sandboxed frame),
 * each page makes an id of its own. Runs a pool loses are then never recorded
 * lost by anyone: they stay open and unheard, read `stalled`, and are taken
 * again after the lapse.
 */
export function browserPoolId(): string {
  try {
    if (!localStorage.getItem(POOL_ID_KEY)) {
      localStorage.setItem(POOL_ID_KEY, crypto.randomUUID());
    }
    const id = localStorage.getItem(POOL_ID_KEY);
    if (id) {
      return id;
    }
  } catch {
    // no localStorage here: see above
  }
  return (fallback ??= crypto.randomUUID());
}

/** Where a page notes that it ended this profile's pool on purpose. */
const POOL_LEFT_KEY = 'patchwork-tasks-pool-left';

/**
 * Notes, for this profile's next pool, that the pool was ended on purpose
 * (its page was left or frozen): a page going away has no time to have its
 * pool record its runs, and this much it can still write. Where
 * localStorage cannot be used nothing is noted, and those runs read as lost.
 */
export function notePoolLeft(): void {
  try {
    localStorage.setItem(POOL_LEFT_KEY, String(Date.now()));
  } catch {
    // no localStorage here
  }
}

/** Whether this profile's last pool was ended on purpose and no pool has started since. */
export function poolWasLeft(): boolean {
  try {
    return localStorage.getItem(POOL_LEFT_KEY) !== null;
  } catch {
    return false;
  }
}

/** Forgets the note, once a pool has started: from then on, runs left open were not left on purpose. */
export function forgetPoolLeft(): void {
  try {
    localStorage.removeItem(POOL_LEFT_KEY);
  } catch {
    // no localStorage here
  }
}

/** This browser profile's pool id if it has one yet, for marking its pool in a view; never makes one. */
export function readBrowserPoolId(): string | null {
  try {
    return localStorage.getItem(POOL_ID_KEY) ?? fallback ?? null;
  } catch {
    return fallback ?? null;
  }
}

/**
 * A name a person recognises for this browser among the pools serving a
 * queue: the browser and its system, and the start of the pool's id to tell
 * two such browsers apart.
 */
export function browserPoolName(id: string): string {
  const { userAgent } = navigator;
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'A browser';
  const system = /iPhone|iPad/.test(userAgent)
    ? 'iOS'
    : /Android/.test(userAgent)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(userAgent)
        ? 'macOS'
        : /Windows/.test(userAgent)
          ? 'Windows'
          : /Linux|CrOS/.test(userAgent)
            ? 'Linux'
            : null;
  return `${browser}${system ? ` on ${system}` : ''} (${id.slice(0, 4)})`;
}
