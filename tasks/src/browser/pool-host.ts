// The page's side of this browser's pool. A page has one pool host, made
// the first time something starts it (the frame's background component,
// pool-starter.ts) and kept while anything holds it. Of the pages holding
// theirs, the one whose host holds the Web Lock `patchwork-tasks-pool` runs
// the pool, in a dedicated worker of its own (pool-worker.ts), and the rest
// wait in line for the lock. A browser profile therefore has one pool at a
// time, and when the tab running it closes or reloads the lock passes to a
// waiting tab at once.
//
// A host wants the pool only while all of these hold, and `decide` is the one
// place that acts on them: something in the page holds it; the storage
// document has been read and lists at least one served queue; the page is
// not hidden; and no newer build has been heard. Wanted, it asks for the lock
// and, given it, starts the pool's worker. No longer wanted while its pool
// runs, it drains: the pool takes nothing new, lets the runs going on end,
// and only then is ended and lets go of the lock (a hidden page ends it at
// once instead, see below). Wanted again during a drain, it asks anew once
// the drain is done. So a browser whose person serves no queue starts no
// pool worker, and with it no Repo and no connection to the sync server. Own
// is served from its making on (the background component that starts the
// host asks for it), so that is a browser whose person left every queue.
//
// - Views (the badge, the queue browser) only watch (`watchPoolHost`): a
//   page where nothing has started a pool host says so, and starts none. A
//   view in a frame that cannot look into the page around it says it cannot
//   see the pool from there (`poolOutOfSight`).
//
// - The pool's id is this profile's (pool-id.ts), so the next tab's pool owns
//   the runs the last one started and records those it never completed.
// - It serves the queues listed in the task system's tool storage on the
//   account (`account.toolStorage[TASKS_STORAGE_ID]`, see helpers.ts), and is
//   told again whenever the account's pointer or that document changes. An
//   account that names no such document serves nothing.
// - On `pagehide` or `freeze` it ends its pool at once and lets the lock go,
//   and on `pageshow` or `resume` asks again. A page kept in the
//   back/forward cache, or frozen in the background, would otherwise hold
//   the lock, frozen, for minutes, with its runs unheard. It notes that it
//   did so (pool-id.ts), and the runs it had are recorded interrupted by
//   the next pool, and taken again: leaving a page is not the task's doing,
//   and counts against no task. A pool that goes without that note (its tab
//   crashed) leaves runs the next pool records lost.
// - A pool that cannot start, or has not said it is ready START_MS after it
//   was started, is ended and tried again RETRY_MS later. One that has
//   started is ended only when its worker stops answering (UNANSWERED_MS);
//   an error it reports is logged, and it goes on.
//
// The pipe (../pipe.ts). The page that runs the pool joins the site's Repo
// (the first given to `followAccount`) to the pool's worker, and to each run
// worker, by a MessageChannel each, which is the worker's only way to
// documents. The pool is run only from that Repo: the queues it serves are
// read from it, and a pool starts only with it in hand. The pool's is made at each
// start and handed down in 'start'; the pool's worker makes one per run
// worker and sends up its end ('link'), taken out when that run worker ends
// ('unlink'), and all are taken out when the pool's worker ends. The site's
// Repo offers a worker's Repo (its peer id starts with WORKER_PEER) none of
// its documents; it gives one what it asks for, as its own access rule says.
//
// A newer build. The tab holding the lock runs the build it loaded. A host
// that wants the pool (it would run it if it had the lock) says so for as
// long as that is so, by holding a shared Web Lock named for its build
// (WANTS_LOCK): a lock, so that its word goes when its tab does, with nothing
// to say goodbye. A host stands aside while a host of a newer build wants
// the pool: if it is waiting it stops waiting, and if it runs the pool it
// serves no queue, lets the runs going on end by themselves, and only then
// stops its pool and lets go of the lock, so the newer build's host gets it.
// When no newer host wants the pool any more (its tab closed, it serves
// nothing, its pool will not start), this one asks for the lock again: no
// tab has to be reloaded for the browser to have a pool. Hosts say on
// BUILD_CHANNEL when what they want changes, which is when the others look;
// one standing aside also looks every lapse, since a closed tab says
// nothing. What that costs: tasks asked meanwhile wait until the old pool's
// runs have ended, however long those take. What it does not defend against:
// any page of this origin can hold such a lock, and so make every host stand
// aside for as long as it does. That denies service; it runs no code.
//
// Being a good guest. Every page with a pool host says what it can see of
// its person (typing here, focus, away) on a channel the pool's worker
// listens to (host-activity.ts, availability-watch.ts): the pool takes new
// tasks only while this browser's mode says it may (../availability.ts).
//
// The pool's registry. Core fills this page's plugin registry; the page that
// runs the pool sends its pool's worker that registry's snapshot as the pool
// starts and whenever any registry changes, registry types made later
// included (../registry-snapshot.ts), and the pool's worker hands it on to
// every run worker. The workers discover nothing themselves.

