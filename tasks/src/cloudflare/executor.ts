// The pool's run workers on Cloudflare: each a Durable Object facet of the
// pool's own Durable Object, loaded from a Dynamic Worker made of the run facet
// and one task's code (code.ts, run-facet.ts).
//
// A run worker elsewhere is a thread started before its first job. Here the
// code is part of what the facet is loaded with, so the facet is loaded when
// a job arrives, and loaded again when the next job's code is other code. The
// pool sees one run worker throughout.
//
// Its channel and its pipe go over RPC: the facet is handed a `HostPort`,
// which hears what the run worker says and what its Repo sends, and the pool
// calls the facet's `tell` and `pipe`. The pool's end of the pipe is an
// ordinary MessageChannel joined to the pool's Repo (../pipe.ts), bridged to
// the facet here.
//
// `terminate` aborts the facet (`ctx.facets.abort`), which ends whatever its
// code is waiting on. A facet that dies on its own (its code crashed it, or
// the runtime let it go) is noticed by a ping every few seconds while a run is
// out, and said as the worker's exit, which the pool records as a lost run.

import { cannotLoadHere } from '../import-url';
import { RpcTarget } from 'cloudflare:workers';
import type { Executor, Job, RunWorker, StopReason, WorkerEvents } from '../pool';
import type { FromRunWorker, PluginsHere, ToRunWorker } from '../run-worker';
import { Latest } from '../registry-snapshot';
import type { WorkerCode } from './code';

/** How often a facet with a run out is asked whether it is still there. */
const PING_MS = 5_000;

interface Facet {
  start(host: HostPort): Promise<void>;
  tell(message: ToRunWorker): Promise<void>;
  pipe(data: unknown): Promise<void>;
  ping(): Promise<boolean>;
}

export interface CloudflareExecutorOptions {
  /** The Durable Object's `ctx.facets`. */
  facets: {
    get(name: string, make: () => Promise<{ class: unknown }>): Facet;
    abort(name: string, reason: unknown): void;
  };
  /** The Worker Loader binding. */
  loader: { get(id: string, make: () => Promise<WorkerCode>): { getDurableObjectClass(name: string): unknown } };
  /** The Dynamic Worker for a job's code. */
  code(importUrl: string): Promise<{ id: string; code: WorkerCode }>;
  /** A new pipe to the pool's Repo: the pool's end of a channel the caller joined to its Repo, and how to take it out. */
  link(): { port: MessagePort; end(): void };
  /** The task's document as the pool has it, handed to the run worker with its job. */
  taskBytes(taskUrl: Job['taskUrl']): Promise<Uint8Array | undefined>;
  say?(line: string): void;
}

/** The pool's side of one loading of a facet: what the facet calls. */
class HostPort extends RpcTarget {
  constructor(
    private readonly hear: (message: FromRunWorker) => void,
    private readonly send: (data: unknown) => void,
  ) {
    super();
  }
  post(message: FromRunWorker) {
    this.hear(message);
  }
  pipe(data: unknown) {
    this.send(data);
  }
}

export class CloudflareExecutor implements Executor {
  private started = 0;
  /** The pool's registry as it last changed, told to every facet. */
  readonly plugins = new Latest<PluginsHere>({ snapshot: [] });

  constructor(private readonly options: CloudflareExecutorOptions) {}

