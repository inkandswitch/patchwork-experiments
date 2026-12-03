// What a queue used to list. A queue lists only the tasks that have not
// ended (task-rules.js): an entry is deleted when its task ends, or written
// over when its key is asked for again. Nothing is lost by that. The queue's
// document keeps every change made to it, and each task keeps its own
// document, so the tasks a queue lately listed are read here from the
// queue's history, and how each went is read from the task.

import * as Automerge from '@automerge/automerge/slim';
import { entryAt, waitingWork } from './task-rules.js';

/** @typedef {import('./task-rules.js').Queue} Queue */

/**
 * A task a queue listed and no longer does.
 * @typedef {object} Delisted
 * @property {string} key  The key it was listed under.
 * @property {string} taskUrl
 * @property {number} askedAt  As its entry said.
 * @property {number} at  When its entry went, by the clock of whoever took it out, in milliseconds. For people.
 */

/**
 * How many changes back to look. A queue's history is as long as its life,
 * and one whose late changes took no entry out (it was renamed over and
 * over, say) would otherwise be read to its beginning each time.
 */
export const LOOK_BACK = 1_000;

/**
 * The tasks `queue` most lately stopped listing, latest first, at most
 * `limit`. A task listed again since is not among them, and one that was
 * listed more than once is there once.
 *
 * Read from the document's changes: one that deletes or writes over a key of
 * `jobs` took an entry out, and the entry is read from the document as it
 * stood just before. `queue` is the document itself, as a handle gives it;
 * anything else has no history, and nothing is found.
 * @param {Queue | undefined} queue
 * @param {number} [limit]
 * @returns {Delisted[]}
 */
export function delisted(queue, limit = 20) {
  const jobs = queue?.jobs ? Automerge.getObjectId(queue.jobs) : null;
  if (!queue || !jobs) {
    return [];
  }
  const listed = new Set(waitingWork(queue).map((work) => work.taskUrl));
  /** @type {Map<string, Delisted>} */ const found = new Map();
  for (const change of latestFirst(queue, LOOK_BACK)) {
    // an operation on a key that had something under it took that out
    const keys = change.ops.filter((op) => op.obj === jobs && op.pred?.length > 0).map((op) => /** @type {string} */ (op.key));
    if (keys.length === 0) {
      continue;
    }
    const before = Automerge.view(queue, change.deps);
    for (const key of keys) {
      const entry = entryAt(before, key);
      if (entry && !listed.has(entry.taskUrl) && !found.has(entry.taskUrl)) {
        found.set(entry.taskUrl, { key, taskUrl: entry.taskUrl, askedAt: entry.askedAt, at: change.time * 1000 });
      }
    }
    if (found.size >= limit) {
      break;
    }
  }
  return [...found.values()].slice(0, limit);
}

/**
 * A document's changes, each before any it was made after and the latest by
 * its maker's clock first, `atMost` of them. Walked back from the heads, so
 * that reading a few costs the same however long the history is: listing
 * every change of a document first costs about 10 ms per thousand.
 * @param {Automerge.Doc<unknown>} doc
 * @param {number} atMost
 */
function* latestFirst(doc, atMost) {
  const seen = new Set(Automerge.getHeads(doc));
  const reached = [...seen].map((hash) => Automerge.inspectChange(doc, hash));
  for (let given = 0; given < atMost && reached.length > 0; given++) {
    // a few at most: as many as were made side by side
    const latest = reached.reduce((best, change, i) => ((change?.time ?? 0) > (reached[best]?.time ?? 0) ? i : best), 0);
    const [change] = reached.splice(latest, 1);
    if (!change) {
      continue;
    }
    yield change;
    for (const hash of change.deps) {
      if (!seen.has(hash)) {
        seen.add(hash);
        reached.push(Automerge.inspectChange(doc, hash));
      }
    }
  }
}