import type { AutomergeUrl, Repo } from '@automerge/automerge-repo/slim';
import { getAllRegistries } from '@inkandswitch/patchwork-plugins';
import { getAccountDocUrl, getContactUrl, getTaskQueues } from '../helpers';
import { browserLabels, onLabelsChange } from './pool-labels';
import { LEND_CHANNEL, LEND_LOCK, storageUrlOf } from '../task-client.js';
import { pipe } from '../pipe';
import { CrossOriginWorker as Worker } from './cross-origin-worker';
import type { RunDone, RunHere } from '../pool';
import { BEAT_MS, LAPSE_MS } from '../task-rules.js';
import { browserPoolId, browserPoolName, forgetPoolLeft, notePoolLeft, poolWasLeft } from './pool-id';
import { AVAILABILITY_CHANNEL } from '../availability';
import { watchHostActivity } from './host-activity';
import { followRegistries } from '../registry-snapshot';
import type { FromPoolWorker, ServedQueues, ToPoolWorker } from './pool-worker';

declare const __TASKS_BUILD__: number | undefined;

/** When this copy of the package was built (vite.config.ts): of two builds, the larger is the newer. 0 where nothing stamped it. */
export const BUILD: number = typeof __TASKS_BUILD__ === 'number' ? __TASKS_BUILD__ : 0;

/** The Web Lock whose holder runs this browser profile's pool. */
export const POOL_LOCK = 'patchwork-tasks-pool';

/** Where this origin's pool hosts say that what they want has changed, so that the others look (`newerWants`). */
const BUILD_CHANNEL = 'patchwork-tasks-build';

/** The shared Web Lock a host holds while it wants the pool, with its build after it. */
const WANTS_LOCK = 'patchwork-tasks-wants-';

/** What `read` makes of the Web Locks of this origin held and waited for now; `none` where there are no Web Locks. */
async function fromLocks<T>(read: (locks: LockManagerSnapshot) => T, none: T): Promise<T> {
  try {
    return read(await navigator.locks.query());
  } catch {
    return none;
  }
}

/** The queues pages of this origin lend this browser to now (`lend` in task-client.js): each holds a shared lock named for one. */
function lentQueues(): Promise<ServedQueues> {
  return fromLocks(({ held = [] }) => {
    const urls = held.map((lock) => lock.name ?? '').filter((name) => name.startsWith(LEND_LOCK)).map((name) => name.slice(LEND_LOCK.length));
    return [...new Set(urls)].sort() as ServedQueues;
  }, []);
}

/**
 * Whether some tab of this origin holds the pool's lock now, and so runs this
 * browser's pool; null where there are no Web Locks to ask.
 */
function poolHeld(): Promise<boolean | null> {
  return fromLocks(({ held = [] }) => held.some((lock) => lock.name === POOL_LOCK), null);
}

/** Whether a host of a newer build than this one wants the pool now: it holds, or waits for, its WANTS_LOCK. */
function newerWants(): Promise<boolean> {
  return fromLocks(
    ({ held = [], pending = [] }) =>
      [...held, ...pending].some((lock) => {
        const name = lock.name ?? '';
        return name.startsWith(WANTS_LOCK) && Number(name.slice(WANTS_LOCK.length)) > BUILD;
      }),
    false, // no Web Locks here: nobody can say, and no pool runs either
  );
}

/**
 * How many runs at once. A run that exhausts its heap crashes the whole tab,
 * and every run in it with it, so this leaves the machine two cores and is
 * kept small.
 */
const SLOTS = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 2));

/** How long a pool that could not start waits before trying again. */
const RETRY_MS = 60_000;

/**
 * How long a running pool's worker may leave a status request unanswered
 * before this page takes it for dead (or stuck) and ends it. Its runs have
 * then gone unheard for three lapses, so others may already have taken them;
 * ending it lets the lock go to a tab that can run a pool. A worker answers
 * at once whenever its thread is free, so only one that has died or is stuck
 * in synchronous code stays silent this long.
 */
const UNANSWERED_MS = 3 * LAPSE_MS;

/**
 * How long a pool's worker may take to say it is ready. One that hangs
 * before then (a fetch that never answers, a lock never given) would
 * otherwise hold the pool's lock for good, and no tab of this browser could
 * run a pool. As long as a running pool may stay silent.
 */
const START_MS = UNANSWERED_MS;

