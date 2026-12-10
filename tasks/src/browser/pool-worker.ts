// A browser's pool: a dedicated worker made by the one tab of this browser
// profile that holds the pool's Web Lock (pool-host.ts). It has a Repo piped
// to the page's, a Pool (../pool.ts), and run workers it makes itself, nested
// inside it (executor.ts).
//
// It lives in a worker, not the page, because a hidden page's own timers
// slow to one a minute after five minutes, and the pool's beat is what tells
// everyone its runs are going on. A dedicated worker's timers keep time.
//
// The page tells it once how to start, and from then on which queues to
// serve; it answers with its status when asked, and also says it, unasked,
// within STATUS_SOON_MS of anything in it changing (a run taken, begun or
// ended, the pool paused), so that a run too short for the page's poll to
// catch is still shown; and it stops when told.
//
// The pipe (../pipe.ts). The page hands it, in 'start', its end of a
// MessageChannel to the site's Repo, which its Repo takes as its only network
// adapter. For each run worker it starts, it makes another, sends the page
// one end ('link') and hands the run worker the other in its settings; it
// says when that run worker has ended ('unlink').
//
// The pool's registry (../registry-snapshot.ts). The page sends its
// registry's snapshot ('plugins') as the pool starts and whenever it changes;
// this worker hands the latest to every run worker (executor.ts) and
// discovers nothing itself.
//
// It also decides whether the pool takes new tasks just now, from what this
// browser's tabs say of their person (availability-watch.ts), here because a
// worker's timers keep time.
//
// Its Pool starts only once this worker holds WORKER_LOCK, which it keeps
// for as long as it lives. The page lets go of the pool's lock as soon as it
// has called `terminate()` on this worker, but a worker busy in synchronous
// code goes on for up to 2 s after that; a worker's own locks pass only once
// it has really ended. Without this, the next tab's pool, which has the same
// id, could run beside this one for that moment, and each would record the
// other's live runs as its own lost ones.

import type { AutomergeUrl } from '@automerge/automerge-repo/slim';
import { Pool, type Docs, type RunDone, type RunHere } from '../pool';
import type { Snapshot } from '../registry-snapshot';
import { getRepo, setUpImportMap } from '../webworker-lib';
import { WORKER_PEER } from '../ids';
import { BrowserExecutor } from './executor';
import type { RunWorkerLink } from '../run-worker';
import { watchAvailability } from './availability-watch';

export type ServedQueues = AutomergeUrl[];

/** How long a drained pool's worker waits, done, before it says so and is ended: for its Repo's last changes to cross the pipe. */
const LAST_WORDS_MS = 500;

/** How soon after its pool says something changed the worker says its status, unasked: changes that come together are said once. */
const STATUS_SOON_MS = 50;

/** Held by the pool's worker for its whole life, so that one pool's worker has ended before the next one's Pool starts. */
const WORKER_LOCK = 'patchwork-tasks-pool-worker';

/** What the page says to its pool's worker. */
export type ToPoolWorker =
  | {
      type: 'start';
      /** The pool's id: the same for every pool this browser profile runs, so each owns what the last one started. */
      id: string;
      name: string;
      slots: number;
      queues: ServedQueues;
      /** What this browser has besides `browser` (pool-labels.ts), and whose it is (their contact document's url), where the page knows. */
      has: string[];
      contact: string | null;
      /** Whether this profile's last pool was ended on purpose (its page left or frozen): the runs it left open are then interrupted, not lost. */
      leftOnPurpose: boolean;
      /** The page's import map and base URI, which the Repo's modules and a task's bare imports resolve by. */
      importMap: unknown;
      baseURI: string;
      /** Its end of the pipe to the site's Repo. */
      link: MessagePort;
    }
  /** The queues to serve from now on. */
  | { type: 'serve'; queues: ServedQueues }
  /** What this browser has besides `browser`, from now on. */
  | { type: 'labels'; has: string[] }
  /** The page's registry, as it is now. */
  | { type: 'plugins'; snapshot: Snapshot }
  | { type: 'status' }
  /**
   * Stop. With `drain`, take nothing new, let the runs going on end by
   * themselves, then stop; without, stop now, which records each run interrupted.
   */
  | { type: 'stop'; drain: boolean };

/** What the pool's worker says to the page. */
export type FromPoolWorker =
  | { type: 'ready' }
  | { type: 'failed'; message: string }
  /**
   * How many of its slots are busy, and with what; the runs that last ended
   * in it, newest first; whether it is paused (not taking new tasks, as this
   * browser's availability mode says); and how many of its queues it takes
   * nothing from because a pool on newer rules serves them. Said when asked,
   * and unasked when any of it changes.
   */
  | { type: 'status'; busy: number; outdated: number; runs: RunHere[]; done: RunDone[]; paused: boolean }
  | { type: 'stopped' }
  /** The page's end of a new run worker's pipe to the site's Repo, `id` naming it among this pool's pipes. */
  | { type: 'link'; id: number; port: MessagePort }
  /** The run worker of pipe `id` has ended. */
  | { type: 'unlink'; id: number };

const scope = self as unknown as {
  postMessage(message: FromPoolWorker, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<ToPoolWorker>) => void) | null;
};
const say = (message: FromPoolWorker) => scope.postMessage(message);

let links = 0;

