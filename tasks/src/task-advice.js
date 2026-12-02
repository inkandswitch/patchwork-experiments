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
 * and say they are taking (`ranked`), itself among them as it last said: the
 * pool the asker is next to first, then by a hash of the task and each pool,
 * so every task has an order of its own. It ranks once, when it first sees the task listed and its entry
 * says it may take it, and anew when the pools taking change: one it ranked
 * says it has no slots, or one it did not rank says it has some.
 *
 * The pools then take TURNS at the task (`inTurn`), a HOLD_MS each, in that
 * order, round and round, counted from when each ranked. The pool whose turn
 * it is takes the task if it has a free slot. If it is full, its turn passes
 * to the next in the order that is not: at once if it was full before the
 * task was seen, and a HOLD_MS after it said so if it has become full since,
 * since it may be full with this very task, its run still on its way. So one pool
 * at a time may take a given task, each task has its own order, a free slot
 * is not kept waiting for a full pool, and nobody is left out. A pool says it
 * has no slots (not taking) until it has listened to a queue for LISTEN_MS,
 * and ranks nothing until then; and as its last word there.
 *
 * What is left: pools rank at the moments they each first see a task, a
 * crossing or two apart, and from words that were still on their way, so two
 * may now and then be in turn at once. They resolve as the rules say.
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

/** Whether a pool, as it last said of itself, has a slot free. @param {Candidate} it */
const hasFree = (it) => Number(it.busy) < Number(it.slots);

/**
 * The order in which `pools` take turns at the task: every pool that is
 * taking (it says it has slots; one that says none is left out), `near`
 * first if it is there, then by `preferenceHash` with the task's url, highest
 * first, the smaller name first where two are equal. The caller passes the
 * pools that have what the task needs, as each last said of itself on the
 * queue's channel (the caller too), and leaves out any not heard for
 * LAPSE_MS. The order depends on the set alone, never on the list's order
 * or on how busy each pool is, and leaving a pool out leaves the others in
 * the same order, so pools that have heard the same pools rank the same.
 *
 * How busy a pool is does not move it in the order: tasks ranked at one
 * moment would all be given to whichever pool was free just then. A pool
 * that is full keeps its place, and its turn passes on (`inTurn`).
 * @param {string} taskUrl
 * @param {string | null | undefined} near
 * @param {Candidate[]} pools
 * @returns {string[]}
 */
export function ranked(taskUrl, near, pools) {
  const taking = [...new Set(pools.filter((it) => typeof it?.pool === 'string' && Number(it.slots) > 0).map((it) => it.pool))];
  const hashes = new Map(taking.map((pool) => [pool, preferenceHash(taskUrl, pool)]));
  return taking.sort(
    (a, b) =>
      Number(b === near) - Number(a === near) || /** @type {number} */ (hashes.get(b)) - /** @type {number} */ (hashes.get(a)) || (a < b ? -1 : 1),
  );
}

/**
 * Whose turn it is at a task, `waited` ms after it was ranked in `order`:
 * turns are a HOLD_MS each and go round the order for ever, and the turn of
 * a pool that has no free slot (as `free` says: what it last said, and
 * whether it is still heard) passes at once to the next in the order that
 * has one. Null where none has. So a free slot is not left idle for a full
 * pool's turn, and still one pool at a time may take the task.
 * @param {string[]} order
 * @param {number} waited
 * @param {(pool: string) => boolean} free
 * @returns {string | null}
 */
export function inTurn(order, waited, free) {
  const turn = Math.floor(Math.max(0, waited) / HOLD_MS) % Math.max(1, order.length);
  for (let i = 0; i < order.length; i++) {
    const pool = order[(turn + i) % order.length];
    if (free(pool)) {
      return pool;
    }
  }
  return null;
}

/**
 * Which of `pools` should take the task now: the first in `ranked` order
 * that has a free slot, or null where none has.
 * @param {string} taskUrl
 * @param {string | null | undefined} near
 * @param {Candidate[]} pools
 * @returns {string | null}
 */
export function preferred(taskUrl, near, pools) {
  const free = new Set(pools.filter((it) => typeof it?.pool === 'string' && Number(it.slots) > 0 && hasFree(it)).map((it) => it.pool));
  return ranked(taskUrl, near, pools).find((pool) => free.has(pool)) ?? null;
}
