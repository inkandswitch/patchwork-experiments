/**
 * task-client.js — asking a queue for a task, stopping it, and following what becomes of it.
 *
 * Everything here is a read or a write of a queue's document and a task's
 * document, or listening on their channels; nothing is sent to anyone. So it
 * works from any Repo that can reach those documents, in a page, a worker or
 * Node, whether or not a pool runs on the same machine. The rules it applies
 * are task-rules.js's. Other packages get both from the registry (client.js).
 *
 * How the task system's messages travel is messages.js's. For a page, this
 * file also holds where
 * a person's list of served queues and their own queue are kept, made
 * (`ownQueue`, `tasksStorage`), and how a tool there has work
 * done and follows and stops it (`doWork`, `watchWork`, `stopWork`).
 */

import {
  LAPSE_MS,
  MAX_LOG_LINES,
  checkKey,
  checkAtOnce,
  checkNeeds,
  delistTask,
  endingRun,
  entryAt,
  Hearing,
  holder,
  isFinished,
  isWanted,
  listTask,
  mayRelist,
  rulesNeed,
  named,
  recordsOf,
  stopTask,
  taskError,
  taskResult,
  taskState,
} from './task-rules.js';

import { listen } from './messages.js';

/** @typedef {import('./task-rules.js').Task} Task */
/** @typedef {import('./task-rules.js').Queue} Queue */
/** @typedef {import('./task-rules.js').Run} Run */
/** @typedef {import('./task-rules.js').LogLine} LogLine */
/** @typedef {import('./task-rules.js').TaskState} TaskState */

// Where a task's code is