/**
 * - `not started`: nothing in this page has started the pool host, or nothing holds it any more.
 * - `out of sight`: nothing in this page has started one, and the page is a frame that cannot look into the page around it (`poolOutOfSight`), where a pool host may well be running.
 * - `reading`: held, but which queues this browser serves has not been read yet (or cannot be, with no Repo to read it from).
 * - `serves nothing`: held, and the storage lists no served queue, so no pool is asked for.
 * - `waiting`: another tab of this browser runs its pool; this one takes over when that one goes.
 * - `starting`, `running`: this tab runs the pool.
 * - `letting go`: nothing in this page held the pool; it takes nothing new and finishes what it has (held again meanwhile, it asks for the lock anew once that is done).
 * - `winding down`: the last served queue was left; this tab's pool takes nothing new and finishes what it has (a queue served again meanwhile, it asks for the lock anew once that is done).
 * - `handing over`: a newer build in another tab wants the pool; this one's pool takes nothing new and finishes what it has.
 * - `stood down`: a newer build in another tab wants the pool, and this one runs nothing while that is so.
 * - `unavailable`: there is no pool here (`problem` says why; `retryAt`, when it tries again, if it will).
 */
export type PoolHostState =
  | 'not started'
  | 'out of sight'
  | 'reading'
  | 'serves nothing'
  | 'waiting'
  | 'starting'
  | 'running'
  | 'letting go'
  | 'winding down'
  | 'handing over'
  | 'stood down'
  | 'unavailable';

export interface PoolHostStatus {
  state: PoolHostState;
  /** Runs going on, while this tab runs the pool. */
  busy: number;
  slots: number;
  /** The pool's id and name, once this tab has run it. */
  id: string | null;
  name: string | null;
  problem?: string;
  /** When an unavailable pool tries again (ms since the epoch); absent when it will not. */
  retryAt?: number;
  /**
   * True while this tab's pool takes nothing from one or more of its queues
   * because a pool on newer rules, on another machine, serves them (`RULES`
   * in task-rules.js). Reloading the page to a newer build is what mends it.
   */
  outdated?: boolean;
  /** How many queues pages of this browser lend its pool to just now, beside those the account lists (`lend` in task-client.js). */
  lent?: number;
  /** True while this browser's pool, wherever it runs, takes no new tasks because its person's availability mode says not to (../availability.ts). */
  paused?: boolean;
  /**
   * What this browser's pool is doing, wherever it runs: said by this tab
   * while it runs the pool, else heard from the tab that does (WORK_CHANNEL).
   * Absent while no tab is heard running it.
   */
  work?: BrowserWork;
}

/** What a browser's pool is doing, as the tab that runs it says. */
export interface BrowserWork {
  /** The pool's name, as other machines hear it. */
  name: string | null;
  slots: number;
  /** The runs in its slots: each one's task and queue, and since when. */
  runs: RunHere[];
  /** The runs that last ended in it, newest first, and how. */
  done: RunDone[];
  /** Whether it takes no new tasks just now, as its person's availability mode says. */
  paused: boolean;
  /** The queues it serves: those the account lists, and those pages of this browser lend it to. */
  serving: string[];
}

/**
 * What another tab said its pool is doing, made whole: a tab of an older
 * build says nothing of the runs that ended or of being paused.
 */
function heardWork(work: Partial<BrowserWork> | null | undefined): BrowserWork | null {
  if (!work || typeof work !== 'object') {
    return null;
  }
  return {
    name: work.name ?? null,
    slots: Number(work.slots) || 0,
    runs: Array.isArray(work.runs) ? work.runs : [],
    done: Array.isArray(work.done) ? work.done : [],
    paused: work.paused === true,
    serving: Array.isArray(work.serving) ? work.serving : [],
  };
}

/** Where the tab running this browser's pool says what it is doing, and where the others ask it to. */
const WORK_CHANNEL = 'patchwork-tasks-work';

/** What a page where nothing has started a pool host is. */
export const NOT_STARTED: PoolHostStatus = { state: 'not started', busy: 0, slots: SLOTS, id: null, name: null };

/** What a view in a frame that cannot look into the page around it sees, where nothing in the frame has started a pool host. */
const OUT_OF_SIGHT: PoolHostStatus = { ...NOT_STARTED, state: 'out of sight' };

/**
 * Whether this page is inside a frame that may not look into a page around
 * it: a frame of another origin than some page it is in, which includes a
 * frame sandboxed into an opaque origin (threepane's isolation mode shows
 * tools in an `<iframe sandbox="allow-scripts">`). Reading another origin's
 * `document` throws, so each page above is tried in turn. Such a frame's
 * pool host, if it has one, is in the page around it, which keeps its pool
 * hosts on its own window, out of the frame's reach: what the frame holds
 * itself is all it can know. A frame of the same origin all the way up is
 * not out of sight: it can see that nothing in itself started a pool host,
 * and says so.
 */
export function poolOutOfSight(view: Window = window): boolean {
  let frame = view;
  while (frame.parent && frame.parent !== frame) {
    try {
      void frame.parent.document;
    } catch {
      return true;
    }
    frame = frame.parent;
  }
  return false;
}

export interface PoolHost {
  status(): PoolHostStatus;
  /** Calls `listener` whenever the status changes. Returns how to stop. */
  subscribe(listener: (status: PoolHostStatus) => void): () => void;
  /** Keeps this page in the pool until the returned function is called. */
  hold(): () => void;
}

