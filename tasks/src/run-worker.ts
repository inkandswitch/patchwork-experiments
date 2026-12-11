// A run worker: where a task's code runs, one run at a time. A pool owns it
// and can end it whatever the code is doing, which is why each run worker is
// a thread of its own (a worker thread in Node, a dedicated worker in a
// browser) and not the pool's.
//
// It is told its settings once and then handed jobs one at a time. For each,
// it imports the code, calls its default export with `(input, ctx)` and
// `this` = ctx, and says what the code logs and reports, and then how it
// ended. It never writes the task's document: the pool records everything,
// from what this says. It says how the code ended as soon as it has; what
// the code wrote through `ctx.repo` its Repo saves and sends in its own time.
//
// The same script runs on both platforms. What differs is behind
// ./webworker-lib (a Repo, and how code is imported; the Node build puts
// src/node/webworker-lib.node.ts in its place) and in the entry that hands
// `serve` its port (src/node/run-thread.ts in Node).
//
// It has the pool's plugin registry (registry-snapshot.ts): its settings
// carry the registry's snapshot, and a newer one comes whenever it changes.
// The registry agrees with it before any task's code is imported, so code
// that imports `@inkandswitch/patchwork-plugins` finds what the pool has. A
// pool is the tasks package, so the task client (TASKS_LIBRARY) is always
// there: this build's own, until an installed one replaces it.

import type { DocumentId, Repo } from '@automerge/automerge-repo/slim';
import { getRepo, importModule, pluginMirror, setUpImportMap, type PlaceSettings } from './webworker-lib';
import { findWhenThere } from './task-client.js';
import { cannotLoadHere } from './import-url';
import { TASKS_LIBRARY, WORKER_PEER } from './ids';
import type { Job, StopReason, WorkerEvents } from './pool';
import type { TaskContext } from './job-context';
import type { Latest, Snapshot } from './registry-snapshot';

/** The pool's registry, as a run worker is told it: the snapshot, and on a Node host where each package it names is on disk (by its url at heads). */
export interface PluginsHere {
  snapshot: Snapshot;
  packages?: Record<string, string>;
}

/** What a run worker is told once, before its first job. */
export interface RunWorkerSettings {
  /** Its end of the pipe to its host's Repo (../pipe.ts), through which it reaches documents. */
  link: MessagePort;
  /** In Node, where code is found (see webworker-lib.ts). */
  place?: PlaceSettings;
  /** In a browser, the page's import map, which bare names in a task's code resolve by. */
  importMap?: unknown;
  baseURI?: string;
  /** The pool's registry as it is when the worker starts. */
  plugins?: PluginsHere;
}

/** What is said to a run worker. */
export type ToRunWorker =
  | { type: 'settings'; settings: RunWorkerSettings }
  /**
   * A job, with the task's document as the pool has it (`Automerge.save` of
   * it), or null when the pool cannot export it: then the worker finds the
   * document through its pipe, as it finds any other.
   */
  | { type: 'job'; job: Job; task: Uint8Array | null }
  | { type: 'abort'; reason: StopReason }
  /** The pool has held this run for a beat and nothing stops it: resolves the code's `ctx.settled`, if it is still this worker's job. */
  | { type: 'settled'; run: string }
  /** The pool's registry has changed: this is it now. */
  | { type: 'plugins'; plugins: PluginsHere };

/** What a run worker says, about the job it has. */
export type FromRunWorker =
  | { type: 'log'; message: string }
  | { type: 'progress'; value: unknown }
  /** Its code returned this. */
  | { type: 'done'; result: unknown }
  /** Its code threw, or would not load for a reason that is the code's. */
  | { type: 'threw'; message: string }
  /** Its code cannot be loaded on this machine (a CannotLoadHere, see import-url.ts), and was not called. */
  | { type: 'declined'; message: string };

/** A run worker's pipe to its host's Repo, as its host makes it (browser/pool-worker.ts, node/host.ts). */
export interface RunWorkerLink {
  /** The run worker's end, which is transferred to it in its settings. */
  port: MessagePort;
  end(): void;
}

/**
 * The host's side of talking to one run worker (browser/executor.ts,
 * node/executor.ts), whatever the platform: tells it, by `post`, its
 * `settings` at once, with the registry as `plugins` has it now and its end
 * of `link`, and then each newer registry, until `unfollow` is called. A job
 * goes with the task's document (`taskBytes`), which takes a moment to read.
 * What is said after it waits its turn, so that neither an abort nor a settle
 * overtakes its job.
 */