const AUTOMERGE_DOC = /^automerge:[1-9A-HJ-NP-Za-km-z]{16,64}(#[^/?#]+)?$/;

/**
 * An import URL that names a file in a package kept in automerge.
 * @typedef {object} AutomergeImport
 * @property {string} docUrl  The package's folder doc, as the URL names it: `automerge:<id>`, with `#<heads>` if it says.
 * @property {string} packageUrl  The package, whatever its version: `automerge:<id>`.
 * @property {string | null} heads  The heads it is pinned to, if it is.
 * @property {string} path  The file within the package: `dist/task.js`.
 * @property {string} search  Anything after the path (`?retry=1`), kept as it was.
 */

/**
 * Reads an import URL as a file in an automerge package, or null if it isn't
 * one. Code kept in automerge is reached the way a site reaches it, through
 * its service worker, whose URLs look like
 * `https://site/automerge%3A<package>%23<heads>/dist/task.js`. The origin is
 * not looked at, nor needed: a URL without one reads the same, and means "on
 * whatever site this is".
 * @param {string} importUrl
 * @returns {AutomergeImport | null}
 */
export function parseAutomergeImport(importUrl) {
  let url;
  try {
    url = new URL(importUrl, 'https://nowhere.invalid');
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null;
  }
  const slash = url.pathname.indexOf('/', 1);
  if (slash < 0) {
    return null; // a package, but no file in it
  }
  let docUrl;
  try {
    docUrl = decodeURIComponent(url.pathname.slice(1, slash));
  } catch {
    return null;
  }
  const path = url.pathname.slice(slash + 1);
  if (!AUTOMERGE_DOC.test(docUrl) || !path) {
    return null;
  }
  const hash = docUrl.indexOf('#');
  return {
    docUrl,
    packageUrl: hash < 0 ? docUrl : docUrl.slice(0, hash),
    heads: hash < 0 ? null : docUrl.slice(hash + 1),
    path,
    search: url.search,
  };
}

/**
 * The import URL of `path` in the same package as `fromUrl` (a module's own
 * `import.meta.url`), with no origin, so that it means "this package's file"
 * on whatever machine runs it; null if `fromUrl` is not in a package.
 * @param {string} fromUrl
 * @param {string} path
 * @returns {string | null}
 */
export function inSamePackage(fromUrl, path) {
  const found = parseAutomergeImport(fromUrl);
  return found ? `/${encodeURIComponent(found.docUrl)}/${path}` : null;
}

// Whose documents these are
//
// A queue and a task belong to a person, or to the app, and never to the
// document they do work for. Each says so in its `@patchwork`, with
// `draftContent: false` beside its type: it is not draft content, so drafts
// leave it alone. A queue or a task copied into a draft is one no pool reads.

/** The datatype of a task's document, as `ask` makes it. */
export const TASK_DATATYPE_ID = 'task-next';

/**
 * Writes `draftContent: false` into a document's `@patchwork`, unless it is
 * there already: at most one write, and none to a `@patchwork` that is not a
 * map. Call it inside a change to the document. Readers that know nothing of
 * it read the document as before.
 * @param {any} doc
 */
export function markNotDraftContent(doc) {
  const about = doc['@patchwork'];
  if (about === undefined) {
    doc['@patchwork'] = { draftContent: false };
  } else if (about && typeof about === 'object' && about.draftContent !== false) {
    about.draftContent = false;
  }
}

/** Whether a document says it is not draft content. @param {unknown} doc */
export const isNotDraftContent = (doc) =>
  /** @type {any} */ (doc)?.['@patchwork']?.draftContent === false;

// Asking

/**
 * @typedef {object} Ask
 * @property {string} importUrl  Where the task's code is: anything `import()` takes. A module whose default export is a function of `(input, ctx)`.
 * @property {unknown} [input]  What to hand it. Anything JSON can carry.
 * @property {string} [key]  What makes this the same task as another: asking twice under one key, while the first has not ended, is asking once. Left out, the task gets a key of its own.
 * @property {string[]} [needs]  What a machine must have to run it: plain labels (`unix`, `node`, `browser`, `pool:<id>` for one machine in particular). Only a pool that has every one takes it; until one serves the queue, it waits.
 * @property {string} [near]  The id of the pool the asker is next to: that pool takes it at once whenever it may, and the others hold back for it (see `ranked` and `inTurn` in task-advice.js).
 * @property {number} [atOnce]  How many runs of this code one machine may have going on at once: 1 for code that holds something heavy, such as a model, that a machine should load once. The rest wait for one to end, or go to another machine. Left out, as many as a machine has slots for.
 * @property {string} [title]  A few words a person can read, saying what this task does: "Count block 3 of 10". Written on the task, for the views that list it; no rule reads it. Left out (or blank), the task has none, and views name it by its code.
 */

/** The most of a title that is kept: a few words, not a document. */
const MAX_TITLE_LENGTH = 200;

/**
 * A title as it is written on a task: trimmed and cut to MAX_TITLE_LENGTH;
 * null for anything that is not a string with words in it.
 * @param {unknown} title
 * @returns {string | null}
 */
function titleOf(title) {
  if (typeof title !== 'string') {
    return null;
  }
  const trimmed = title.trim().slice(0, MAX_TITLE_LENGTH).trimEnd();
  return trimmed === '' ? null : trimmed;
}

const copy = (/** @type {unknown} */ value) =>
  value === undefined ? null : JSON.parse(JSON.stringify(value));

/**
 * How long `ask` and `cancel` wait for a listed task whose document is not
 * here yet (`findWhenThere`): five tries, about a lapse in all. A queue's
 * entry and the task it names travel separately, and the entry can arrive
 * first; "not here" is then "not here yet", not "gone".
 */
const ARRIVING = { tries: 5, each: 3_000 };

/**
 * Asks `queueUrl` for a task. If the key names a task that has not ended,
 * that is the task, and nothing new is made.
 *
 * Two askers at once each list their own; the merge keeps one, and both find
 * the same task under the key from then on. Which is why the task this
 * returns is only where the key pointed when asked: follow the key (`watch`,
 * `run`), not the url. The task asked once keeps the needs (and `atOnce`,
 * and `title`) it was asked with.
 *
 * A key whose task's document is not here yet is waited on (ARRIVING)
 * before anything is decided, so asking can take that long.
 *
 * Throws, writing nothing, for a key that cannot be one, for needs that are
 * not a list of labels, for a `near` that is not a pool's id, and for an
 * `atOnce` that is not a whole number above 0.
 * @param {any} repo
 * @param {string} queueUrl
 * @param {Ask} ask
 * @returns {Promise<{ key: string, taskUrl: string }>}
 */
export async function ask(repo, queueUrl, { importUrl, input, key, needs, near, atOnce, title }) {
  const jobKey = key ?? crypto.randomUUID();
  checkKey(jobKey);
  checkNeeds(needs);
  checkAtOnce(atOnce);
  if (near !== undefined && near !== null && typeof near !== 'string') {
    throw new Error("`near` names a pool by its id, a string.");
  }
  // asked under these rules, it needs a pool that has them (nothing, under the first)
  needs = [...new Set([...(needs ?? []), ...rulesNeed()])];
  const queue = await repo.find(queueUrl);
  const listed = entryAt(queue.doc(), jobKey);
  /** @type {string | undefined} */
  let over;
  if (listed) {
    // The task the key names is the one while it is still wanted. A document
    // that is no task at all and a task some record has ended are listed
    // over. One that is not here yet is waited for first: listing over it
    // would take the key from a task someone else asked for a moment ago,
    // and whoever is running that would have to give way. Only one that has
    // still not come by then is listed over: nobody here could run it either.
    const wanted = await findWhenThere(repo, listed.taskUrl, ARRIVING).then(
      (/** @type {any} */ handle) => isWanted(handle.doc()),
      () => false,
    );
    if (wanted) {
      return { key: jobKey, taskUrl: listed.taskUrl };
    }
    over = listed.taskUrl;
  }
  // needs, and a title, are written on the task only when there are some: a task without needs needs nothing
  const titled = titleOf(title);
  const task = repo.create({
    '@patchwork': { type: TASK_DATATYPE_ID, draftContent: false },
    ...(titled !== null ? { title: titled } : {}),
    importUrl,
    input: copy(input),
    key: jobKey,
    ...(needs.length > 0 ? { needs: [...needs] } : {}),
    ...(typeof atOnce === 'number' ? { atOnce } : {}),
    runs: [],
  });
  // Saved before the queue names it, so that a pool that sees the entry finds the task.
  await repo.flush([task.documentId]);
  queue.change((/** @type {Queue} */ doc) => {
    listTask(
      doc,
      jobKey,
      { taskUrl: task.url, askedAt: Date.now(), needs, near: near ?? undefined },
      over,
    );
    // (a queue made before queues said so says so once asked)
    markNotDraftContent(doc);
  });
  await repo.flush([queue.documentId]).catch(() => {
    // it is saved a moment later all the same
  });
  return { key: jobKey, taskUrl: queue.doc().jobs[jobKey].taskUrl };
}

/**
 * Asks the task under `key` to stop: appends a stop to its list and takes it
 * off the queue. One that is waiting never starts; one that is running has
 * its signal aborted and its worker ended soon after. False when the key
 * names nothing, or its task had ended already, or its task's document has
 * not reached this Repo after waiting for it (ARRIVING): then nothing is
 * changed, the entry stays, and the stop can be asked again.
 * @param {any} repo
 * @param {string} queueUrl
 * @param {string} key
 * @returns {Promise<boolean>}
 */
export async function cancel(repo, queueUrl, key) {
  const queue = await repo.find(queueUrl);
  const listed = entryAt(queue.doc(), key);
  if (!listed) {
    return false;
  }
  // A stop is a record in the task's own document, so the document has to
  // be here. Its entry can arrive first, so it is waited for. If it has
  // still not come, the entry is left: taking it off would stop nothing, and
  // would hide a task that may be running somewhere.
  const task = await findWhenThere(repo, listed.taskUrl, ARRIVING).catch(() => null);
  if (!task) {
    return false;
  }
  let stopped = false;
  task.change((/** @type {Task} */ doc) => {
    stopped = stopTask(doc, { id: crypto.randomUUID(), at: Date.now() });
  });
  queue.change((/** @type {Queue} */ doc) => delistTask(doc, key, listed.taskUrl));
  await repo.flush([task.documentId, queue.documentId]).catch(() => {});
  return stopped;
}

// Following

/**
 * A task asked for by key, as someone following it sees it.
 * @typedef {object} TaskView
 * @property {string} key
 * @property {TaskState | 'missing'} state  `missing`: the key names nothing, and this watcher never saw it name a task.
 * @property {string | null} taskUrl
 * @property {string | null} importUrl
 * @property {string | null} title  The few words it was asked with (`title` on an ask), if any.
 * @property {unknown} input
 * @property {unknown} progress  What its code last reported, while it runs. Heard, not read: null until its pool next says.
 * @property {LogLine[]} logs  The log of the run that has it, as far as it has been heard; once it has ended, of the run that ended it.
 * @property {unknown} result  Its result, once it has succeeded.
 * @property {string | null} error  Why it failed, once it has.
 * @property {Run[]} runs
 */

/**
 * Calls `onChange` with the task under `key` now, and again whenever
 * anything about it changes or is heard. It follows the key: whichever task
 * the key names, and when the key names nothing, the last task it named
 * (`from`, to begin with, if given). Returns how to stop.
 *
 * With `keep`, the watcher is someone waiting for the task: if its key comes
 * to name nothing while the task is still wanted and unheard, it is listed
 * again (see `mayRelist`).
 *
 * With `only`, it follows `from` and never the key: for a task its queue no
 * longer lists (see queue-history.js), whose key may name another by now.
 *
 * It reports nothing until it has the queue's document, asking for it again
 * every two seconds: what the key names can only be read there, and
 * `missing` from here always means the queue said so. A page that must say
 * something sooner about a person's own work follows it with `watchWork`.
 * @param {any} repo
 * @param {string} queueUrl
 * @param {string} key
 * @param {(view: TaskView) => void} onChange
 * @param {{ keep?: boolean, from?: string, only?: boolean }} [options]
 * @returns {() => void}
 */
export function watch(repo, queueUrl, key, onChange, options = {}) {
  let stopped = false;
  /** @type {any} */ let queue;
  /** @type {any} */ let task;
  /** @type {string | null} */ let following = null;
  /** @type {string | null} */ let last = options.from ?? null;
  /** @type {(() => void) | undefined} */ let unlisten;
  /** How to stop looking for the task followed. */ let unfind = () => {};
  /** @type {ReturnType<typeof setTimeout> | undefined} */ let lapse;
  /** @type {number | null} */ let noneSince = null;
  // What has been heard of the runs of the task followed. Each task has its
  // own: a copy of a task carries the original's runs, names and all.
  let hearing = new Hearing();
  /**
   * What has been heard from each run of the task followed, by run. Kept per
   * run because two runs can be heard at once (two pools took the task
   * together, and the later has not yet given way), and the view shows the
   * one that has the task.
   * @type {Map<string, { progress: unknown, logs: LogLine[] }>}
   */
  let said = new Map();

  /** @type {string | null} */ let reported = null;

  const report = (/** @type {unknown} */ onTimer) => {
    if (stopped) {
      return;
    }
    clearTimeout(lapse);
    /** @type {Queue | undefined} */ const jobs = queue?.doc();
    /** @type {Task | undefined} */ const doc = task?.doc();
    hearing.saw(recordsOf(doc));
    const is = following ? named(jobs, key, following) : 'none';
    if (is !== 'none') {
      noneSince = null;
    } else if (queue && noneSince === null) {
      noneSince = Date.now();
    }
    if (options.keep && following && doc && noneSince !== null) {
      if (mayRelist(doc, is, hearing.heard, noneSince, Date.now())) {
        const again = following;
        noneSince = null;
        queue.change((/** @type {Queue} */ q) =>
          listTask(q, key, { taskUrl: again, askedAt: Date.now(), needs: doc.needs }),
        );
      }
    }
    const state = following ? taskState(doc, hearing.heard) : 'missing';
    // Looked at again when what is heard may have lapsed: a run that falls
    // silent changes nothing, so nothing else would bring the watcher back.
    if (following && !isFinished(state)) {
      lapse = setTimeout(report, LAPSE_MS / 4, true);
    }
    if (onTimer === true && state === reported) {
      return; // nothing has lapsed
    }
    reported = state;
    const by = endingRun(doc);
    const has = holder(doc, hearing.heard);
    const live = has ? said.get(has.id) : undefined;
    onChange({
      key,
      state,
      taskUrl: following,
      importUrl: doc?.importUrl ?? null,
      title: typeof doc?.title === 'string' && doc.title.trim() ? doc.title.trim() : null,
      input: doc?.input,
      progress: live ? live.progress : null,
      logs: by ? (by.logs ?? []) : live ? live.logs : [],
      result: state === 'succeeded' ? taskResult(doc) : undefined,
      error: taskError(doc, hearing.heard),
      runs: recordsOf(doc),
    });
  };

  const changed = () => report(false);

  const unfollow = () => {
    unfind();
    task?.off('change', changed);
    unlisten?.();
    unlisten = undefined;
    task = undefined;
    said = new Map();
    hearing = new Hearing();
  };

  const follow = () => {
    const listed = options.only ? null : entryAt(queue?.doc(), key);
    if (listed) {
      last = listed.taskUrl;
    }
    if (last !== following) {
      unfollow();
      following = last;
      const wanted = following;
      if (wanted) {
        unfind = findWhileWanted(repo, wanted, () => !stopped && following === wanted, (found) => {
          task = found;
          found.on('change', changed);
          unlisten = listen(found, (message) => {
            if (message?.type !== 'task progress' || typeof message.run !== 'string') {
              return;
            }
            hearing.heardFrom(message.run);
            const was = said.get(message.run);
            // anyone who can read the task can send on its channel, so lines that are not a list are not lines
            const logs = Array.isArray(message.logs) ? message.logs : [];
            said.set(message.run, {
              progress: 'progress' in message ? message.progress : was ? was.progress : null,
              logs: [...(was?.logs ?? []), ...logs].slice(-MAX_LOG_LINES),
            });
            report(false);
          });
          report(false);
        });
      }
    }
    report(false);
  };

  const unfindQueue = findWhileWanted(repo, queueUrl, () => !stopped, (found) => {
    queue = found;
    found.on('change', follow);
    follow();
  });

  return () => {
    stopped = true;
    unfindQueue();
    clearTimeout(lapse);
    queue?.off('change', follow);
    unfollow();
  };
}

/** What waiting for a task (`doWork`, `run`) rejects with when it was stopped. */
export const CANCELLED = 'The task was cancelled';

/** What waiting for a task rejects with when the waiting was given up (`until`) and the task goes on. */
export const NOT_WAITED_FOR = 'The task is no longer waited for; it goes on';

/**
 * Asks for a task and waits for it: resolves to its result when it succeeds,
 * rejects when it fails or is cancelled. `onProgress` hears every change on
 * the way. While it waits it keeps the task listed (see `watch`).
 * @param {any} repo
 * @param {string} queueUrl
 * @param {Ask} request
 * @param {(view: TaskView) => void} [onProgress]
 * @param {AbortSignal} [signal]  aborting it stops the task (`cancel`), and this then rejects; aborted already, nothing is asked
 * @param {AbortSignal} [until]  aborting it stops the waiting and nothing else: this rejects with NOT_WAITED_FOR, `onProgress` hears no more, and the task goes on, to be followed again under its key (`watch`). Nobody then lists it again if its entry is lost (see `watch`'s `keep`).
 * @returns {Promise<unknown>}
 */
export async function run(repo, queueUrl, request, onProgress, signal, until) {
  if (signal?.aborted) {
    throw new Error(CANCELLED);
  }
  const { key, taskUrl } = await ask(repo, queueUrl, request);
  return new Promise((resolve, reject) => {
    const stopIt = () => void cancel(repo, queueUrl, key).catch(() => {});
    const leave = () => {
      signal?.removeEventListener('abort', stopIt);
      stop();
      reject(new Error(NOT_WAITED_FOR));
    };
    const stop = watch(
      repo,
      queueUrl,
      key,
      (view) => {
        onProgress?.(view);
        if (!isFinished(view.state)) {
          return;
        }
        signal?.removeEventListener('abort', stopIt);
        until?.removeEventListener('abort', leave);
        stop();
        if (view.state === 'succeeded') {
          resolve(view.result);
        } else {
          reject(
            new Error(
              view.state === 'cancelled' ? CANCELLED : (view.error ?? 'The task failed'),
            ),
          );
        }
      },
      { keep: true, from: taskUrl },
    );
    onAbort(signal, stopIt);
    onAbort(until, leave);
  });
}

/**
 * Calls `fn` when `signal` aborts, once: at once if it has already. No
 * signal, no call.
 * @param {AbortSignal | undefined} signal
 * @param {() => void} fn
 */
export function onAbort(signal, fn) {
  if (signal?.aborted) {
    fn();
  } else {
    signal?.addEventListener('abort', fn, { once: true });
  }
}

/**
 * A pool heard serving a queue, as it last said: what it has is only ever
 * labels, and none when it said something else.
 * `contact` is there only when the pool said whose machine it is; `running`,
 * how many of its runs are this queue's, only when it said that.
 * @typedef {{ pool: string, name: string, slots: number, busy: number, running?: number, has: string[], contact?: string }} Serving
 */

/**
 * Calls `onChange` with the pools heard serving `queueUrl` within the lapse,
 * now and whenever that changes: an empty list means nobody is heard, so a
 * task asked of it would wait. A pool whose last word says it has no slots
 * is not taking (it has only begun to listen to the queue, or has stopped
 * serving it), and is not listed. With `local: false`, only what reaches
 * `repo` itself is heard (see `listen`). Returns how to stop.
 * @param {any} repo
 * @param {string} queueUrl
 * @param {(pools: Serving[]) => void} onChange
 * @param {{ local?: boolean, finishing?: boolean }} [options]  `finishing`: list too a pool
 *   that takes nothing new (paused, or on older rules than the queue's) but is still running
 *   some of the queue's tasks, with `slots` 0 — for pages that show who runs what
 * @returns {() => void}
 */
export function served(repo, queueUrl, onChange, options = {}) {
  let stopped = false;
  /** @type {(() => void) | undefined} */ let unlisten;
  /** @type {ReturnType<typeof setTimeout> | undefined} */ let timer;
  /** @type {Map<string, Serving & { at: number }>} */
  const pools = new Map();
  let reported = '';

  const report = () => {
    if (stopped) {
      return;
    }
    clearTimeout(timer);
    const now = Date.now();
    for (const [id, pool] of pools) {
      if (now - pool.at >= LAPSE_MS) {
        pools.delete(id);
      }
    }
    const list = [...pools.values()]
      .map(({ pool, name, slots, busy, running, has, contact }) => ({
        pool,
        name,
        slots,
        busy,
        ...(running === undefined ? {} : { running }),
        has,
        ...(contact ? { contact } : {}),
      }))
      .sort((a, b) => (a.pool < b.pool ? -1 : 1));
    const json = JSON.stringify(list);
    if (json !== reported) {
      reported = json;
      onChange(list);
    }
    if (pools.size > 0) {
      // looked at again when the pool heard longest ago would lapse
      const oldest = Math.min(...[...pools.values()].map((pool) => pool.at));
      timer = setTimeout(report, Math.max(0, oldest + LAPSE_MS - now) + 1);
    }
  };

  onChange([]);
  reported = '[]';
  const unfind = findWhileWanted(repo, queueUrl, () => !stopped, (queue) => {
    unlisten = listen(
      queue,
      (message) => {
        if (message?.type !== 'serving' || typeof message.pool !== 'string') {
          return;
        }
        const finishing = options.finishing && Number.isInteger(message.running) && message.running > 0;
        if (!(Number(message.slots) > 0) && !finishing) {
          pools.delete(message.pool);
          report();
          return;
        }
        pools.set(message.pool, {
          pool: message.pool,
          name: String(message.name ?? ''),
          slots: Math.max(0, Number(message.slots) || 0),
          busy: Number(message.busy) || 0,
          ...(Number.isInteger(message.running) && message.running >= 0 ? { running: message.running } : {}),
          has: Array.isArray(message.has) ? message.has.filter((/** @type {unknown} */ label) => typeof label === 'string' && label !== '') : [],
          ...(typeof message.contact === 'string' && message.contact.startsWith('automerge:') ? { contact: message.contact } : {}),
          at: Date.now(),
        });
        report();
      },
      options,
    );
  });

  return () => {
    stopped = true;
    clearTimeout(timer);
    unfind();
    unlisten?.();
  };
}

// A person's queues
//
// Which queues a person's browsers serve, and which queue is their own, are
// kept in the task system's tool storage on their account: a document of its
// own that the account names under `toolStorage[TASKS_STORAGE_ID]`. Patchwork's
// frame makes that document the first time a tool asks its tool-storage
// provider for it, and links it into the account; nothing here writes the
// account. Reading goes straight off the account's map, so that only looking
// makes nothing.
//
// The storage document's root is the list. A served queue is a root key that
// is the queue's url, holding `true`; `own` is a root key holding the url of
// the person's own queue, which is also served. Nothing in it is a container
// a writer has to make first: the root is there from the moment the provider
// makes the document. So writes to different queues never meet, whatever the
// order or timing; writes to one queue's key keep one value, whole (Automerge
// keeps a value written alongside a delete it did not see, so a join outlasts
// a leave made at the same moment). Keys that are not queue urls (the
// provider's `@patchwork`, `own`) are never read as queues.
//
// Own is made once, with the storage document: the first `ownQueue` that
// finds none makes the queue and writes `own` and the queue's key in one
// change, and nothing rewrites `own` after.
//
// One gap is accepted. Two first uses that have not yet met (two devices or
// tabs, offline from each other) each make a storage document, or each make
// an own queue: one wins on every replica, and what was written into the
// other is not seen. It is an open problem for the Automerge team (the
// write-up "Concurrent First Creation"); nothing here repairs it.

/** The tool id the task system's storage is kept under on an account (`account.toolStorage[TASKS_STORAGE_ID]`). */
export const TASKS_STORAGE_ID = 'tasks-next';

/** The datatype of a queue made by the tasks package (and by `ownQueue`). */
export const QUEUE_DATATYPE_ID = 'task-queue-next';

/** The title of a queue of one's own: it is only ever shown to its owner. */
export const OWN_QUEUE_TITLE = 'My tasks';

/** How long a page waits for its frame's tool-storage provider to answer before saying there is none. */
export const PROVIDER_WAIT_MS = 5_000;

/**
 * The task system's storage document: each served queue's url as a key of
 * its own, holding `true`, and `own`, the url of the person's own queue.
 * Write it only through `setServed` and `ownQueue`; read it through
 * `servedOf` and `ownQueueOf`.
 * @typedef {{ own?: string, [key: string]: unknown }} TasksStorage
 */

/** A document's automerge url, with nothing after it: what a queue is named by, wherever one is kept. */
export const AUTOMERGE_URL = /^automerge:[1-9A-HJ-NP-Za-km-z]{16,64}$/;

/** Whether a key of the storage document names a queue: only a document's automerge url does. */
const isQueueKey = (/** @type {unknown} */ key) => typeof key === 'string' && AUTOMERGE_URL.test(key);

/**
 * The url of the task system's storage document an account names, or null
 * if it names none.
 * @param {unknown} account
 * @returns {string | null}
 */
export function storageUrlOf(account) {
  const storage = /** @type {any} */ (account)?.toolStorage;
  if (!storage || typeof storage !== 'object' || !Object.hasOwn(storage, TASKS_STORAGE_ID)) {
    return null;
  }
  const url = storage[TASKS_STORAGE_ID];
  return typeof url === 'string' && url.startsWith('automerge:') ? url : null;
}

/**
 * The queues a storage document says to serve, each under `true`: those
 * written with any truthy value (an old `{ packages }` one included); none
 * for a document that is not there. Only the document's own keys that are
 * queue urls count.
 * @param {unknown} storage
 * @returns {{ [queueUrl: string]: true }}
 */
export function servedOf(storage) {
  if (!storage || typeof storage !== 'object') {
    return {};
  }
  return Object.fromEntries(
    Object.entries(storage)
      .filter(([key, setting]) => isQueueKey(key) && setting)
      .map(([key]) => [key, /** @type {const} */ (true)]),
  );
}

/**
 * The url of the queue a storage document says is this person's own, or null.
 * @param {unknown} storage
 * @returns {string | null}
 */
export function ownQueueOf(storage) {
  const own = storage && typeof storage === 'object' && Object.hasOwn(storage, 'own') ? /** @type {any} */ (storage).own : null;
  return isQueueKey(own) ? own : null;
}

/**
 * Serves a queue (`true`) unless it is served already, or, given null, stops
 * serving it: at most one write, of the queue's own root key. Call it inside
 * a change to the storage document. A queue served already is left as it
 * is: a join then writes nothing, so a leave made at the same moment stands.
 * Throws on a url that is no queue's, so that nothing but a queue is ever
 * written as one.
 * @param {TasksStorage} storage
 * @param {string} queueUrl
 * @param {true | null} setting
 */
export function setServed(storage, queueUrl, setting) {
  if (!isQueueKey(queueUrl)) {
    throw new Error(`${String(queueUrl)} is not a queue's automerge: url`);
  }
  if (setting === null) {
    if (Object.hasOwn(storage, queueUrl)) {
      delete storage[queueUrl];
    }
  } else if (!servedOf(storage)[queueUrl]) {
    storage[queueUrl] = true;
  }
}

/**
 * Asks the providers above `element` for one value of `selector`, by the
 * `patchwork:subscribe` event and port that Patchwork's providers answer
 * (patchwork-providers' `accept`): resolves to the first value sent back, or
 * to undefined if nothing answers within `waitMs`. It unsubscribes either way.
 * @param {any} element
 * @param {{ type: string, [key: string]: unknown }} selector
 * @param {number} waitMs
 * @returns {Promise<unknown>}
 */
function askProvider(element, selector, waitMs) {
  return new Promise((resolve) => {
    const target = element.closest?.('patchwork-view') ?? element;
    const channel = new MessageChannel();
    const port = channel.port2;
    let done = false;
    const finish = (/** @type {unknown} */ value) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      try {
        port.postMessage({ type: 'unsubscribe' });
      } catch {
        // the provider's end is closed already
      }
      port.close();
      resolve(value);
    };
    const timer = setTimeout(() => finish(undefined), waitMs);
    port.onmessage = (/** @type {MessageEvent} */ event) => {
      if (event.data?.type === 'change') {
        finish(event.data.value);
      }
    };
    port.start?.();
    target.dispatchEvent(
      new CustomEvent('patchwork:subscribe', {
        detail: { selector, port: channel.port1 },
        bubbles: true,
        composed: true,
      }),
    );
  });
}