/**
 * Starts the page's pool host and holds it: one host per page and build,
 * however many things start it, kept in the pool while any of them holds it.
 * A newer build loaded into the same page starts its own, and this one
 * stands down for it as for any other tab. `hostRepo` is the site's Repo,
 * which the account document comes from. Returns how to let go, once.
 */
export function startPoolHost(hostRepo: Repo | undefined): () => void {
  const hosts = pageHosts();
  let host = hosts.poolHosts[BUILD] as BrowserPoolHost | undefined;
  if (!host) {
    host = hosts.poolHosts[BUILD] = new BrowserPoolHost();
    hosts.hostsChanged.dispatchEvent(new Event('change'));
  }
  if (hostRepo) {
    host.followAccount(hostRepo);
  }
  return host.hold();
}

/**
 * Calls `listener` with the status of this page's pool host now and whenever
 * it changes, starting nothing: while there is none, `NOT_STARTED`, or
 * `OUT_OF_SIGHT` in a frame that cannot see the page around it. Of hosts
 * of two builds in one page, the newer's, which is the one that can run the
 * pool. Returns how to stop.
 */
export function watchPoolHost(listener: (status: PoolHostStatus) => void): () => void {
  const hosts = pageHosts();
  const none = poolOutOfSight() ? OUT_OF_SIGHT : NOT_STARTED;
  let watched: PoolHost | null | undefined; // null: none, once looked
  let unsubscribe = () => {};
  const look = () => {
    const builds = Object.keys(hosts.poolHosts).map(Number).sort((a, b) => b - a);
    const newest: PoolHost | null = builds.length ? hosts.poolHosts[builds[0]] : null;
    if (newest === watched) {
      return;
    }
    unsubscribe();
    watched = newest;
    unsubscribe = newest ? newest.subscribe(listener) : () => {};
    listener(newest ? newest.status() : none);
  };
  hosts.hostsChanged.addEventListener('change', look);
  look();
  return () => {
    hosts.hostsChanged.removeEventListener('change', look);
    unsubscribe();
  };
}

/**
 * Where a page keeps its pool hosts, by build, on the window, so that two
 * copies of this module (two builds of the package in one page) find each
 * other's, and `hostsChanged`, which says a host has been made.
 */
function pageHosts(): { poolHosts: Record<number, PoolHost>; hostsChanged: EventTarget } {
  const tab = window as any;
  tab.patchworkTasks ??= {};
  tab.patchworkTasks.poolHosts ??= {};
  tab.patchworkTasks.hostsChanged ??= new EventTarget();
  return tab.patchworkTasks;
}

interface Held {
  worker: Worker;
  /** The worker has said its pool is ready. */
  ready: boolean;
  /** Why the pool drains, once the worker has been told to: told once, whatever the reasons. */
  drain: Drain | null;
  /** Runs going on, as the worker last said. */
  busy: number;
  /** What they are, as the worker last said. */
  runs: RunHere[];
  /** The runs that last ended in it, as the worker last said. */
  done: RunDone[];
  /** Whether it takes no new tasks just now, as the worker last said. */
  paused: boolean;
  /** Whether the pool takes nothing from some queue because a pool on newer rules serves it, as the worker last said. */
  outdated: boolean;
  /** Ends the pool's worker and lets go of the lock, once. */
  end(): void;
}

/** Why a running pool drains, the latest reason winning, since each is true from when it arose until the drain ends. */
type Drain = 'let go' | 'nothing served' | 'newer build';

class BrowserPoolHost implements PoolHost {
  private current: PoolHostStatus = NOT_STARTED;
  private readonly listeners = new Set<(status: PoolHostStatus) => void>();
  /** The queues the pool serves: those the account lists and those pages lend this browser to. */
  private queues: ServedQueues = [];
  /** The queues the account's task storage lists, once read. */
  private listed: ServedQueues = [];
  /** The queues pages of this origin lend this browser to (`lookForLent`). */
  private lent: ServedQueues = [];
  private lendLook: ReturnType<typeof setInterval> | undefined;
  /** Whether `queues` has been read from the account (an account that names no storage is read as serving nothing). */
  private known = false;
  private following = false;
  /** How many things in this page hold it now. */
  private holds = 0;
  private asking: AbortController | null = null;
  private held: Held | null = null;
  /** Why the last pool could not run, and when it is tried again, while that stands (only while the pool is wanted). */
  private failure: { problem: string; retryAt?: number } | null = null;
  /** Between `pagehide` and `pageshow`, or `freeze` and `resume`. */
  private hidden = false;
  /** A host of a newer build wants the pool (`lookForNewer`): this one runs none while that is so. */
  private standing = false;
  /** Looks again, while standing aside, for whether the newer host still wants the pool. */
  private looking: ReturnType<typeof setInterval> | undefined;
  /** Lets go of this host's word that it wants the pool (its WANTS_LOCK), while it has given it. */
  private unwant: (() => void) | null = null;
  private readonly builds = new BroadcastChannel(BUILD_CHANNEL);
  private readonly work = new BroadcastChannel(WORK_CHANNEL);
  /** What the tab running the pool last said it does, while this one doesn't run it; forgotten once no tab runs it (`listen`). */
  private heard: BrowserWork | null = null;
  private heardFor: ReturnType<typeof setTimeout> | undefined;
  /** Counts what has been heard, so that a look at the locks that took a while knows whether anything was said meanwhile. */
  private heardTimes = 0;
  /** What this tab last said about its pool, so that it says when it stops. */
  private said = 'null';
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** The site's Repo, which the pool's workers are piped to (the first given to `followAccount`). */
  private siteRepo: Repo | null = null;