/** A run worker's pipe: the page's end goes to the page now. */
function linkRunWorker(): RunWorkerLink {
  const id = ++links;
  const { port1, port2 } = new MessageChannel();
  scope.postMessage({ type: 'link', id, port: port1 }, [port1]);
  return { port: port2, end: () => say({ type: 'unlink', id }) };
}

let pool: Promise<Pool | null> | null = null;
let executor: BrowserExecutor | null = null;
let plugins: Snapshot = [];
let queues: ServedQueues = [];
let labels: string[] = [];
let stopping = false;
/** Said 'stopped': it says nothing more. */
let over = false;
/** Set while a status is to be said unasked (`statusSoon`). */
let statusTimer: ReturnType<typeof setTimeout> | undefined;

/** Its status, as its pool says it now (nothing, before the pool has started or if it could not). */
function statusOf(it: Pool | null): FromPoolWorker {
  return {
    type: 'status',
    busy: it?.busy ?? 0,
    outdated: it?.outdated.length ?? 0,
    runs: it?.running ?? [],
    done: it?.finished ?? [],
    paused: it?.paused ?? false,
  };
}

/** Says its status. */
function sayStatus() {
  void (pool ?? Promise.resolve(null)).then((it) => {
    if (!over) {
      say(statusOf(it));
    }
  });
}

/** Says its status, unasked, STATUS_SOON_MS from now, unless that is already to be said. */
function statusSoon() {
  if (statusTimer === undefined && !over) {
    statusTimer = setTimeout(() => {
      statusTimer = undefined;
      sayStatus();
    }, STATUS_SOON_MS);
  }
}

scope.onmessage = ({ data }) => {
  switch (data?.type) {
    case 'start':
      if (!pool) {
        queues = data.queues;
        labels = data.has;
        pool = start(data).then(
          (started) => {
            say({ type: 'ready' });
            return started;
          },
          (error) => {
            console.error('tasks: the pool could not start', error);
            say({ type: 'failed', message: (error as Error)?.message ?? String(error) });
            return null;
          },
        );
      }
      break;
    case 'serve':
      // A pool that is draining serves nothing, whatever the account says.
      if (!stopping) {
        queues = data.queues;
        void pool?.then((it) => it?.serve(queues));
      }
      break;
    case 'labels':
      labels = data.has;
      void pool?.then((it) => it?.label(['browser', ...labels]));
      break;
    case 'plugins':
      plugins = data.snapshot;
      executor?.plugins.set({ snapshot: plugins });
      break;
    case 'status':
      sayStatus();
      break;
    case 'stop':
      stopping = true;
      void stop(data.drain);
      break;
  }
};

async function start(settings: Extract<ToPoolWorker, { type: 'start' }>): Promise<Pool> {
  await holdForLife(WORKER_LOCK);
  await setUpImportMap(settings.importMap ?? {}, settings.baseURI);
  const repo = await getRepo(`${WORKER_PEER}pool-${crypto.randomUUID()}`, settings.link);
  executor = new BrowserExecutor({
    settings: {
      importMap: settings.importMap,
      baseURI: settings.baseURI,
    },
    link: linkRunWorker,
    taskBytes: (taskUrl) => repo.export(taskUrl),
  });
  executor.plugins.set({ snapshot: plugins });
  const made = new Pool({
    repo: repo as unknown as Docs,
    id: settings.id,
    name: settings.name,
    slots: settings.slots,
    // what any browser has, and what this one has besides; work that needs more is left for a machine that has it
    has: ['browser', ...labels],
    contact: settings.contact,
    executor,
    // the latest the page has said, which may have come while this was starting
    queues: stopping ? [] : queues,
    leftOnPurpose: settings.leftOnPurpose,
    // what it is doing, said to the page as soon as it changes
    onChange: statusSoon,
  });
  // Being a good guest: the pool takes tasks only while this browser's person would not mind (see ../availability.ts).
  watchAvailability((status) => made.taking(status.available));
  return made;
}

/**
 * Resolves once this worker holds the lock `name`, which it then keeps until
 * it ends. A worker with no Web Locks cannot start a pool: two could then run
 * with one id.
 */
function holdForLife(name: string): Promise<void> {
  const locks = (self as unknown as { navigator?: Navigator }).navigator?.locks;
  if (!locks) {
    return Promise.reject(new Error('its worker has no Web Locks'));
  }
  return new Promise<void>((granted, failed) => {
    locks
      .request(name, { mode: 'exclusive' }, () => {
        granted();
        return new Promise<never>(() => {});
      })
      .catch(failed);
  });
}

async function stop(drain: boolean) {
  const it = await (pool ?? Promise.resolve(null));
  if (it) {
    if (drain) {
      it.serve([]);
      // Looked at on this worker's own clock, which keeps time in a hidden tab.
      await new Promise<void>((resolve) => {
        const check = () => (it.busy === 0 ? resolve() : setTimeout(check, 100));
        check();
      });
    }
    await it.stop();
    if (drain) {
      // The page ends this worker the moment it hears 'stopped', and with it whatever its Repo has
      // not yet sent down the pipe: the ending of the run it drained for, as likely as not, since a
      // Repo sends a change up to 100 ms after it is made. The next pool would then find that run
      // open, record it lost, and run the task again. So its last words are given time to leave.
      // This is a wait, not a promise: knowing that the page has them is the Repo's to offer
      // (PLANS, "Left to the Repo").
      await new Promise((resolve) => setTimeout(resolve, LAST_WORDS_MS));
    }
  }
  over = true;
  clearTimeout(statusTimer);
  say({ type: 'stopped' });
}