/** The first tool-storage provider in this page, as a frame mounts it, or null (outside a page, or a page with none). */
function firstProvider() {
  return /** @type {any} */ (globalThis).document?.querySelector?.('patchwork-view[component="patchwork-tool-storage-provider"]') ?? null;
}

const PAGE_ONLY = 'Task queues can only be kept from a Patchwork page with your account open.';
const NOWHERE = 'This page has nowhere to keep your task queues, so nothing was changed.';

/**
 * The handle on this person's task storage document, through `repo`, the
 * Repo the page's account is in (the site's). The url the account names is
 * read first. If it names none yet, the frame's tool-storage provider is
 * asked for it, from `element` (the element a tool was mounted on) or, with
 * no element, from the first provider in the page; the provider makes it
 * and links it into the account. The document is found as `findWhenThere`
 * finds one, which waits for it while it has not arrived. Rejects, having
 * written nothing, where there is no account open (outside a page, in Node),
 * where no provider answers within PROVIDER_WAIT_MS (or the page has none),
 * or where the document never comes.
 * @param {any} repo
 * @param {any} [element]
 * @returns {Promise<any>}  a DocHandle of {@link TasksStorage}
 */
export async function tasksStorage(repo, element) {
  const account = /** @type {any} */ (globalThis).accountDocHandle;
  if (!account) {
    throw new Error(PAGE_ONLY);
  }
  let url = storageUrlOf(account.doc?.());
  if (!url) {
    const asker = typeof element?.dispatchEvent === 'function' ? element : firstProvider();
    if (!asker) {
      throw new Error(/** @type {any} */ (globalThis).document ? NOWHERE : PAGE_ONLY);
    }
    const answer = await askProvider(asker, { type: 'patchwork:tool-storage', toolId: TASKS_STORAGE_ID }, PROVIDER_WAIT_MS);
    url = typeof answer === 'string' && answer.startsWith('automerge:') ? answer : null;
  }
  if (!url) {
    throw new Error(NOWHERE);
  }
  const handle = await findWhenThere(repo, url).catch(() => null);
  if (!handle) {
    throw new Error('The list of your task queues could not be found, so nothing was changed.');
  }
  return handle;
}