  constructor() {
    // Another host's wants have changed: is one of a newer build among them?
    this.builds.onmessage = () => void this.lookForNewer();
    // The tab that runs the pool says what it does each beat (see `show`);
    // a tab that has just opened asks it at once rather than wait for that.
    this.work.onmessage = ({ data }) => {
      if (data?.type === 'ask') {
        // only the tab that runs the pool answers: another's "nothing" would
        // blank what the rest heard from that tab
        if (this.held?.ready) {
          this.said = 'asked';
          this.show();
        }
      } else if (data?.type === 'work' && !this.held) {
        this.heard = heardWork(data.work);
        this.heardTimes += 1;
        this.listen();
        this.show();
      }
    };
    this.work.postMessage({ type: 'ask' });
    void this.lookForNewer();
    // A page has begun or stopped lending this browser to a queue.
    new BroadcastChannel(LEND_CHANNEL).onmessage = () => void this.lookForLent();
    void this.lookForLent();

    // A page that is frozen without being left (the browser freezes some
    // background tabs to save power) freezes its workers too, the pool's
    // among them, and a frozen holder keeps its lock: so it lets go on
    // `freeze` as on `pagehide`, and asks again on `resume`.
    const away = () => {
      this.hidden = true;
      this.decide();
    };
    const back = () => {
      if (this.hidden) {
        this.hidden = false;
        this.decide();
      }
    };
    // What this browser's person says it has, told to a pool running here when it changes.
    onLabelsChange(() => this.tell({ type: 'labels', has: browserLabels() }));
    // What this tab can see of its host (is its person using it?), told to
    // this browser's pool, in whichever tab that runs (host-activity.ts).
    const guest = new BroadcastChannel(AVAILABILITY_CHANNEL);
    watchHostActivity((message) => guest.postMessage(message));
    window.addEventListener('pagehide', away);
    document.addEventListener('freeze', away);
    window.addEventListener('pageshow', back);
    document.addEventListener('resume', back);
  }

  hold() {
    this.holds += 1;
    this.decide();
    let held = true;
    return () => {
      if (!held) {
        return;
      }
      held = false;
      this.holds -= 1;
      this.decide();
    };
  }

  status() {
    return this.current;
  }

