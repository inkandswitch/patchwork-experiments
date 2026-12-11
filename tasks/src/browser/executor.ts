// The pool's run workers in a browser: each a dedicated worker running
// ../run-worker.ts (run-worker-entry.ts), made by the pool's own worker
// (pool-worker.ts). The pool can end one whatever its code is doing:
// `terminate()` ends even a worker spinning in a loop, about 2 s later.
//
// A browser's Worker has no 'exit' event, so this says `exit` itself, once
// per worker: when the worker reports an error that escaped its code or kept
// it from starting (the worker is then ended, as a Node thread would be), and
// when it is terminated. A worker that runs out of memory takes the whole tab
// with it, pool included, so nothing here hears of that: the next pool of
// this browser records the run lost.
//
// Each run worker is handed its end of a pipe to the page's Repo (pipe.ts) in
// its settings, its only way to documents, and the pipe is ended with its
// `exit`.
//
// A job goes to its run worker with the task's document as the pool has it
// saved (null where the pool cannot export it: the worker then finds it
// through its pipe), and what is said after a job waits behind it.
//
// Each run worker is told the pool's registry (../registry-snapshot.ts) in
// its settings, and again, in its turn, whenever the page sends a newer one.

import type { Executor, Job, RunWorker, WorkerEvents } from '../pool';
import { hearRunWorker, tellRunWorker, type FromRunWorker, type PluginsHere, type RunWorkerLink, type RunWorkerSettings } from '../run-worker';
import { Latest } from '../registry-snapshot';
import { CrossOriginWorker as Worker } from './cross-origin-worker';

interface BrowserExecutorOptions {
  /** What every run worker is told before its first job, but for its pipe: the page's import map. */
  settings: Omit<RunWorkerSettings, 'link' | 'plugins'>;
  /** A new pipe to the page's Repo for a run worker that is starting, as the pool's worker makes it (pool-worker.ts). */
  link(): RunWorkerLink;
  /** The task's document as the pool has it, saved, handed to the run worker with its job; undefined when the pool cannot export it. */
  taskBytes(taskUrl: Job['taskUrl']): Promise<Uint8Array | undefined>;
}

export class BrowserExecutor implements Executor {
  /** The pool's registry as the page last sent it: every new run worker starts with it, and every live one is told a newer one. */
  readonly plugins = new Latest<PluginsHere>({ snapshot: [] });

  constructor(private readonly options: BrowserExecutorOptions) {}

  start(events: WorkerEvents): RunWorker {
    const { settings, taskBytes } = this.options;
    const worker = new Worker(new URL('./run-worker-entry.ts', import.meta.url), {
      type: 'module',
      name: 'patchwork-task-run',
    });
    let over = false;
    const link = this.options.link();
    // Said after the current call returns, as a Node thread's 'exit' is: the
    // pool may be in the middle of ending this very worker.
    const exit = () => {
      if (over) {
        return;
      }
      over = true;
      unfollow();
      link.end();
      queueMicrotask(() => events.exit());
    };

    worker.onmessage = ({ data }: MessageEvent<FromRunWorker>) => {
      if (!over) {
        hearRunWorker(data, events);
      }
    };
    // An error that escapes the task's code, or a script that will not load.
    // The worker is ended at once, so that what escaped cannot go on beside
    // the next job.
    worker.onerror = (event: ErrorEvent) => {
      event.preventDefault();
      if (over) {
        return;
      }
      worker.terminate();
      events.log(`its worker crashed: ${event.message || 'it could not be started'}`);
      exit();
    };
    worker.onmessageerror = () => {
      if (!over) {
        events.log('something its worker said could not be read');
      }
    };
    const { run, abort, settle, unfollow } = tellRunWorker(
      (message, transfer) => {
        if (!over) {
          worker.postMessage(message, transfer ?? []);
        }
      },
      settings,
      this.plugins,
      link,
      taskBytes,
    );

    return {
      run,
      abort,
      settle,
      terminate: () => {
        worker.terminate();
        exit();
      },
    };
  }
}