/**
 * How long this Repo is given to produce a document from what it keeps
 * before the document is taken as not here: what loading it from this
 * browser's storage takes, with room to spare. Nothing here waits longer on
 * a document that has to come over the network.
 */
export const HERE_MS = 1_000;

/**
 * How long a new queue is given to be saved in this Repo's storage before it
 * is named all the same.
 */
const LOAD_MS = 30_000;

/**
 * A new queue in `repo`, titled `title`, saved there before its url is
 * given, unless this Repo's storage has not answered within LOAD_MS: it is
 * given then all the same. Nothing serves it and nothing names it: that is
 * for whoever made it. This is how a tool makes a queue for work that
 * several people share (see `lend`), whose url it keeps in a document of
 * its own. With `for`, the url of that document, the queue says whose work
 * it does (`queueFor`), so a view can name it by that document as it is
 * titled now; a `for` that is not a document's automerge url is left out.
 * @param {any} repo
 * @param {string} title
 * @param {{ for?: string }} [options]
 * @returns {Promise<string>} the queue's url
 */
export async function makeQueue(repo, title, options = {}) {
  const docUrl = options.for;
  return savedQueue(repo, { title, ...(isDocUrl(docUrl) ? { for: docUrl } : {}) });
}

/**
 * A new queue for the work of the document at `docUrl`, as `makeQueue`
 * makes one, but with no title of its own: it is named by that document,
 * as it is titled now, wherever the Tasks views show it (`queueFor`), and
 * so is never left with a name the document no longer has. Where only the
 * queue can be read (Patchwork's own title bar, say) it is a task queue.
 * Rejects, having made nothing, for a `docUrl` that is not a document's
 * automerge url.
 * @param {any} repo
 * @param {string} docUrl
 * @returns {Promise<string>} the queue's url
 */