  subscribe(listener: (status: PoolHostStatus) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Follows the queues to serve, from the site's Repo: the account, and the
   * storage document it names, which lists them. Only the first
   * Repo given is used.
   */
  followAccount(repo: Repo) {
    this.siteRepo ??= repo;
    if (this.following) {
      return;
    }
    let url: AutomergeUrl | null = null;
    try {
      url = getAccountDocUrl();
    } catch {
      // no account can be found here: nothing is served
    }
    if (!url) {
      this.setQueues([]);
      return;
    }
    this.following = true;
    // The account, followed for as long as the page lives, names the storage
    // document, which is followed until the account names another.
    let storageUrl: AutomergeUrl | null | undefined; // undefined: not read yet
    let unfollowStorage = () => {};
    followDoc(repo, url, (account) => {
      const next = storageUrlOf(account) as AutomergeUrl | null;
      if (next === storageUrl) {
        return;
      }
      unfollowStorage();
      storageUrl = next;
      // Until the newly named document is here, the list being served stays
      // as it was: the pointer changes only when the document is first made
      // (from none, when nothing was served).
      unfollowStorage = next ? followDoc(repo, next, (storage) => this.setQueues(servedQueuesOf(storage))) : () => {};
      if (!next) {
        this.setQueues([]);
      }
    });
  }

  /** What the account's task storage lists has been read, or has changed. */
  private setQueues(listed: ServedQueues) {
    this.known = true;
    this.listed = listed;
    this.serveAll();
  }

  /**
   * Serves what the account lists and what pages lend to, telling the pool
   * only if that is not what is served already, and then acts on it (`decide`
   * may be called whenever: it only acts on what is now).
   */
  private serveAll() {
    const queues = [...new Set([...this.listed, ...this.lent])] as ServedQueues;
    if (JSON.stringify(queues) !== JSON.stringify(this.queues)) {
      this.queues = queues;
      this.tell({ type: 'serve', queues });
    }
    this.decide();
  }

  /**
   * Reads which queues pages of this origin lend this browser to, and serves
   * them beside the account's. A page says when its lending changes; one
   * that is closed says nothing, its lock just goes, so while anything is
   * lent this looks again every lapse.
   */
  private async lookForLent() {
    const lent = await lentQueues();
    if (JSON.stringify(lent) === JSON.stringify(this.lent)) {
      return;
    }
    this.lent = lent;
    clearInterval(this.lendLook);
    this.lendLook = lent.length > 0 ? setInterval(() => void this.lookForLent(), LAPSE_MS) : undefined;
    if (this.known) {
      this.serveAll();
    }
  }

  private tell(message: ToPoolWorker) {
    this.held?.worker.postMessage(message);
  }

  /**
   * Why this page should not run the pool now, or null when it should. A
   * hidden page comes first, whatever else holds: a pool left to drain in a
   * frozen page keeps the lock, with its runs unheard, until the page wakes,
   * so it is ended at once instead.
   */
  private unwanted(): Drain | 'hidden' | 'unread' | null {
    if (this.hidden) {
      return 'hidden';
    }
    if (this.standing) {
      return 'newer build';
    }
    if (this.holds === 0) {
      return 'let go';
    }
    if (!this.known) {
      return 'unread';
    }
    if (this.queues.length === 0) {
      return 'nothing served';
    }
    return null;
  }

  /**
   * Acts on what is now, after anything that bears on it changes: asks for
   * the lock when the pool is wanted here, and otherwise stops asking and
   * drains a pool running here (or, in a hidden page, ends it at once). Then
   * says the status that follows. Called again with nothing changed, it does
   * nothing more.
   */
  private decide() {
    const why = this.unwanted();
    if (!why) {
      this.ask();
    } else {
      this.asking?.abort();
      this.asking = null;
      // A failure is tried again only for as long as the pool is wanted:
      // wanted again later, it is tried at once.
      clearTimeout(this.retry);
      this.failure = null;
      if (!this.held || why === 'unread') {
        // nothing runs here (and a pool runs only once the list has been read)
      } else if (why === 'hidden') {
        notePoolLeft();
        this.held.end();
      } else {
        if (!this.held.drain) {
          this.tell({ type: 'stop', drain: true });
        }
        this.held.drain = why;
      }
    }
    // One whose pool will not start does not hold older builds back while it waits to try again.
    this.sayWants(!why && !this.failure);
    this.show();
  }

  /**
   * Says, for as long as it is so, that this host wants the pool: holds its
   * WANTS_LOCK, and tells the other hosts to look when that changes.
   */
  private sayWants(wants: boolean) {
    if (wants === !!this.unwant || !navigator.locks) {
      return;
    }
    if (!wants) {
      this.unwant!();
      this.unwant = null;
      return;
    }
    let release!: () => void;
    const until = new Promise<void>((resolve) => (release = resolve));
    this.unwant = release;
    navigator.locks
      .request(`${WANTS_LOCK}${BUILD}`, { mode: 'shared' }, () => {
        this.builds.postMessage({ build: BUILD });
        return until;
      })
      .then(() => this.builds.postMessage({ build: BUILD }))
      .catch((error) => console.error('tasks: saying this page wants the pool failed', error));
  }

  /** Stands aside while a host of a newer build wants the pool, and no longer once none does. */
  private async lookForNewer() {
    const standing = await newerWants();
    if (standing === this.standing) {
      return;
    }
    this.standing = standing;
    clearInterval(this.looking);
    // A newer host whose tab is closed says nothing: its lock just goes.
    this.looking = standing ? setInterval(() => void this.lookForNewer(), LAPSE_MS) : undefined;
    this.decide();
  }

  /**
   * While this tab shows what another tab's pool is doing: after a lapse with
   * nothing more said, asks that tab again, and forgets what it said only if
   * no tab holds the pool's lock any more. Quiet is no sign that the tab has
   * gone: the tab that runs the pool is often hidden, and a hidden page's
   * timers slow to one a minute, so its beat can fall silent for most of a
   * minute while it runs. What it is asked it answers at once, as a message
   * wakes a hidden page as a timer does not. A tab that has gone lets go of
   * the lock (a closed tab's locks are let go by the browser), so the lock is
   * what says whether anyone still runs it. Where there are no Web Locks, no
   * pool runs either, and quiet is all there is to go by.
   */
  private listen() {
    clearTimeout(this.heardFor);
    this.heardFor = undefined;
    if (!this.heard) {
      return;
    }
    const times = this.heardTimes;
    this.heardFor = setTimeout(async () => {
      this.work.postMessage({ type: 'ask' });
      const someone = await poolHeld();
      if (times !== this.heardTimes || !this.heard) {
        return; // something was said meanwhile, which set its own wait
      }
      if (someone) {
        this.listen();
      } else {
        this.heard = null;
        this.show();
      }
    }, LAPSE_MS);
  }

  /**
   * Says the status that follows from what is now. A failure stands only
   * while the pool is wanted and none runs here: `decide` clears it when the
   * pool is not wanted, and a pool is started only when there is none.
   */
  private show() {
    const mine: BrowserWork | null = this.held?.ready
      ? {
          name: this.current.name,
          slots: this.current.slots,
          runs: this.held.runs,
          done: this.held.done,
          paused: this.held.paused,
          serving: [...new Set([...this.listed, ...this.lent])].sort(),
        }
      : null;
    // said each beat while it runs (the status poll calls this), as soon as
    // it changes (the worker says its status unasked then), and once when it stops
    const saying = JSON.stringify(mine);
    if (mine || saying !== this.said) {
      this.work.postMessage({ type: 'work', work: mine });
      this.said = saying;
    }
    const work = (this.held ? mine : this.heard) ?? undefined;
    this.set({
      state: this.state(),
      busy: this.held?.busy ?? 0,
      outdated: this.held?.outdated ? true : undefined,
      lent: this.lent.length > 0 ? this.lent.length : undefined,
      work,
      paused: work?.paused ? true : undefined,
      problem: this.failure?.problem,
      retryAt: this.failure?.retryAt,
    });
  }

  private state(): PoolHostState {
    if (this.held) {
      const { drain } = this.held;
      if (drain) {
        return drain === 'newer build' ? 'handing over' : drain === 'let go' ? 'letting go' : 'winding down';
      }
      return this.held.ready ? 'running' : 'starting';
    }
    if (this.standing) {
      return 'stood down';
    }
    if (this.holds === 0) {
      return 'not started';
    }
    if (!this.known) {
      return 'reading';
    }
    if (this.queues.length === 0) {
      return 'serves nothing';
    }
    return this.failure ? 'unavailable' : 'waiting';
  }

  private set(change: Partial<PoolHostStatus>) {
    const next = { ...this.current, ...change };
    if (JSON.stringify(next) === JSON.stringify(this.current)) {
      return;
    }
    this.current = next;
    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch (error) {
        console.error('tasks: a pool status listener failed', error);
      }
    }
  }