export function tellRunWorker(
  post: (message: ToRunWorker, transfer?: MessagePort[]) => void,
  settings: Omit<RunWorkerSettings, 'link' | 'plugins'>,
  plugins: Latest<PluginsHere>,
  link: RunWorkerLink,
  taskBytes: (taskUrl: Job['taskUrl']) => Promise<Uint8Array | undefined>,
) {
  post({ type: 'settings', settings: { ...settings, plugins: plugins.value, link: link.port } }, [link.port]);
  let said = Promise.resolve();
  const inTurn = (message: () => Promise<ToRunWorker> | ToRunWorker) => {
    said = said.then(async () => post(await message())).catch((error) => console.error('tasks: telling a run worker something failed', error));
  };
  return {
    run: (job: Job) => inTurn(async () => ({ type: 'job', job, task: (await taskBytes(job.taskUrl).catch(() => undefined)) ?? null })),
    abort: (reason: StopReason) => inTurn(() => ({ type: 'abort', reason })),
    settle: (runId: string) => inTurn(() => ({ type: 'settled', run: runId })),
    unfollow: plugins.follow((next) => inTurn(() => ({ type: 'plugins', plugins: next }))),
  };
}

/** Hands what a run worker says on to the pool's `events`. Its `exit` each platform says itself. */
export function hearRunWorker(message: FromRunWorker, events: WorkerEvents) {
  switch (message?.type) {
    case 'log':
      events.log(message.message);
      break;
    case 'progress':
      events.progress(message.value);
      break;
    case 'done':
      events.done(message.result);
      break;
    case 'threw':
      events.threw(message.message);
      break;
    case 'declined':
      events.declined(message.message);
      break;
  }
}

/** The two ends of a run worker's one channel, whatever the platform calls them. */
export interface RunWorkerPort {
  post(message: FromRunWorker): void;
  onMessage(listener: (message: ToRunWorker) => void): void;
}

/** Runs the jobs that come in on `port`, one at a time. */
export function serve(port: RunWorkerPort) {
  let repo: Promise<Repo> | null = null;
  let running: AbortController | null = null;
  /** The latest job's `ctx.settled`, made as its job arrives. */
  let settling: Settling | null = null;
  /** This worker's registry made to agree with what it is handed, once it is set up; and the latest it was handed. */
  let registry: Promise<(plugins: PluginsHere) => void> | null = null;
  let plugins: PluginsHere = { snapshot: [] };

  const say = (message: FromRunWorker) => {
    try {
      port.post(message);
    } catch (error) {
      // only a value that cannot cross between threads gets here
      port.post({ type: 'threw', message: `what its code gave could not be sent from its worker: ${messageOf(error)}` });
    }
  };

  port.onMessage((message) => {
    switch (message?.type) {
      case 'settings': {
        // Made at once: a run worker is started only when there is a job for it.
        const { settings } = message;
        const importMap = setUpImportMap(settings.importMap ?? {}, settings.baseURI ?? '');
        repo = importMap.then(() => getRepo(`${WORKER_PEER}run-${crypto.randomUUID()}`, settings.link, settings.place));
        repo.catch(() => {}); // said by each job that needs it
        plugins = settings.plugins ?? plugins;
        registry = importMap
          .then(() => pluginMirror([TASKS_LIBRARY]))
          .then((agree) => (agree(plugins), agree));
        registry.catch((error) => console.warn(`tasks: this run worker has no plugin registry: ${messageOf(error)}`));
        break;
      }
      case 'plugins':
        plugins = message.plugins;
        void registry?.then((agree) => agree(plugins), () => {});
        break;
      case 'job': {
        const controller = new AbortController();
        running = controller;
        // Made before the code is imported, so that a settle said meanwhile counts.
        settling = settlingOf(message.job.runId, controller.signal);
        runJob(message.job, message.task, controller.signal, settling.promise).then(
          () => {
            if (running === controller) {
              running = null;
            }
          },
          () => {},
        );
        break;
      }
      case 'abort':
        running?.abort(message.reason);
        break;
      case 'settled':
        if (settling?.run === message.run) {
          settling.resolve();
        }
        break;
    }
  });

  async function runJob(job: Job, task: Uint8Array | null, signal: AbortSignal, settled: Promise<void>) {
    let outcome: FromRunWorker;
    // Code can go on after it has returned or thrown (a timer, a promise it
    // did not wait for), and the worker may by then have the next job: what
    // it says after its ending would be counted as that job's.
    let over = false;
    const sayWhileRunning = (message: FromRunWorker) => {
      if (!over) {
        say(message);
      }
    };
    // Until its code is called, a CannotLoadHere is this machine's doing, not the code's.
    let called = false;
    try {
      if (!repo) {
        throw new Error('its worker was handed a job before it was set up');
      }
      const docs = await repo;
      if (task) {
        // The bytes save this worker the host's first-send wait on a newly opened document (design bug 6 in notes/DESIGN-BUGS-STORAGE-AND-REPLICATION.md); remove when that is fixed.
        docs.import(task, { docId: documentIdOf(job.taskUrl) });
      }
      // what the pool's registry has, before the code can ask it
      await registry?.catch(() => {});
      const module = await importModule(job.importUrl);
      const fn = module?.default;
      if (typeof fn !== 'function') {
        throw new Error("the task's code has no default export to call");
      }
      const ctx: TaskContext = {
        log: (...args) => sayWhileRunning({ type: 'log', message: args.map((arg) => String(arg)).join(' ') }),
        progress: (value) => sayWhileRunning({ type: 'progress', value: copy(value) }),
        progressReports: true,
        signal,
        settled,
        repo: patient(docs),
        taskUrl: job.taskUrl,
        run: job.runId,
        key: job.key,
      };
      called = true;
      outcome = { type: 'done', result: await fn.call(ctx, job.input, ctx) };
    } catch (error) {
      outcome = { type: !called && cannotLoadHere(error) ? 'declined' : 'threw', message: messageOf(error) };
    }
    over = true;
    say(outcome);
  }
}