export async function makeQueueFor(repo, docUrl) {
  if (!isDocUrl(docUrl)) {
    throw new Error(`${String(docUrl)} is not a document's automerge: url`);
  }
  return savedQueue(repo, { for: docUrl });
}

/**
 * Makes a queue with `fields` besides its type and its list, and saves it
 * before its url is given (see `makeQueue`).
 * @param {any} repo
 * @param {{ title?: string, for?: string }} fields
 * @returns {Promise<string>}
 */
async function savedQueue(repo, fields) {
  const queue = repo.create({
    '@patchwork': { type: QUEUE_DATATYPE_ID, draftContent: false },
    ...fields,
    jobs: {},
  });
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  await Promise.race([
    repo.flush([queue.documentId]).catch(() => {
      // it is saved a moment later all the same
    }),
    new Promise((resolve) => (timer = setTimeout(resolve, LOAD_MS))),
  ]);
  clearTimeout(timer);
  return queue.url;
}

/** Whether this is a document's automerge url, with nothing after it. */
const isDocUrl = (/** @type {unknown} */ url) => typeof url === 'string' && AUTOMERGE_URL.test(url);

/**
 * The document a queue's work is for, as its maker said (`makeQueue`'s
 * `for`, `markQueueFor`): its automerge url, or null where the queue names
 * none, or names something that is not a document's url. Advice for people:
 * no rule reads it.
 * @param {unknown} queue  the queue's document
 * @returns {string | null}
 */
export function queueFor(queue) {
  const docUrl = /** @type {any} */ (queue)?.for;
  return isDocUrl(docUrl) ? docUrl : null;
}

/**
 * Says, on a queue made before queues could say it, which document its work
 * is for, and that it is not draft content: finds the queue (as
 * `findWhenThere` does) and writes `for` there, unless it names a document
 * already, which it then keeps, and `draftContent: false`, unless it says so
 * already. Rejects, having written nothing, for a `docUrl` that is not a
 * document's automerge url, or a queue that does not arrive.
 * @param {any} repo
 * @param {string} queueUrl
 * @param {string} docUrl
 * @returns {Promise<void>}
 */
export async function markQueueFor(repo, queueUrl, docUrl) {
  if (!isDocUrl(docUrl)) {
    throw new Error(`${String(docUrl)} is not a document's automerge: url`);
  }
  const queue = await findWhenThere(repo, queueUrl);
  if (queueFor(queue.doc()) !== null && isNotDraftContent(queue.doc())) {
    return;
  }
  queue.change((/** @type {Queue} */ doc) => {
    if (queueFor(doc) === null) {
      doc.for = docUrl;
    }
    markNotDraftContent(doc);
  });
  await repo.flush([queue.documentId]).catch(() => {
    // it is saved a moment later all the same
  });
}

/**
 * The makings going on in this page, by Repo and storage document: one at a
 * time for each, and whoever asks meanwhile shares it. Several things in one
 * page ask for own together (the badge, the pool's component, a tool asking
 * for work); without this each would make a queue and all but one be left
 * unnamed. This is within one page; it repairs nothing between peers.
 * @type {WeakMap<object, Map<string, Promise<string>>>}
 */