  /** Asks for the lock, unless this page has it, is asking, or is waiting to try again after a failure. */
  private ask() {
    if (this.asking || this.held || this.failure) {
      return;
    }
    if (!navigator.locks) {
      // Never tried again: without Web Locks it never could run.
      this.failure = { problem: 'this browser cannot keep its tabs to one pool (it has no Web Locks)' };
      return;
    }
    const asking = new AbortController();
    this.asking = asking;
    navigator.locks
      .request(POOL_LOCK, { mode: 'exclusive', signal: asking.signal }, () => {
        if (this.asking === asking) {
          this.asking = null;
        }
        return this.runPool();
      })
      .catch((error) => {
        if (this.asking === asking) {
          this.asking = null;
        }
        if (error?.name !== 'AbortError') {
          console.error('tasks: asking for the pool lock failed', error);
        }
      });
  }

  /** Runs the pool while this page holds the lock: the lock is let go when the promise settles. */
  private runPool(): Promise<void> {
    if (this.unwanted()) {
      // no longer wanted between asking and being given the lock
      this.show();
      return Promise.resolve();
    }
    // The queues are read from the site's Repo, so a read list has one; and
    // a pool is only ever run from it.
    const site = this.siteRepo!;
    return new Promise<void>((release) => {
      const id = browserPoolId();
      const name = browserPoolName(id);
      const worker = new Worker(new URL('./pool-worker.ts', import.meta.url), {
        type: 'module',
        name: 'patchwork-tasks-pool',
      });
      let ended = false;
      let poll: ReturnType<typeof setInterval> | undefined;
      let startBy: ReturnType<typeof setTimeout> | undefined;
      let unfollow = () => {};
      /** The pipes to this pool's workers, by name, each with how to take it out. */
      const pipes = new Map<string, () => void>();
      const unpipe = (name: string) => {
        pipes.get(name)?.();
        pipes.delete(name);
      };
      const held: Held = {
        worker,
        ready: false,
        drain: null,
        busy: 0,
        runs: [],
        done: [],
        paused: false,
        outdated: false,
        end: () => {
          if (ended) {
            return;
          }
          ended = true;
          clearInterval(poll);
          clearTimeout(startBy);
          unfollow();
          worker.terminate();
          [...pipes.keys()].forEach(unpipe);
          if (this.held === held) {
            this.held = null;
          }
          release();
        },
      };
      this.held = held;
      // what another tab said of the pool is past: this tab runs it now. It
      // says so to the others at once, as it has nothing to say until its
      // worker is ready: a tab that ran the pool and crashed said nothing as
      // it went, and its last runs would otherwise stand in the other tabs.
      this.heard = null;
      this.listen();
      this.said = 'taken';
      this.current = { ...this.current, id, name }; // said with the state that follows, at once
      this.show();

      const failed = (problem: string) => {
        console.error(`tasks: this browser's pool stopped: ${problem}`);
        held.end();
        if (!this.unwanted()) {
          this.failure = { problem, retryAt: Date.now() + RETRY_MS };
          clearTimeout(this.retry);
          this.retry = setTimeout(() => {
            this.failure = null;
            this.decide();
          }, RETRY_MS);
        }
        this.decide();
      };
      // Once the pool has said it is ready, an error event from its worker
      // is something that escaped the worker's code (from inside its Repo,
      // say), not the worker dying: a worker goes on after an uncaught
      // error. Ending the pool for it would cost every run it has, and leave
      // a tab with no other tab serving nothing for RETRY_MS. A pool that
      // has really died, or is stuck, is noticed by its silence instead:
      // `unansweredSince` is when the oldest status request still without
      // an answer was sent, looked at on each request.
      let unansweredSince: number | null = null;
      worker.onmessage = ({ data }: MessageEvent<FromPoolWorker>) => {
        if (ended) {
          if (data?.type === 'link') {
            data.port.close();
          }
          return; // a message sent before the worker was ended
        }
        switch (data?.type) {
          case 'link':
            pipes.set(`run ${data.id}`, pipe(site, data.port));
            break;
          case 'unlink':
            unpipe(`run ${data.id}`);
            break;
          case 'ready':
            held.ready = true;
            clearTimeout(startBy);
            // from here on, runs this pool leaves open were not left on purpose
            forgetPoolLeft();
            unansweredSince = null;
            this.show();
            break;
          case 'status':
            // asked for by the poll, or said unasked the moment something changed
            unansweredSince = null;
            held.busy = data.busy;
            held.runs = data.runs ?? [];
            held.done = data.done ?? [];
            held.paused = data.paused === true;
            held.outdated = data.outdated > 0;
            this.show();
            break;
          case 'stopped':
            held.end();
            this.decide();
            break;
          case 'failed':
            failed(data.message);
            break;
        }
      };
      worker.onerror = (event: ErrorEvent) => {
        event.preventDefault();
        if (held.ready) {
          console.error(`tasks: this browser's pool hit an error, and goes on: ${event.message}`);
        } else {
          failed(event.message || 'its worker could not be started');
        }
      };

      const link = new MessageChannel();
      pipes.set('pool', pipe(site, link.port1));
      worker.postMessage(
        {
          type: 'start',
          id,
          name,
          slots: SLOTS,
          queues: this.queues,
          has: browserLabels(),
          contact: getContactUrl(),
          leftOnPurpose: poolWasLeft(),
          importMap: pageImportMap(),
          baseURI: document.baseURI,
          link: link.port2,
        } satisfies ToPoolWorker,
        [link.port2],
      );
      startBy = setTimeout(() => {
        if (!held.ready) {
          failed(`its worker did not start within ${START_MS / 1000} s`);
        }
      }, START_MS);
      unfollow = followRegistries({ getAllRegistries }, (snapshot) => worker.postMessage({ type: 'plugins', snapshot } satisfies ToPoolWorker));
      // The status the badge shows, and the pool's sign of life. A hidden
      // page's timers slow to one a minute after five minutes, so silence is
      // measured from when a request was sent, not counted in requests.
      poll = setInterval(() => {
        if (held.ready && unansweredSince !== null && Date.now() - unansweredSince > UNANSWERED_MS) {
          failed(`its worker has not answered for ${Math.round((Date.now() - unansweredSince) / 1000)} s`);
          return;
        }
        if (held.ready && unansweredSince === null) {
          unansweredSince = Date.now();
        }
        worker.postMessage({ type: 'status' } satisfies ToPoolWorker);
      }, BEAT_MS);
    });
  }
}