// Settled
//
// `ctx.settled` resolves when the pool says the run has settled (see
// `settles` in task-rules.js), at most once, and never once the run's signal
// has aborted: then it rejects, saying why. Its rejection is handled here, so
// that code that never looks at it leaves nothing unhandled.

interface Settling {
  run: string;
  promise: Promise<void>;
  resolve(): void;
}

/** The `settled` of run `run`, which `signal` aborting rejects. */
function settlingOf(run: string, signal: AbortSignal): Settling {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  promise.catch(() => {});
  const aborted = () => reject(new Error(`the run stopped before it settled (${String(signal.reason)})`));
  signal.addEventListener('abort', aborted, { once: true });
  return {
    run,
    promise,
    resolve() {
      if (!signal.aborted) {
        signal.removeEventListener('abort', aborted);
        resolve();
      }
    },
  };
}

// What a task is handed can be found
//
// A task's input is often a document made a moment before the task was
// asked, on another machine, and it reaches this worker by the sync server.
// The Repo's own find says at once that such a document is unavailable, and
// goes on saying so until it comes. So the code's Repo finds as
// `findWhenThere` does, asking again for about half a minute. Only the code
// is handed this: the Repo itself, and its own calls to `find`, are untouched.
// Two rejections are final, because asking again cannot change them: a url
// the Repo cannot read, and the caller's own `signal` having aborted.

/**
 * How long one asking of the Repo is waited on. A Repo that says a document
 * is unavailable is asked again for about half a minute; one that never
 * answers at all (it does not, for a document it has deleted) is given this
 * long each time, so that the code hears within two minutes either way.
 */
const FIND_EACH_MS = 10_000;

/**
 * The Repo as the task's code sees it: `find` waits for a document that has
 * not arrived yet; everything else is the Repo's own, bound to the Repo
 * (its methods read private fields, which a Proxy as `this` does not have).
 */
function patient(repo: Repo): Repo {
  const bound = new Map<PropertyKey, unknown>();
  const find = (id: Parameters<Repo['find']>[0], options?: Parameters<Repo['find']>[1]) => {
    const signal = options?.signal;
    let final: { error: unknown } | null = null;
    const once = (url: string) =>
      repo.find(url as typeof id, options).catch((error: unknown) => {
        if (signal?.aborted) {
          final = { error: signal.reason };
        } else if (/^Invalid AutomergeUrl/.test(messageOf(error))) {
          final = { error };
        }
        throw error;
      });
    // findWhenThere waits between askings with `sleep`, and a rejection there
    // ends its asking: that is where a final rejection is given back.
    const sleep = (ms: number) => (final ? Promise.reject(final.error) : pause(ms, signal));
    return findWhenThere({ find: once }, String(id), { sleep, each: FIND_EACH_MS });
  };
  return new Proxy(repo, {
    get(target, name) {
      if (name === 'find') {
        return find;
      }
      const value = Reflect.get(target, name, target);
      if (typeof value !== 'function') {
        return value;
      }
      // The same function each time, so that what is handed out compares equal.
      if (!bound.has(name)) {
        bound.set(name, value.bind(target));
      }
      return bound.get(name);
    },
    set(target, name, value) {
      return Reflect.set(target, name, value, target);
    },
  });
}

function documentIdOf(url: string): DocumentId {
  return url.replace(/^automerge:/, '').split(/[#/]/)[0] as DocumentId;
}

/** Resolves after `ms`, or rejects with the signal's reason as soon as it aborts, leaving no timer or listener behind. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const aborted = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', aborted);
      resolve();
    }, ms);
    signal?.addEventListener('abort', aborted, { once: true });
  });
}

function messageOf(error: unknown): string {
  return (error as Error)?.message ?? String(error);
}

/** A copy that can cross between threads: JSON's, or else a string. */
function copy(value: unknown): unknown {
  try {
    return value === undefined ? null : (JSON.parse(JSON.stringify(value)) ?? null);
  } catch {
    return String(value);
  }
}