const makings = new WeakMap();

/**
 * The url of the person's own queue: the one their storage document names
 * under `own`, made the first time anything asks for it. Nobody presses
 * anything: a page asking for work, the pool's background component and the
 * badge all ask. `repo` is the Repo the page's account is in; the queue is
 * made there too. `element` is where to ask the frame for the task storage
 * when the account names none yet (see `tasksStorage`, whose rejections are
 * the only ones this passes on: no account open, or nowhere to keep the
 * storage).
 *
 * If the storage document names an `own`, that is the answer, once its
 * document is here: a device that has the pointer and not the queue waits for
 * it as `findWhenThere` waits. If it names none, a queue is made, and `own`
 * and the queue's url key (serving it) are written in one change. Making
 * needs no network. An own queue made before queues said they are not draft
 * content is marked so the first time it is found here: the one write to it.
 * @param {any} repo
 * @param {any} [element]
 * @returns {Promise<string>}
 */
export async function ownQueue(repo, element) {
  const storage = await tasksStorage(repo, element);
  let going = makings.get(repo);
  if (!going) {
    makings.set(repo, (going = new Map()));
  }
  const mine = going;
  let making = mine.get(storage.url);
  if (!making) {
    making = ownIn(repo, storage).finally(() => mine.delete(storage.url));
    mine.set(storage.url, making);
  }
  return making;
}

/**
 * @param {any} repo
 * @param {any} storage  the storage document's handle
 * @returns {Promise<string>}
 */
async function ownIn(repo, storage) {
  if (!ownQueueOf(storage.doc())) {
    const queue = await makeQueue(repo, OWN_QUEUE_TITLE);
    storage.change((/** @type {TasksStorage} */ doc) => {
      if (ownQueueOf(doc)) {
        return; // named while the queue was being saved
      }
      doc.own = queue;
      setServed(doc, queue, true);
    });
  }
  const own = /** @type {string} */ (ownQueueOf(storage.doc()));
  const queue = await findWhenThere(repo, own);
  if (!isNotDraftContent(queue.doc())) {
    // (one made before queues said so says it now, once)
    queue.change(markNotDraftContent);
  }
  return own;
}

// Finding a document that may not have arrived
//
// A document made a moment ago on another machine reaches this one by the
// sync server. A Repo asked for it too early says it is unavailable, and
// goes on saying so each time it is asked until the document comes.

/**
 * Finds a document, asking again while the Repo says it is unavailable or
 * hands it back empty: about half a minute in all with the defaults. No one
 * asking is waited on for longer than `each`. Throws what the last try threw.
 * @param {{ find(url: string): Promise<any> }} repo
 * @param {string} url
 * @param {{ tries?: number, wait?: number, each?: number, sleep?: (ms: number) => Promise<unknown> }} [options]  tries: attempts in all; wait: ms before the first retry, doubling, at most 8 s
 * @returns {Promise<any>} the document's handle
 */