/**
 * Calls `show` with document `url` once it is here and whenever it changes,
 * until the returned function is called. A document that is not here yet is
 * never an error, only something to try again: this asks again every 2 s
 * until it has it, or until it is no longer wanted.
 */
function followDoc(repo: Repo, url: AutomergeUrl, show: (doc: unknown) => void): () => void {
  let wanted = true;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stop = () => {};
  const load = () =>
    repo.find<unknown>(url).then(
      (handle) => {
        if (!wanted) {
          return;
        }
        const changed = () => show(handle.doc());
        handle.on('change', changed);
        stop = () => handle.off('change', changed);
        changed();
      },
      () => {
        if (wanted) {
          retry = setTimeout(load, 2_000);
        }
      },
    );
  void load();
  return () => {
    wanted = false;
    clearTimeout(retry);
    stop();
  };
}

/** What the task storage document says to serve. */
function servedQueuesOf(storage: unknown): ServedQueues {
  return Object.keys(getTaskQueues(storage)) as AutomergeUrl[];
}

/** The page's import map, which the pool's Repo and a task's bare imports resolve by. */
function pageImportMap(): unknown {
  const element = document.querySelector('script[type="importmap"]');
  try {
    return JSON.parse(element?.textContent || '{}');
  } catch (error) {
    console.warn("tasks: the page's import map could not be read", error);
    return {};
  }
}
