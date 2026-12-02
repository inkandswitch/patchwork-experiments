/**
 * task-advice.js — which of several pools that may take a task goes first.
 *
 * None of this is a rule. task-rules.js says when a pool MAY take a task, and
 * what happens when two do (the later run gives way). This file is how pools
 * try not to: each ranks the pools it has heard, by words alone, and takes
 * its turn. Take it away and the system means the same and wastes more work;
 * change it and no document reads differently. So it is kept apart, to be
 * read after the rules, and measured (probes/burst-sim).
 *
 * A pool RANKS the pools heard serving a queue that have what a task needs
 * (`ranked`) by the free slots each last said it had there, its own last
 * word included. The first is preferred; where none is ranked, a pool that
 * said it has slots and hears no other that has is first. It ranks once,
 * when it first sees the task listed and its entry says it may take it, and
 * anew when a pool ranked before it says it has no slots. Ranked n-th from
 * 0, it takes the task n HOLD_MS after it ranked, when it has a free slot,
 * but from a HOLD_MS later only once all ranked have had a turn or no other
 * has slots; unranked, after them all, a HOLD_MS at least. A pool says it has
 * no slots (not taking) until it has listened to a queue for LISTEN_MS, and
 * as its last word there. Two pools that both take resolve as the rules say.
 */

import { BEAT_MS } from './task-rules.js';

/**
 * How long a pool that is not a task's preferred pool waits, from first
 * seeing the task takeable, before taking it: two slow crossings of the sync
 * server (750 ms each), the listing's to the preferred pool and its run's
 * back, so that the preferred pool's run is normally here first.
 */
export const HOLD_MS = 1_500;

/**
 * How long a pool listens to a queue's channel before it says it has slots
 * there, and so may be ranked for a task: a beat, in which every other pool
 * serving the queue says so, and a crossing more for the last of those words
 * to arrive.
 */
export const LISTEN_MS = BEAT_MS + 500;

const UTF8 = new TextEncoder();

/**
 * FNV-1a, 32 bits, over the UTF-8 bytes of `text`, as an unsigned number.
 * @param {string} text
 */
export function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (const byte of UTF8.encode(text)) {
    hash = Math.imul(hash ^ byte, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * A number for a task and a pool, the same on every device: FNV-1a over the
 * task's url, a NUL and the pool's name, then MurmurHash3's 32-bit finaliser.
 * FNV-1a alone favours one pool of three whose names differ from the others'
 * early on; the finaliser spreads every bit, so each pool is preferred for
 * its share of tasks. It uses only UTF-8 bytes, `Math.imul` and unsigned
 * shifts, which every JavaScript engine computes alike.
 * @param {string} taskUrl
 * @param {string} pool
 */
export function preferenceHash(taskUrl, pool) {
  let hash = fnv1a(`${taskUrl}\0${pool}`);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

/**
 * A pool heard serving a queue, with what it said of itself.
 * @typedef {{ pool: string, has?: string[], slots: number, busy: number }} Candidate
 */

/**
 * The order in which `pools` may take the task: those with a free slot (busy
 * below slots; a pool that says it has no slots never has one), `near` first
 * if it is one of them, then by `preferenceHash` with the task's url, highest
 * first, the smaller name first where two are equal. The caller passes the
 * pools that have what the task needs, as each last said of itself on the
 * queue's channel (the caller too), and leaves out any not heard for
 * LAPSE_MS. The order depends on the set alone, never on the list's order,
 * and leaving a pool out leaves the others in the same order, so pools that
 * have heard the same pools rank them the same.
 * @param {string} taskUrl
 * @param {string | null | undefined} near
 * @param {Candidate[]} pools
 * @returns {string[]}
 */
export function ranked(taskUrl, near, pools) {
  const free = [...new Set(pools.filter((it) => typeof it?.pool === 'string' && Number(it.busy) < Number(it.slots)).map((it) => it.pool))];
  const hashes = new Map(free.map((pool) => [pool, preferenceHash(taskUrl, pool)]));
  return free.sort(
    (a, b) =>
      Number(b === near) - Number(a === near) || /** @type {number} */ (hashes.get(b)) - /** @type {number} */ (hashes.get(a)) || (a < b ? -1 : 1),
  );
}

/**
 * Which of `pools` should take the task: the first `ranked` names, or null
 * where none has a free slot.
 * @param {string} taskUrl
 * @param {string | null | undefined} near
 * @param {Candidate[]} pools
 * @returns {string | null}
 */
export function preferred(taskUrl, near, pools) {
  return ranked(taskUrl, near, pools)[0] ?? null;
}