export async function findWhenThere(
  repo,
  url,
  { tries = 8, wait = 500, each = 30_000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {},
) {
  /** @type {unknown} */
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const handle = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${url} did not arrive in ${each} ms`)), each);
        repo.find(url).then(
          (found) => (clearTimeout(timer), resolve(found)),
          (error) => (clearTimeout(timer), reject(error)),
        );
      });
      if (handle?.doc?.()) {
        return handle;
      }
      last = new Error(`${url} came back empty`);
    } catch (error) {
      last = error;
    }
    if (i + 1 < tries) {
      await sleep(Math.min(8_000, wait * 2 ** i));
    }
  }
  throw last;
}

/**
 * Finds a document for whoever follows it, for as long as `wanted()` says it
 * is still wanted: hands its handle to `found`, and while the Repo says it is
 * not here (named before it has got here: not an error so much as "not
 * yet", or not reachable now) asks again every two seconds. Returns how to
 * stop asking.
 * @param {any} repo
 * @param {string} url
 * @param {() => boolean} wanted
 * @param {(handle: any) => void} found
 * @returns {() => void}
 */
function findWhileWanted(repo, url, wanted, found) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */ let retry;
  const load = () => {
    repo.find(url).then(
      (/** @type {any} */ handle) => {
        if (wanted()) {
          found(handle);
        }
      },
      () => {
        if (wanted()) {
          retry = setTimeout(load, 2_000);
        }
      },
    );
  };
  load();
  return () => clearTimeout(retry);
}

// Having work done, from a page
//
// A tool in a page that wants work done asks the person's own queue for it,
// which `ownQueue` makes if there is none, and puts this page in its
// browser's pool if nothing has (`joinPool`), so that a pool there serves
// that queue. It never imports the code itself: whatever runs it is a pool.
// So the work goes on when this page closes, is done once however many
// pages ask for it under one key, a stop ends it for good, and every page of
// the person's sees it (`watchWork`) and can stop it (`stopWork`), from any
// tab or machine.
//
// Work asked of the queue is near this browser's pool, when the page can
// read which that is: that pool takes it at once if it may, and the others
// hold back for it. A pool on another machine can run only code that
// travels: a file in a package kept in automerge, or a `data:` URL. Any other
// url (http://localhost while a tool is developed, a file: url) names code
// that only this machine can reach, so that work is asked with the need
// `pool:<this browser's pool id>`, and only this browser's pool takes it.
//
// Nothing here listens for pools before asking. A page that does not hold
// its browser's pool does not hear the pool through its own Repo (the pool's
// messages reach another tab only on the task system's own channel), but
// what it writes reaches the tab that holds the pool, through the database
// and the heads channel the site's Repos share; so the queue is asked
// whoever is heard, and work that no pool serving it can take waits there
// until one can.

/**
 * Where a browser profile keeps its pool's id, in localStorage. The pool's
 * host writes it, keeping any id that is there already; a page reads it to
 * say which pool it is next to, and writes one only for work whose code
 * cannot travel, before any pool has started here.
 */
export const POOL_ID_KEY = 'patchwork-tasks-pool-id';

/**
 * This browser profile's pool id, if this page can read one; with `make`,
 * one is made and kept under POOL_ID_KEY first if there is none, as the
 * pool's host makes it, which then keeps it. Null outside a browser, where
 * localStorage cannot be used, or, without `make`, before any pool has
 * started here.
 * @param {{ make?: boolean }} [options]
 * @returns {string | null}
 */
function browserPoolIdHere({ make = false } = {}) {
  try {
    const storage = /** @type {any} */ (globalThis).localStorage;
    if (make && storage && !storage.getItem(POOL_ID_KEY)) {
      storage.setItem(POOL_ID_KEY, crypto.randomUUID());
    }
    const id = storage?.getItem(POOL_ID_KEY);
    return typeof id === 'string' && id !== '' ? id : null;
  } catch {
    return null;
  }
}

/**
 * Whether this page can read the browser's pool id, or keep one: its
 * localStorage is there and reads. Writes nothing.
 * @returns {boolean}
 */
function poolIdsKeptHere() {
  try {
    const storage = /** @type {any} */ (globalThis).localStorage;
    if (!storage) {
      return false;
    }
    storage.getItem(POOL_ID_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * The url of the person's own queue, if this Repo has its document, and the
 * storage document that names it, or produces each within HERE_MS (one try
 * of `findWhenThere`, which goes on finding after that, so a later asking may
 * have it); null with no account open, no storage, no own, or a document not
 * had. Only reads.
 * @param {any} repo
 * @returns {Promise<string | null>}
 */
async function ownQueueHere(repo) {
  const here = (/** @type {string} */ url) => findWhenThere(repo, url, { tries: 1, each: HERE_MS }).catch(() => null);
  const storageUrl = storageUrlOf(/** @type {any} */ (globalThis).accountDocHandle?.doc?.());
  const storage = storageUrl ? await here(storageUrl) : null;
  const own = storage ? ownQueueOf(storage.doc()) : null;
  return own && (await here(own)) ? own : null;
}

/** The id of the tasks package's background component, which puts a page in its browser's pool. */
export const POOL_COMPONENT_ID = 'task-pool-next';

/**
 * Puts this page in its browser's pool if nothing has: unless the page has a
 * connected `patchwork-view` of the pool's component already, appends one
 * (drawing nothing), inside the first tool-storage provider, or else the
 * first `repo-provider`, or else the body, for the page's life. Looking and
 * appending are one synchronous step, so two tools asking at once append one.
 * Where the tasks package is not installed the element renders nothing.
 * True when it appended one; nothing to do outside a page.
 * @returns {boolean}
 */
export function joinPool() {
  const page = /** @type {any} */ (globalThis).document;
  if (!page?.querySelector || !page.body) {
    return false;
  }
  if (page.querySelector(`patchwork-view[component="${POOL_COMPONENT_ID}"]`)) {
    return false;
  }
  const view = page.createElement('patchwork-view');
  view.setAttribute('component', POOL_COMPONENT_ID);
  view.style.display = 'contents';
  const parent = firstProvider() ?? page.querySelector('repo-provider') ?? page.body;
  parent.append(view);
  return true;
}

/**
 * Whether a pool on another machine can import this code: a file in a
 * package kept in automerge, or a `data:` URL.
 * @param {string} importUrl
 */
const travels = (importUrl) => parseAutomergeImport(importUrl) !== null || /^data:/i.test(importUrl);

/**
 * Whether this page takes part in its browser's pool: the tasks package has
 * put a pool host in it (`window.patchworkTasks.poolHosts`). False where the
 * package is not installed, so that a tool can say why work waits.
 * @returns {boolean}
 */
export function poolHere() {
  const hosts = /** @type {any} */ (globalThis).patchworkTasks?.poolHosts;
  return !!hosts && typeof hosts === 'object' && Object.keys(hosts).length > 0;
}

// Serving a queue that is not one's own
//
// A queue is a document, and whoever serves it runs the code its tasks
// name. So serving someone's queue is a person's choice, and there are two
// ways to make it. To join it (`joinQueue`) is to serve it from every browser
// of theirs, from now on: it is written in their account, and `leaveQueue`
// takes it out. To
// `lend` is to serve it from this browser, for as long as a page here says
// so: nothing is written anywhere, and when the page goes the lending ends.
// A tool that shares work among the people who have a document open (each
// computing some of a model's scenarios, say) keeps a queue's url in that
// document, asks that queue (`doWork` with `queue`), and lends while it is
// shown, having asked its person first: lending runs, in their browser,
// whatever code those who can write the queue put there.

/**
 * Serves `queueUrl` from every browser of this person's, from now on: writes
 * it into their task storage (`tasksStorage`, which is asked for from
 * `element` if the account has none yet), as the queue browser's Join does.
 * Rejects, having written nothing, as `tasksStorage` does, or for a url that
 * is no queue's.
 * @param {any} repo  the Repo the page's account is in
 * @param {string} queueUrl
 * @param {any} [element]
 * @returns {Promise<void>}
 */
export async function joinQueue(repo, queueUrl, element) {
  const storage = await tasksStorage(repo, element);
  storage.change((/** @type {TasksStorage} */ doc) => setServed(doc, queueUrl, true));
}

/**
 * Stops serving `queueUrl` from this person's browsers: takes it out of
 * their task storage, as the queue browser's Leave does. What is running
 * goes on to its end.
 * @param {any} repo  the Repo the page's account is in
 * @param {string} queueUrl
 * @param {any} [element]
 * @returns {Promise<void>}
 */
export async function leaveQueue(repo, queueUrl, element) {
  const storage = await tasksStorage(repo, element);
  storage.change((/** @type {TasksStorage} */ doc) => setServed(doc, queueUrl, null));
}

/** The shared Web Lock a page holds while it lends this browser to a queue, with the queue's url after it. */
export const LEND_LOCK = 'patchwork-tasks-lend:';

/** Where this origin's pages say that what they lend has changed, so that the page running the pool looks. */
export const LEND_CHANNEL = 'patchwork-tasks-lend';

/**
 * Lends this browser's pool to `queueUrl` until the function it returns is
 * called, or this page goes: the pool serves that queue beside those the
 * person's account lists, in whichever tab runs it. The page says so by
 * holding a shared Web Lock named for the queue, which goes when the page
 * does, with nothing to undo; several pages may lend to one queue, and it is
 * served while any does. It also puts the page in the browser's pool
 * (`joinPool`). Nothing is written to any document.
 *
 * Call it only once the person has agreed: see the comment above. Where
 * there are no Web Locks (or no page), nothing is lent, and the function
 * returned does nothing; `poolHere` says whether a pool can run here at all.
 * Throws for a url that is no queue's.
 * @param {string} queueUrl
 * @returns {() => void}  how to stop lending
 */
export function lend(queueUrl) {
  if (!isQueueKey(queueUrl)) {
    throw new Error(`${String(queueUrl)} is not a queue's automerge: url`);
  }
  const locks = /** @type {any} */ (globalThis).navigator?.locks;
  if (!locks || typeof BroadcastChannel !== 'function') {
    return () => {};
  }
  const channel = new BroadcastChannel(LEND_CHANNEL);
  const changed = () => {
    try {
      channel.postMessage({ queue: queueUrl });
    } catch {
      // nobody to tell: whoever runs the pool looks again within a lapse
    }
  };
  /** @type {() => void} */ let release = () => {};
  const held = new Promise((resolve) => (release = () => resolve(undefined)));
  locks
    .request(`${LEND_LOCK}${queueUrl}`, { mode: 'shared' }, () => {
      changed();
      return held;
    })
    .then(changed, () => {})
    .finally(() => channel.close());
  joinPool();
  let stopped = false;
  return () => {
    if (!stopped) {
      stopped = true;
      release();
    }
  };
}

/**
 * Has work done, as the comment above says: asks the queue `ownQueue` gives
 * (as `run`), making it if there is none, then puts the page in its
 * browser's pool (`joinPool`), and waits for the task. With `queue`, that
 * queue is asked and not the person's own: one that several people serve,
 * whose url a shared document keeps (see `lend`). Nothing else differs. Its key and needs are
 * checked, and so is where its code is, before anything is written. Code
 * that cannot travel is asked with the need `pool:<this browser's pool id>`
 * (where no pool has started yet, the id is made here, as the pool's host
 * would make it, once the queue is had, so a refused asking writes nothing).
 *
 * Resolves to what the code returned; rejects with what it threw, with "The
 * task was cancelled" once `signal` is aborted (aborted while it still looks
 * for the queue, at once, asking nothing), or, with nothing asked, with one
 * sentence saying why no queue could be had: `ownQueue`'s (no account open,
 * nowhere to keep the list of queues, or that list not found), or that code
 * only this machine can reach cannot be asked where this browser keeps no
 * pool id. `onProgress` hears every change of the task, as `run`'s does.
 * Work that no pool serving the queue can take waits there. Aborting `until`
 * gives up the waiting and leaves the task going (NOT_WAITED_FOR, as `run`).
 * @param {any} repo  the Repo the page's account is in
 * @param {Ask} request
 * @param {{ onProgress?: (view: TaskView) => void, signal?: AbortSignal, until?: AbortSignal, queue?: string }} [options]
 * @returns {Promise<unknown>}
 */
export async function doWork(repo, request, { onProgress, signal, until, queue } = {}) {
  if (signal?.aborted) {
    throw new Error(CANCELLED);
  }
  if (request.key !== undefined) {
    checkKey(request.key);
  }
  checkNeeds(request.needs);
  checkAtOnce(request.atOnce);
  const stays = !travels(request.importUrl);
  const noPoolId = () =>
    new Error(
      `This work's code is only on this machine (${schemeOf(request.importUrl)} url), and this browser keeps no id for its pool, so no pool can be asked to run it.`,
    );
  if (stays && !poolIdsKeptHere()) {
    throw noPoolId();
  }
  const own = queue ?? (await unlessStopped(ownQueue(repo), signal));
  let needs = request.needs ?? [];
  let near = request.near ?? browserPoolIdHere() ?? undefined;
  if (stays) {
    // made only now that the queue is had, so a refused asking writes nothing
    const pool = browserPoolIdHere({ make: true });
    if (!pool) {
      throw noPoolId();
    }
    const mine = `pool:${pool}`;
    needs = needs.includes(mine) ? needs : [...needs, mine];
    near = request.near ?? pool;
  }
  joinPool();
  return run(repo, own, { ...request, needs, near }, onProgress, signal, until);
}

/** The scheme of a url, as a person reads it (`http`, `file`), or `this kind of` for one that is not a url. */
function schemeOf(/** @type {string} */ importUrl) {
  const found = /^([a-z][a-z0-9+.-]*):/i.exec(String(importUrl));
  return found ? found[1].toLowerCase() : 'this kind of';
}

/**
 * What `promise` resolves to, or a rejection with "The task was cancelled"
 * as soon as `signal` aborts, whichever comes first.
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<T>}
 */
function unlessStopped(promise, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error(CANCELLED));
    signal?.addEventListener('abort', stop, { once: true });
    promise.then(
      (found) => {
        signal?.removeEventListener('abort', stop);
        resolve(found);
      },
      (error) => {
        signal?.removeEventListener('abort', stop);
        reject(error);
      },
    );
  });
}

/**
 * Calls `onChange` with the work under `key` as this page can know it, now
 * and whenever that changes: the task under the key on the person's own
 * queue, as `watch` gives it. It follows own: the account's pointer to the task
 * system's storage, that document and its `own` are followed as they change.
 * Watching makes nothing.
 *
 * Its state is `missing` when no work under this key is known on a queue of
 * this person's: no account is open, it has no storage, the storage names no
 * own, the key names nothing on own, or own's document has not been had. It always reports
 * promptly: what cannot be told at once (no account, no storage, no own) is
 * reported at once, and own's document not had within LAPSE_MS is reported
 * `missing` and looked for still, its work reported when it comes. When the
 * queue a report came from is no longer followed, what it said is replaced
 * at once.
 *
 * The account is the page's (`accountDocHandle`), read when watching starts.
 * Returns how to stop; nothing is left behind once it is called.
 *
 * With `queue`, the work under the key on that queue is followed, and not on
 * the person's own: as `watch` follows it, which says nothing until it has
 * the queue's document.
 * @param {any} repo  the Repo the page's account is in
 * @param {string} key
 * @param {(view: TaskView) => void} onChange
 * @param {{ queue?: string }} [options]
 * @returns {() => void}
 */
export function watchWork(repo, key, onChange, { queue } = {}) {
  if (queue) {
    return watch(repo, queue, key, onChange);
  }
  let stopped = false;
  const account = /** @type {any} */ (globalThis).accountDocHandle;
  /** @type {string | null} */ let storageUrl = null;
  /** @type {any} */ let storage;
  /**
   * The queue followed, own, while there is one: its url, how to stop
   * following it, and the last view its watch gave (null before the first).
   * @type {{ url: string, unwatch: () => void, view: TaskView | null } | null}
   */
  let followed = null;
  /** How to stop looking for the storage document. */ let unfind = () => {};
  /** @type {ReturnType<typeof setTimeout> | undefined} */ let lapse;
  /** The view last reported: null before any report. @type {TaskView | null} */
  let shown = null;

  // Every `missing` view is the same, whoever made it, so one is reported
  // until something else is.
  /** @param {TaskView} view */
  const report = (view) => {
    clearTimeout(lapse);
    lapse = undefined;
    if (view.state === 'missing' && shown?.state === 'missing') {
      return;
    }
    shown = view;
    onChange(view);
  };

  const missing = () => {
    if (stopped) {
      return;
    }
    report({ key, state: 'missing', taskUrl: null, importUrl: null, title: null, input: undefined, progress: null, logs: [], result: undefined, error: null, runs: [] });
  };

  /** Reports what the queue followed says now, as the comment above says. */
  const decide = () => {
    if (stopped) {
      return;
    }
    const view = followed?.view;
    if (view && view.state !== 'missing') {
      if (view !== shown) {
        report(view);
      }
    } else if (shown || view || !storageUrl || (storage && !followed)) {
      // At once where there is no storage or no own, where own names
      // nothing under the key, and once anything has been reported: what it
      // said came from a queue no longer followed, and is withdrawn now.
      missing();
    } else {
      // Before anything has been reported, own is waited for up to the lapse.
      lapse ??= setTimeout(missing, LAPSE_MS);
    }
  };

  const look = () => {
    if (stopped) {
      return;
    }
    const nextStorage = storageUrlOf(account?.doc?.());
    if (nextStorage !== storageUrl) {
      storage?.off('change', look);
      storage = undefined;
      unfind();
      storageUrl = nextStorage;
      const url = storageUrl;
      if (url) {
        unfind = findWhileWanted(repo, url, () => !stopped && storageUrl === url, (found) => {
          if (!storage) {
            storage = found;
            found.on('change', look);
            look();
          }
        });
      }
    }
    const own = storage ? ownQueueOf(storage.doc()) : null;
    if (followed && followed.url !== own) {
      followed.unwatch();
      followed = null;
    }
    if (own && !followed) {
      /** @type {{ url: string, unwatch: () => void, view: TaskView | null }} */
      const entry = { url: own, unwatch: () => {}, view: null };
      followed = entry;
      entry.unwatch = watch(repo, own, key, (view) => {
        if (!stopped && followed === entry) {
          entry.view = view;
          decide();
        }
      });
    }
    decide();
  };

  account?.on?.('change', look);
  look();

  return () => {
    stopped = true;
    unfind();
    clearTimeout(lapse);
    account?.off?.('change', look);
    storage?.off('change', look);
    followed?.unwatch();
    followed = null;
  };
}

/**
 * Stops the work under `key` on the person's own queue, as `cancel` does, if
 * this Repo holds its document (see `ownQueueHere`).
 * True if a task was stopped; false when there is none to stop: no queue
 * of theirs here, nothing under the key, or a task that had ended already.
 * With `queue`, the work under the key on that queue is stopped, as `cancel`
 * stops it.
 * @param {any} repo  the Repo the page's account is in
 * @param {string} key
 * @param {{ queue?: string }} [options]
 * @returns {Promise<boolean>}
 */
export async function stopWork(repo, key, { queue } = {}) {
  if (queue) {
    return cancel(repo, queue, key).catch(() => false);
  }
  const own = await ownQueueHere(repo);
  return own ? cancel(repo, own, key).catch(() => false) : false;
}
