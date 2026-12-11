// The task system as one module: the asker's client, the rules it applies,
// the helpers for a run kept in a document of its own, and how a task's
// progress is read. It is what the library `tasks-next` gives (TASKS_LIBRARY
// in ids.ts), in a page and in every pool, and what dist-node/task-client.mjs
// is for a Node program that is not a pool. The types that more than one of
// them names are the same types, named here once.
/**
 * @typedef {import('./task-rules.js').Task} Task
 * @typedef {import('./task-rules.js').Queue} Queue
 * @typedef {import('./task-rules.js').Run} Run
 * @typedef {import('./task-rules.js').LogLine} LogLine
 * @typedef {import('./task-rules.js').TaskState} TaskState
 * @typedef {import('./task-client.js').Serving} Serving
 * @typedef {import('./progress.js').ProgressParts} ProgressParts
 */
export * from './task-client.js';
export * from './messages.js';
export * from './task-rules.js';
export * from './task-advice.js';
export * from './task-runs.js';
export * from './progress.js';

import { readBrowserPoolId } from './browser/pool-id';

/**
 * This browser's pool id, as its pool host keeps it (browser/pool-id.ts), so
 * a view can mark the pool that is this browser's among those serving a
 * queue. Null where there is none yet, and wherever there is no browser
 * profile to have one: Node, a worker, a page that cannot use localStorage
 * and holds no pool. Only reads, and never throws.
 * @returns {string | null}
 */
export function poolIdHere() {
  try {
    const id = readBrowserPoolId();
    return typeof id === 'string' && id !== '' ? id : null;
  } catch {
    return null;
  }
}