  start(events: WorkerEvents): RunWorker {
    const { facets, loader, code, taskBytes, say } = this.options;
    const n = this.started++;
    const name = `run-${n}`;
    let exited = false;
    /** The facet as loaded now, with what it was loaded from; each loading has its own. */
    let loaded: { id: string; facet: Facet; end(): void; heard: boolean } | null = null;
    let job: Job | null = null;
    let ping: ReturnType<typeof setInterval> | null = null;

    const stopPinging = () => {
      if (ping) clearInterval(ping);
      ping = null;
    };
    // An abort under way: the next load waits for it, or it would abort the facet loaded after it.
    let aborting: Promise<void> = Promise.resolve();
    const unload = (reason: string) => {
      if (loaded) {
        loaded.heard = false;
        loaded.end();
        // Not now: this is often reached from inside the facet's own call to the pool (its run's end, heard
        // over RPC), and aborting a facet mid-call crashes workerd ("Promise callback destroyed itself").
        aborting = new Promise((done) =>
          setTimeout(() => {
            try {
              facets.abort(name, new Error(reason));
            } catch {
              // gone already
            }
            done();
          }, 0),
        );
        loaded = null;
      }
    };
    const exit = (why: string) => {
      if (exited) return;
      exited = true;
      stopPinging();
      unfollow();
      unload(why);
      say?.(`${name} ended: ${why}`);
      queueMicrotask(() => events.exit());
    };

    const load = async (id: string, workerCode: WorkerCode) => {
      await aborting;
      const { port, end } = this.options.link();
      const worker = loader.get(id, async () => workerCode);
      const facet = facets.get(name, async () => ({ class: worker.getDurableObjectClass('RunWorker') }));
      const here = { id, facet, end, heard: true };
      port.onmessage = (event) => {
        if (here.heard) facet.pipe(event.data).catch(() => {});
      };
      const host = new HostPort(
        (message) => here.heard && hear(message),
        (data) => here.heard && port.postMessage(data),
      );
      await facet.start(host);
      await facet.tell({ type: 'settings', settings: { plugins: this.plugins.value } as any });
      say?.(`${name} loaded ${id}`);
      return here;
    };

    const hear = (message: FromRunWorker) => {
      switch (message?.type) {
        case 'log':
          events.log(message.message);
          break;
        case 'progress':
          events.progress(message.value);
          break;
        case 'done':
          stopPinging();
          job = null;
          events.done(message.result);
          break;
        case 'threw':
          stopPinging();
          job = null;
          events.threw(message.message);
          break;
        case 'declined':
          stopPinging();
          job = null;
          events.declined(message.message);
          break;
      }
    };

    // What is said waits its turn behind the job before it, which loads a facet.
    let said = Promise.resolve();
    const inTurn = (what: () => Promise<void>) => {
      said = said.then(what).catch((error) => {
        if (!exited) exit(`its facet failed: ${error?.message ?? error}`);
      });
    };
    const tell = (message: ToRunWorker) => loaded?.facet.tell(message);
    const unfollow = this.plugins.follow((plugins) => inTurn(async () => void (await tell({ type: 'plugins', plugins }))));

    return {
      run: (given) => {
        job = given;
        say?.(`run ${given.runId.slice(0, 8)} of ${given.key} handed to ${name}`);
        inTurn(async () => {
          let made: { id: string; code: WorkerCode };
          try {
            made = await code(given.importUrl);
          } catch (error: any) {
            // code this pool can't load whatever it is (a name only a page's import map has) is declined, so the
            // task waits for a pool that can; code that can't be had at all fails its task, as elsewhere
            const message = `its code could not be linked: ${error?.message ?? error}`;
            hear(cannotLoadHere(error) ? { type: 'declined', message } : { type: 'threw', message });
            return;
          }
          if (loaded && loaded.id !== made.id) {
            unload('loaded again for other code');
          }
          if (!loaded) {
            try {
              loaded = await load(made.id, made.code);
            } catch (error: any) {
              unload('it would not load');
              hear({ type: 'threw', message: `its code would not load: ${error?.message ?? error}` });
              return;
            }
          }
          const task = (await taskBytes(given.taskUrl).catch(() => undefined)) ?? null;
          await loaded.facet.tell({ type: 'job', job: given, task });
          const facet = loaded.facet;
          stopPinging();
          ping = setInterval(() => {
            facet.ping().catch((error: any) => {
              if (job && loaded?.facet === facet) exit(`its facet is gone: ${error?.message ?? error}`);
            });
          }, PING_MS);
        });
      },
      abort: (reason: StopReason) => {
        say?.(`run ${job?.runId.slice(0, 8) ?? '(none)'} told to stop: ${reason}`);
        inTurn(async () => void (await tell({ type: 'abort', reason })));
      },
      settle: (runId: string) => {
        inTurn(async () => void (await tell({ type: 'settled', run: runId })));
      },
      terminate: () => exit('terminated'),
    };
  }
}
