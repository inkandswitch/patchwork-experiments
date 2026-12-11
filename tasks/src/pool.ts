// A pool: the one set of workers a machine has. It follows the queues it
// serves and the tasks they list, takes a task when it has a free slot and
// the rules say it may, runs it in a run worker it owns, says that the run is
// going on, stops it when the rules say it must, and records how it went.
// Every decision is a rule in task-rules.js; this file only applies them to
// the documents and to what has been heard.
//
// It takes only work it has what for (`has`, see `satisfies`), and no more
// runs of one code at once than its tasks say (`atOnce`, see `roomFor`); the
// next run of a code goes to the idle worker that last ran it, which still
// holds whatever the code loaded. Of what it may take, it takes its turn
// (task-advice.js): it hears the other pools serving each queue (their
// `serving`, within the lapse), and ranks those that are taking once, when it
// first sees a task listed that it may take (as the entry says, before the
// task's document is here), with itself as it last said it was, never as it
// is this instant: every pool then ranks from the same words. The pools
// take turns at the task, a HOLD_MS each, round the order, and a pool takes
// the task when it is its turn and it has a free slot; the turn of a pool
// that has said it is full for a HOLD_MS, or is no longer heard, passes to
// the next. The ranking is kept while the task stays
// takeable, and made anew when the pools taking change: one in the order
// says it has no slots, or one outside it says it has some. Until it has
// listened to a queue for LISTEN_MS it does not know who else serves it:
// it says it has no slots there (it is not taking), ranks nothing and takes
// nothing. It says `serving` every beat and whenever how many of its slots
// are busy changes, and as it stops (or stops serving a queue) it says it
// has no slots, so that nobody waits for it.
//
// A run SETTLES (`settles`) once the pool has held it for BEAT_MS from when
// its taking was saved and nothing stops it: the pool then tells its worker,
// once, which resolves the code's `ctx.settled`.
//
// It writes three things and nothing else: a run appended when it takes a
// task, that run completed when it is over, and an entry deleted when its
// task has ended. Whether a run is going on is said on the task's channel
// (`task progress`), never written.
//
// It runs anywhere: the documents come from anything with `find` and
// `flush` (and `findWithProgress`, to hear at once that a document it could
// not find has arrived), messages go through `ears`, time comes from `clock`, and the code
// runs in whatever the executor starts (a worker thread in Node, a dedicated
// worker in a browser).

import type { AutomergeUrl, DocumentId } from '@automerge/automerge-repo/slim';
import * as channel from './messages.js';
import type { RunProgressMessage, ServingMessage } from './messages.js';
import {
  BEAT_MS,
  byAsk,
  claimRun,
  delistTask,
  endRun,
  gone,
  GRACE_MS,
  interrupted,
  isOpen,
  Hearing,
  LAPSE_MS,
  LOST_TOO_OFTEN,
  MAX_LOG_LINES,
  mayClaim,
  mayDelist,
  named,
  orphans,
  RULES,
  rulesLabels,
  roomFor,
  satisfies,
  settles,
  stopReason,
  waitingWork,
} from './task-rules.js';
import { HOLD_MS, LISTEN_MS, inTurn, ranked } from './task-advice.js';
import type { Heard, LogLine, Queue, RunStatus, Task, Work } from './task-rules.js';

/** Who sent a message and its number in that sender's series (see task-client.js). */
type Stamp = { from: string; seq: number };

/** Why a run's code is told to stop: the first two are rules.ts's, `stopping` is the pool shutting down. */
export type StopReason = 'cancelled' | 'yielded' | 'stopping';

/** What a run worker is handed: the code and input exactly as the pool read them when it took the task. */
export interface Job {
  taskUrl: AutomergeUrl;
  runId: string;
  importUrl: string;
  input: unknown;
  key: string;
}

/** What a run worker says, each delivered on the pool's thread. */
export interface WorkerEvents {
  /** A line its code logged. */
  log(message: string): void;
  /** How far along its code says it is. */
  progress(value: unknown): void;
  /** Its code returned this, and what the code wrote is saved. */
  done(result: unknown): void;
  /** Its code threw, or would not load for a reason that is the code's (it is not there, it does not parse). */
  threw(message: string): void;
  /** Its code cannot be loaded on this machine, whatever it is, and was not called (see `declined` in task-rules.js). */
  declined(message: string): void;
  /** The worker is gone, expected or not. Said at most once. */
  exit(): void;
}

export interface RunWorker {
  /** Imports the job's code and calls it. Called only while the worker has no job. */
  run(job: Job): void;
  /** Aborts the code's signal with this reason. The code may still finish; the pool ignores what it says. */
  abort(reason: StopReason): void;
  /** Resolves the code's `ctx.settled`, if `runId` is still the worker's job. Said at most once per run, after `run`. */
  settle(runId: string): void;
  /** Ends the worker at once, whatever its code is doing. It says nothing after this but, perhaps, `exit`. */
  terminate(): void;
}

/** Starts run workers: a worker thread in Node, a dedicated worker in a browser. */
export interface Executor {
  /** Starts one run worker, which tells `events` what it says. It is given one job at a time. */
  start(events: WorkerEvents): RunWorker;
}

/** The part of a DocHandle a pool uses. */
export interface Handle<T> {
  readonly url: AutomergeUrl;
  readonly documentId: DocumentId;
  doc(): T | undefined;
  change(fn: (doc: T) => void): void;
  on(event: 'change' | 'delete', fn: () => void): unknown;
  off(event: 'change' | 'delete', fn: () => void): unknown;
  isDeleted?(): boolean;
}

/**
 * The part of a Repo's query for one document (what `findWithProgress`
 * returns) that a pool uses: the state it is in now, and each state it moves
 * to after `subscribe`, until the function `subscribe` returns is called.
 */
export interface Query {
  peek(): { state: string };
  subscribe(onState: (state: { state: string }) => void): () => void;
}

/** The part of a Repo a pool uses. */
export interface Docs {
  find<T>(url: AutomergeUrl): Promise<Handle<T>>;
  flush(documents?: DocumentId[]): Promise<void>;
  /**
   * The Repo's query for a document, through which the pool hears that one
   * it could not find has arrived. Without it, such a document is looked for
   * again a beat later.
   */
  findWithProgress?(url: AutomergeUrl): Query;
}

/** How messages are sent and heard on a document's channel (task-client.js, unless a test hands its own). */
export interface Ears {
  send(handle: Handle<any>, message: Stamp & { type: string }): void;
  listen(handle: Handle<any>, onMessage: (message: any) => void): () => void;
}

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(timer: unknown): void;
}

export interface PoolOptions {
  repo: Docs;
  /** Outlives restarts: a pool owns every run bearing its id. */
  id: string;
  /** For people. */
  name: string;
  slots: number;
  /**
   * What this machine has, as plain labels (`node`, `browser`, `unix`): it
   * takes only work that needs nothing else. `pool:<id>` and the labels of
   * its rules are added. Changed later with `label`.
   */
  has: string[];
  /** Whose machine this is: their contact document's url, said with what the pool says of itself. For people; no rule reads it. */
  contact?: string | null;
  executor: Executor;
  /** The queues it serves. Changed later with `serve`. */
  queues?: AutomergeUrl[];
  /**
   * Whether the pool that last had this id was ended on purpose (its page was
   * left or frozen) with no time to record its runs: the open runs it left
   * are then `interrupted`, not `lost` (see `interrupted` in task-rules.js).
   */
  leftOnPurpose?: boolean;
  ears?: Ears;
  clock?: Clock;
  /**
   * Called whenever what `running`, `finished`, `busy`, `paused` or
   * `outdated` say may have changed: a run taken, begun or ended, the pool
   * told to take or not, a pool on newer rules heard or gone quiet. For
   * people's views, which can then show it at once; it may be called when
   * nothing they show has changed.
   */
  onChange?: () => void;
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (timer) => clearInterval(timer as ReturnType<typeof setInterval>),
};

const realEars: Ears = { send: channel.send, listen: channel.listen };

/** At the least, how long between two messages about a run's logs and progress. */
const SAY_EVERY_MS = 100;

/** How many of the runs that ended here a pool remembers, for people (`finished`). */
const FINISHED_KEPT = 8;

/**
 * A document followed: its handle once found. One that cannot be found yet is
 * found again the moment the Repo says it has arrived, or else a beat later.
 */
interface Followed<T> {
  handle?: Handle<T>;
  loading?: boolean;
  retryAt?: number;
  /** Stops listening to the document's handle and channel, once it is found. */
  stop?: () => void;
  /** Stops listening for its arrival, while it is listened for (see `awaitArrival`). */
  unawait?: () => void;
  /** Clears the timer set to look again later (a hold's end; for a queue, the end of its listening), while one is set. */
  unhold?: () => void;
}

/** A document as it is now: nothing for one not found yet or deleted. */
function read<T>(handle: Handle<T> | undefined): T | undefined {
  return !handle || handle.isDeleted?.() ? undefined : handle.doc();
}

/** Lets go of a followed document: nothing it listens to calls the pool again. */
function letGo(followed: Followed<unknown>) {
  followed.stop?.();
  followed.stop = undefined;
  followed.unawait?.();
  followed.unawait = undefined;
  followed.unhold?.();
}

/**
 * A task followed, with what has been heard of its runs. Each task has its
 * own: a copy of a task carries the original's runs, names and all, and what
 * is heard of the original says nothing about the copy.
 */
interface FollowedTask extends Followed<Task> {
  hearing: Hearing;
  /** How this pool ranked the pools for the task, and when; kept until the task is found not takeable, or a pool `ahead` says it has no slots. */
  firstSight?: Sight;
}

/** Forgets how the pools were ranked for a task, and the timer set to look at it again. */
function unrank(followed: FollowedTask) {
  followed.firstSight = undefined;
  followed.unhold?.();
}

/**
 * A ranking made when a task was first seen takeable: when, on this pool's
 * clock, on which queue, this pool's place (0 is preferred), how many were
 * ranked, and the pools ranked before this one, which it holds back for.
 */
interface Sight {
  at: number;
  queue: AutomergeUrl;
  /** The pools that take turns at the task, this one among them, in order (see task-advice.js). Ranked anew when the pools taking change. */
  order: string[];
  /** The pools that had said they were full when this was ranked, each with since when (`HeardPool.fullSince`): full, then, with something else. */
  fullThen: Map<string, number>;
  /** Whether this pool had said it was full itself, then: the others pass its turn on at once, as it does theirs. */
  fullMyself: boolean;
}

/** Another pool heard serving a queue: what it last said of itself, and when, on this pool's clock. */
interface HeardPool {
  has: string[];
  slots: number;
  busy: number;
  /** The number of the rules it goes by (see `RULES`). */
  rules: number;
  at: number;
  /** Since when, on this pool's clock, every word heard from it has said all its slots are busy; absent while it has one free. */
  fullSince?: number;
}

interface Served extends Followed<Queue> {
  /** The other pools heard serving it, by id. */
  heard: Map<string, HeardPool>;
  /** When this pool began listening to the queue's channel, on its own clock. */
  listeningSince?: number;
  /** What this pool last said of itself on the queue's channel: how it ranks itself, as the others rank it. */
  said?: { slots: number; busy: number };
}

/** A task a served queue lists: its entry, as `waitingWork` reads it, and the queue it is on. */
interface Listing {
  work: Work;
  queue: Handle<Queue>;
  served: Served;
}

interface Slot {
  worker: RunWorker;
  run: Running | null;
  /** The code it was last handed, which it may still hold (a model it loaded, say). */
  code?: string;
  /** Terminated or exited: it says nothing more that counts, and is never handed a job. */
  gone: boolean;
}

/** A run in one of a pool's slots, as people are shown it. */
export interface RunHere {
  queue: AutomergeUrl;
  task: AutomergeUrl;
  /** The run's id, as its task's `runs` records it. */
  run: string;
  /** The key its task is listed under on the queue. */
  key: string;
  /** When its start was saved and its job handed over, on the pool's clock. */
  since?: number;
}

/** A run that ended in this pool, as people are shown it: what it was, when it ended (on the pool's clock), and how, as its record says. */
export interface RunDone {
  queue: AutomergeUrl;
  task: AutomergeUrl;
  run: string;
  key: string;
  since?: number;
  ended: number;
  status: string;
}

interface Running {
  id: string;
  key: string;
  /** Its task's code, as read when it was taken. */
  code: string;
  task: Handle<Task>;
  queue: Handle<Queue>;
  /** Null until the run's start is saved and its job handed over. */
  slot: Slot | null;
  /** Why it is being stopped, once that is decided; its status is this, whatever its code does. */
  stopping: StopReason | null;
  /** Its completion has been written: nothing more is done for it. */
  over: boolean;
  logs: LogLine[];
  unsaid: LogLine[];
  progress: unknown;
  progressNew: boolean;
  beat?: unknown;
  sayTimer?: unknown;
  /** When its start was saved and its job handed over, on the pool's clock: what settling is counted from. */
  heldSince?: number;
  /** Its worker has been told it settled: said once, never again. */
  settled: boolean;
  /** Looks again when the run will have been held for BEAT_MS. */
  settleTimer?: unknown;
  kill?: unknown;
  finished: Promise<void>;
  finish: () => void;
}

export class Pool {
  private readonly clock: Clock;
  private readonly ears: Ears;
  private readonly queues = new Map<AutomergeUrl, Served>();
  private readonly tasks = new Map<AutomergeUrl, FollowedTask>();
  private readonly runs = new Map<string, Running>();
  private idle: Slot[] = [];
  private stopped = false;
  /** Not taking new tasks for now (see `taking`). */
  private notTaking = false;
  /** The runs that ended here, newest first, at most FINISHED_KEPT (see `finished`). */
  private lastEnded: RunDone[] = [];
  /** The queues `outdated` last said, so that a change in them is told (`changed`). */
  private outdatedSaid = '[]';
  private reviewing = false;
  private again = false;
  private readonly tick: unknown;
  private readonly stamp = channel.stamper();
  /** What this pool has: what it was told, the labels of its rules, and its own `pool:<id>`. */
  has: string[];

  constructor(private readonly options: PoolOptions) {
    this.clock = options.clock ?? realClock;
    this.ears = options.ears ?? realEars;
    this.has = this.labelled(options.has);
    // The beat: says the pool serves, and looks again, so that a run gone
    // unheard is noticed without anything changing.
    this.tick = this.clock.setInterval(() => {
      this.sayServingEverywhere();
      this.review();
    }, BEAT_MS);
    this.serve(options.queues ?? []);
  }

  /** How many slots have a run in them, from the moment it is taken until its end is saved. */
  get busy() {
    return this.runs.size;
  }

  /** The runs in its slots, for people: what is being run here, for which queue, and since when (on this pool's clock, once its start is saved). */
  get running(): RunHere[] {
    return [...this.runs.values()].map((run) => ({
      queue: run.queue.url,
      task: run.task.url,
      run: run.id,
      key: run.key,
      ...(run.heldSince === undefined ? {} : { since: run.heldSince }),
    }));
  }

  /**
   * The last runs that ended here, newest first, for people: those whose end
   * this pool recorded, whatever it was, kept only while the pool lives. A
   * run is here from the moment it leaves `running`.
   */
  get finished(): RunDone[] {
    return [...this.lastEnded];
  }

  /** Whether it has been told not to take new tasks for now (see `taking`). */
  get paused(): boolean {
    return this.notTaking;
  }

  /**
   * The queues it takes nothing from just now because a pool on newer rules
   * is heard serving them (see `RULES`): its person should load the newer
   * build.
   */
  get outdated(): AutomergeUrl[] {
    const now = this.clock.now();
    return [...this.queues].filter(([, served]) => this.outdatedOn(served, now)).map(([url]) => url);
  }

  /** Whether a pool on newer rules than this one's is heard serving the queue. */
  private outdatedOn(served: Served, now: number) {
    return [...served.heard.values()].some((pool) => pool.rules > RULES && now - pool.at < LAPSE_MS);
  }

  /**
   * Which runs of one task this pool counts as heard: its own run of that
   * task always, and the rest as that task's channel has said.
   */
  heardOf(taskUrl: AutomergeUrl): Heard {
    const hearing = this.tasks.get(taskUrl)?.hearing;
    return (runId) =>
      this.runs.get(runId)?.task.url === taskUrl || (hearing ? hearing.heard(runId) : true);
  }

  /** Sets the queues served. A run from a queue no longer served goes on to its end. */
  serve(queues: AutomergeUrl[]) {
    for (const [url, queue] of this.queues) {
      if (!queues.includes(url)) {
        this.sayServing(queue, true);
        letGo(queue);
        this.queues.delete(url);
      }
    }
    for (const url of queues) {
      if (!this.queues.has(url)) {
        this.queues.set(url, { heard: new Map() });
      }
    }
    this.review();
  }

  private labelled(has: string[]) {
    return [...new Set([...has, ...rulesLabels(), `pool:${this.options.id}`])];
  }

  /**
   * Says anew what this machine has (its person gave it a label, or took one
   * away). It says so on every queue and looks again at what is listed; the
   * runs it has go on, whatever they needed.
   */
  label(has: string[]) {
    const next = this.labelled(has);
    if (this.stopped || JSON.stringify(next) === JSON.stringify(this.has)) {
      return;
    }
    this.has = next;
    this.sayServingEverywhere();
    this.review();
  }

  /**
   * Whether it takes new tasks. Told not to (its machine's person is busy,
   * see availability.ts), it says it has no slots on every queue, as it does
   * while still listening, so that nobody holds back for it, and takes
   * nothing; the runs it has go on. Told to again, it says its slots and
   * looks at what is listed.
   */
  taking(on: boolean) {
    if (this.stopped || this.notTaking === !on) {
      return;
    }
    this.notTaking = !on;
    this.changed();
    this.sayServingEverywhere();
    this.review();
  }

  /**
   * Takes nothing more, stops every run with `stopping`, which records it
   * `interrupted` (killing its worker GRACE_MS later if need be), saves, and resolves.
   */
  async stop() {
    if (!this.stopped) {
      this.stopped = true;
      this.clock.clearInterval(this.tick);
      // its last word on each queue: no slots, so that nobody holds back for it
      for (const queue of this.queues.values()) {
        this.sayServing(queue, true);
      }
      for (const run of this.runs.values()) {
        this.stopRun(run, 'stopping');
      }
    }
    await Promise.all([...this.runs.values()].map((run) => run.finished));
    for (const slot of this.idle) {
      this.endWorker(slot);
    }
    this.idle = [];
    for (const followed of [...this.queues.values(), ...this.tasks.values()]) {
      letGo(followed);
    }
    await this.options.repo.flush().catch((error) => console.error('pool: saving on stop failed', error));
  }

  /** Looks at everything again. Called whenever a document or what is heard changes, and every beat. */
  private review = () => {
    // A change this makes calls back here at once; it is looked at once this pass is done.
    if (this.reviewing) {
      this.again = true;
      return;
    }
    this.reviewing = true;
    try {
      do {
        this.again = false;
        this.reviewOnce();
      } while (this.again);
    } finally {
      this.reviewing = false;
    }
    // Every word heard from another pool, and every beat, is looked at here,
    // so this is where a pool on newer rules coming or going is noticed.
    const outdated = JSON.stringify(this.outdated);
    if (outdated !== this.outdatedSaid) {
      this.outdatedSaid = outdated;
      this.changed();
    }
  };

  /** Tells whoever watches for people (`onChange`) that what they are shown may have changed. */
  private changed() {
    const { onChange } = this.options;
    if (onChange) {
      attempt('telling of a change', onChange);
    }
  }

  // Anyone can write a queue or a task, so each document, run and piece of
  // work is looked at on its own (`attempt`): one that throws spoils only its
  // own part of the pass.
  private reviewOnce() {
    const now = this.clock.now();
    const listed = this.listedWork();
    this.followTasks(listed, now);
    this.reviewRuns(now);
    for (const listing of listed) {
      attempt('looking at a task its queue lists', () => this.consider(listing, now));
    }
  }

  /** What the served queues list, in the order to take it (`byAsk`). A queue whose document is gone lists nothing. */
  private listedWork(): Listing[] {
    const listed: Listing[] = [];
    for (const [url, served] of this.queues) {
      if (!served.handle) {
        this.load(url, served, () => this.queues.get(url) === served, (handle) => {
          const unlisten = this.ears.listen(handle, (message) => this.onQueueMessage(served, handle, message));
          this.startListening(served);
          return unlisten;
        });
        continue;
      }
      for (const work of waitingWork(read(served.handle))) {
        listed.push({ work, queue: served.handle, served });
      }
    }
    return listed.sort((a, b) => byAsk(a.work, b.work));
  }

  /** Follows every task listed and every task this pool has a run of, and lets go of the rest. */
  private followTasks(listed: Listing[], now: number) {
    const { id } = this.options;
    const wanted = new Set<AutomergeUrl>(listed.map(({ work }) => work.taskUrl as AutomergeUrl));
    for (const run of this.runs.values()) {
      wanted.add(run.task.url);
    }
    for (const url of wanted) {
      if (!this.tasks.has(url)) {
        this.tasks.set(url, { hearing: new Hearing(this.clock) });
      }
    }
    for (const [url, followed] of this.tasks) {
      if (!wanted.has(url)) {
        letGo(followed);
        this.tasks.delete(url);
        continue;
      }
      const handle = followed.handle;
      if (!handle) {
        this.load(url, followed, () => this.tasks.get(url) === followed, (handle) =>
          this.ears.listen(handle, (message) => this.onTaskMessage(url, message)),
        );
        continue;
      }
      attempt('reading a task', () => {
        const task = read(handle);
        followed.hearing.saw(task?.runs);
        // Its own past: runs the pool that had this id before started and
        // never completed, because it crashed (`gone`) or was ended on
        // purpose (`interrupted`). A task followed without a run of this
        // pool's is one a served queue lists.
        const missing = this.options.leftOnPurpose ? interrupted : gone;
        for (const run of orphans(task, id, (runId) => this.runs.get(runId)?.task.url === url)) {
          handle.change((doc) => {
            const status = missing(doc, run.id, 'this');
            const logs = status === 'failed' ? [{ timestampMillis: now, message: LOST_TOO_OFTEN }] : [];
            endRun(doc, run.id, { status, end: now, logs });
          });
        }
      });
    }
  }

  /** Stops each run that must stop, and tells each that has settled so. */
  private reviewRuns(now: number) {
    for (const run of this.runs.values()) {
      if (!run.stopping && !run.over) {
        attempt('deciding whether to stop a run', () => {
          const reason = this.stopFor(run);
          if (reason) {
            this.stopRun(run, reason);
          }
        });
      }
      if (!run.stopping && !run.over && run.slot && !run.settled) {
        attempt('deciding whether a run has settled', () => this.settleIfDue(run, now));
      }
    }
  }

  /** Looks at one task a served queue lists: lets its entry go if it has ended, and takes it if this pool may and it is its turn. */
  private consider({ work, queue, served }: Listing, now: number) {
    const followed = this.tasks.get(work.taskUrl as AutomergeUrl);
    if (!followed) {
      return;
    }
    // What it needs is asked of the entry first and of the task last (see `mayClaim`).
    // (not from a queue a pool on newer rules serves: the two would read its tasks differently)
    if (this.stopped || this.notTaking || this.outdatedOn(served, now) || !satisfies(this.has, work.needs)) {
      unrank(followed);
      return;
    }
    // The pool ranks as soon as the entry says it may take the task,
    // before the task's document is here: by the time that has been
    // fetched, the preferred pool may have taken the task and said it is
    // full, and a pool that ranked then would read that as room left for it.
    // Not while it is still listening: it has said it has no slots and
    // has not heard who else serves the queue, and a ranking made then
    // would stand once it was done (the listening's end looks again).
    if (!this.listening(served, now)) {
      followed.firstSight ??= this.rank(work, queue.url, served, now);
    }
    const handle = followed.handle;
    const task = read(handle);
    if (!handle || !task) {
      return;
    }
    const is = named(queue.doc(), work.key, work.taskUrl);
    if (mayDelist(task, is)) {
      queue.change((doc) => delistTask(doc, work.key, work.taskUrl));
    }
    // A task that has ended is not wanted, so `mayClaim` refuses one just let go above.
    if (!mayClaim(task, this.options.id, is, this.heardOf(work.taskUrl as AutomergeUrl)) || !satisfies(this.has, task.needs)) {
      unrank(followed);
      return;
    }
    // A pool still listening says it is not taking, has ranked nothing, and takes nothing.
    if (
      this.runs.size < this.options.slots &&
      roomFor(task, this.runsOf(task.importUrl)) &&
      followed.firstSight &&
      this.mayTakeNow(followed, served, now)
    ) {
      this.claim(work, queue, handle, task);
    }
  }

  /**
   * Ranks the pools for a task (`ranked`): those heard serving the queue
   * within the lapse that have what the entry says the task needs and say
   * they are taking, each as it last said, and this pool as it last said
   * too, so that its place is the one the others give it. The entry's `near`
   * is the asker's word for which pool it is next to. A pool ranks only once
   * it has done listening, so it has said it has slots and is in the order;
   * were it not, it would go after them all.
   */
  private rank(work: Work, queue: AutomergeUrl, served: Served, now: number): Sight {
    const { id } = this.options;
    const others = [...served.heard]
      .filter(([, pool]) => now - pool.at < LAPSE_MS && satisfies(pool.has, work.needs))
      .map(([pool, { slots, busy }]) => ({ pool, slots, busy }));
    const said = served.said ?? { slots: 0, busy: 0 };
    const order = ranked(work.taskUrl, work.near ?? null, [{ pool: id, ...said }, ...others]);
    const fullThen = new Map<string, number>();
    for (const [pool, heard] of served.heard) {
      if (heard.fullSince !== undefined) {
        fullThen.set(pool, heard.fullSince);
      }
    }
    // a pool that is not taking does not rank; were it to, it would go after them all
    return { at: now, queue, order: order.includes(id) ? order : [...order, id], fullThen, fullMyself: said.slots > 0 && said.busy >= said.slots };
  }

  /**
   * Whether to take a task this pool may take, now that it has a free slot:
   * whether it is this pool's turn at it (`inTurn` in task-advice.js). The
   * turns are a HOLD_MS each and go round the order; the turn of a pool that
   * is no longer heard, or is full, passes to the next that is not, so this
   * pool does not sit on a free slot for a pool that cannot take the task.
   * But a pool that has become full since this one ranked the task may be
   * full with this very task, its run still on its way here: its turn stands
   * for a HOLD_MS from when it said so, which is for that run to arrive. Where it is not its turn, a timer is set to
   * look again when the next turn begins, or when a pool before it will have
   * been full that long.
   */
  private mayTakeNow(followed: FollowedTask, served: Served, now: number): boolean {
    const { at, order, fullThen, fullMyself } = followed.firstSight!;
    const { id } = this.options;
    const waited = now - at;
    /** When the turn of a pool that has become full will pass on, for the soonest such in the order. */
    let passes = Infinity;
    const free = (pool: string) => {
      if (pool === id) {
        // Asked only with a slot free. If this pool had said it was full when it ranked the task, the
        // others passed its turn on at once, and one of them may have the task, the run still on its way:
        // a slot freed just after waits out the HOLD_MS from the ranking, unless no other is heard.
        if (fullMyself && waited < HOLD_MS && order.some((other) => other !== id && now - (served.heard.get(other)?.at ?? -Infinity) < LAPSE_MS)) {
          passes = Math.min(passes, HOLD_MS - waited);
          return false;
        }
        return true;
      }
      const heard = served.heard.get(pool);
      if (!heard || now - heard.at >= LAPSE_MS) {
        return false;
      }
      if (heard.fullSince === undefined) {
        return true;
      }
      // Full already when this pool ranked the task, and ever since: not with this task, so its turn
      // passes at once. Full since then: perhaps with this very task, and its turn stands for a HOLD_MS.
      if (fullThen.get(pool) !== heard.fullSince && now - heard.fullSince < HOLD_MS) {
        passes = Math.min(passes, heard.fullSince + HOLD_MS - now);
        return true;
      }
      return false;
    };
    if (inTurn(order, waited, free) === id) {
      followed.unhold?.();
      return true;
    }
    if (!followed.unhold) {
      const timer = this.clock.setTimeout(() => {
        followed.unhold = undefined;
        this.review();
      }, Math.min(HOLD_MS - (waited % HOLD_MS), passes));
      followed.unhold = () => {
        this.clock.clearTimeout(timer);
        followed.unhold = undefined;
      };
    }
    return false;
  }

  /**
   * Finds a document, unless that is under way, or it failed less than a beat
   * ago and the Repo has not said since that it has arrived. Once it is found,
   * `listen` begins listening to its channel and returns how to stop.
   */
  private load<T>(url: AutomergeUrl, followed: Followed<T>, still: () => boolean, listen: (handle: Handle<T>) => () => void) {
    if (this.stopped || followed.loading || this.clock.now() < (followed.retryAt ?? 0)) {
      return;
    }
    followed.loading = true;
    this.options.repo.find<T>(url).then(
      (handle) => {
        followed.loading = false;
        if (!still() || this.stopped) {
          return;
        }
        followed.unawait?.();
        followed.unawait = undefined;
        followed.handle = handle;
        const onChange = () => this.review();
        handle.on('change', onChange);
        handle.on('delete', onChange);
        const unlisten = listen(handle);
        followed.stop = () => {
          handle.off('change', onChange);
          handle.off('delete', onChange);
          unlisten?.();
        };
        this.review();
      },
      () => {
        // not found yet: never an error, only something to try again
        followed.loading = false;
        followed.retryAt = this.clock.now() + BEAT_MS;
        if (still() && !this.stopped) {
          this.awaitArrival(url, followed);
        }
      },
    );
  }

  /**
   * Finds a document again the moment it arrives. A listing can reach the
   * pool before the listed task's document can be fetched; the refused find
   * has asked the sync server for it already, and the server sends it when it
   * has it without being asked again, so the Repo's query for it turns ready
   * by itself. The pool listens to that query, once per document, from its
   * first refusal until it is found or let go; the beat stays as the fallback
   * for a Repo that cannot say.
   */
  private awaitArrival<T>(url: AutomergeUrl, followed: Followed<T>) {
    if (followed.unawait || !this.options.repo.findWithProgress) {
      return;
    }
    let query: Query;
    try {
      query = this.options.repo.findWithProgress(url);
    } catch {
      // A url the Repo cannot read never arrives; the beat goes on refusing it, as find does.
      return;
    }
    const arrived = () => {
      followed.unawait?.();
      followed.unawait = undefined;
      followed.retryAt = 0;
      this.review();
    };
    followed.unawait = query.subscribe((state) => {
      if (state?.state === 'ready') {
        arrived();
      }
    });
    // It may have arrived between the refusal and now, and then no state comes after.
    if (query.peek().state === 'ready') {
      arrived();
    }
  }

  /** A pool's word, on one task's channel, that a run of that task is going on. */
  private onTaskMessage(taskUrl: AutomergeUrl, message: Partial<RunProgressMessage> | null) {
    if (message?.type === 'task progress' && typeof message.run === 'string') {
      this.tasks.get(taskUrl)?.hearing.heardFrom(message.run);
      this.review();
    }
  }

  /**
   * Another pool's word, on a queue's channel, that it serves the queue, with
   * how many slots it has free. A pool that stops says it has none.
   */
  private onQueueMessage(served: Served, handle: Handle<any>, message: Partial<ServingMessage> | null) {
    if (message?.type !== 'serving' || typeof message.pool !== 'string' || message.pool === this.options.id) {
      return;
    }
    if (this.queues.get(handle.url) !== served) {
      return; // a queue no longer served
    }
    const now = this.clock.now();
    const slots = Number(message.slots) || 0;
    const busy = Number(message.busy) || 0;
    const wasOutdated = this.outdatedOn(served, now);
    const before = served.heard.get(message.pool);
    const wasTaking = !!before && before.slots > 0 && now - before.at < LAPSE_MS;
    served.heard.set(message.pool, {
      has: Array.isArray(message.has) ? message.has.filter((label): label is string => typeof label === 'string') : [],
      slots,
      busy,
      rules: Number(message.rules) || 1,
      at: now,
      ...(busy >= slots ? { fullSince: before?.fullSince ?? now } : {}),
    });
    if (!wasOutdated && this.outdatedOn(served, now)) {
      // a pool on newer rules has come: this one says at once that it is not taking here
      this.sayServing(served);
    }
    if (wasTaking !== slots > 0) {
      // The pools taking have changed: one that was in the order will not take its turns, or one that
      // was not now wants some. What this pool has not taken is ranked anew, as the others rank it.
      for (const task of this.tasks.values()) {
        if (task.firstSight?.queue === handle.url && task.firstSight.order.includes(message.pool) !== slots > 0) {
          unrank(task);
        }
      }
    }
    this.review();
  }

  /** Whether this pool has listened to the queue for less than LISTEN_MS, and so does not yet know who else serves it. */
  private listening(served: Served, now: number) {
    return served.listeningSince === undefined || now - served.listeningSince < LISTEN_MS;
  }

  /**
   * Begins listening to a queue whose document has been found: says at once
   * that it serves it with no slots, and at LISTEN_MS, having heard the
   * others, says its slots and looks at the queue again.
   */
  private startListening(served: Served) {
    served.listeningSince = this.clock.now();
    this.sayServing(served);
    const timer = this.clock.setTimeout(() => {
      served.unhold = undefined;
      this.sayServing(served);
      this.review();
    }, LISTEN_MS);
    served.unhold = () => {
      this.clock.clearTimeout(timer);
      served.unhold = undefined;
    };
  }

  /** A run's task as it is now, and what its key names on its queue. */
  private docsOf(run: Running) {
    return { task: read(run.task), is: named(read(run.queue), run.key, run.task.url) };
  }

  /** Why a run of this pool's must stop, or null. A task whose document is gone is wanted by nobody. */
  private stopFor(run: Running): StopReason | null {
    const { task, is } = this.docsOf(run);
    return task ? stopReason(task, run.id, is, this.heardOf(run.task.url)) : 'cancelled';
  }

  /**
   * Tells a run's worker that the run has settled, the first time `settles`
   * says so; until then, makes sure the pool looks again the moment it has
   * held the run for BEAT_MS (a timer may fire a little early on the clock it
   * is read by). Only for a run with a worker that is not being stopped.
   */
  private settleIfDue(run: Running, now: number) {
    const { task, is } = this.docsOf(run);
    if (!task || run.heldSince === undefined) {
      return;
    }
    if (settles(task, run.id, is, this.heardOf(run.task.url), run.heldSince, now)) {
      run.settled = true;
      this.stopLookingWhenHeld(run);
      const worker = run.slot!.worker;
      attempt('telling a run it has settled', () => worker.settle(run.id));
    } else if (run.settleTimer === undefined && now - run.heldSince < BEAT_MS) {
      this.lookWhenHeld(run, BEAT_MS - (now - run.heldSince));
    }
  }

  /** Looks again in `ms`, when the run will have been held for BEAT_MS. */
  private lookWhenHeld(run: Running, ms: number) {
    run.settleTimer = this.clock.setTimeout(() => {
      run.settleTimer = undefined;
      this.review();
    }, ms);
  }

  private stopLookingWhenHeld(run: Running) {
    this.clock.clearTimeout(run.settleTimer);
    run.settleTimer = undefined;
  }

  /** What a stopped run is recorded as: its reason, and for a pool that is itself stopping, a run it ended on purpose (see `interrupted`). */
  private statusOf(run: Running, reason: StopReason): RunStatus {
    if (reason !== 'stopping') {
      return reason;
    }
    const { task, is } = this.docsOf(run);
    return task ? interrupted(task, run.id, is) : 'interrupted';
  }

  /**
   * What a run this pool lost without meaning to is recorded as (see `gone`):
   * its start could not be saved, or its worker died or could not be
   * started. The run is lost, not failed; when it is the last loss a task
   * may have, its log says so.
   */
  private lostAs(run: Running): RunStatus {
    const { task, is } = this.docsOf(run);
    const status = task ? gone(task, run.id, is) : 'lost';
    if (status === 'failed') {
      this.log(run, LOST_TOO_OFTEN);
    }
    return status;
  }

  /**
   * Takes a task: appends a run, saves it, and only then hands the job, as
   * read now, to a run worker. The slot is the run's from this moment.
   */
  private claim(work: Work, queue: Handle<Queue>, task: Handle<Task>, read: Task) {
    let finish!: () => void;
    const run: Running = {
      id: crypto.randomUUID(),
      key: work.key,
      code: read.importUrl,
      task,
      queue,
      slot: null,
      stopping: null,
      over: false,
      settled: false,
      logs: [],
      unsaid: [],
      progress: undefined,
      progressNew: false,
      finished: new Promise<void>((resolve) => (finish = resolve)),
      finish: () => finish(),
    };
    const job: Job = { taskUrl: task.url, runId: run.id, importUrl: read.importUrl, input: read.input, key: work.key };
    // The run is counted only once it is appended: a change that throws takes nothing.
    task.change((doc) => claimRun(doc, { id: run.id, pool: this.options.id, start: this.clock.now() }));
    this.runs.set(run.id, run);
    this.changed();
    this.sayServingEverywhere();
    this.options.repo.flush([task.documentId]).then(
      () => this.begin(run, job),
      (error) => {
        // Its start is not saved, so its code is not called: a run this pool
        // no longer has, recorded as `gone` says, so that a pool that can
        // never save ends the task on its third loss instead of taking it for ever.
        console.error('pool: saving a run before starting it failed', error);
        this.complete(run, { status: this.lostAs(run) });
      },
    );
  }

  private begin(run: Running, job: Job) {
    const reason = run.stopping ?? this.stopFor(run);
    if (reason) {
      this.complete(run, { status: this.statusOf(run, reason) });
      return;
    }
    let slot: Slot;
    try {
      slot = this.idleFor(job.importUrl) ?? this.startWorker();
    } catch (error) {
      this.log(run, `a worker could not be started: ${(error as Error)?.message ?? error}`);
      this.complete(run, { status: this.lostAs(run) });
      return;
    }
    slot.run = run;
    slot.code = job.importUrl;
    run.slot = slot;
    // Held from now: its start is saved, and its code is about to be called.
    run.heldSince = this.clock.now();
    this.changed();
    this.say(run, true);
    run.beat = this.clock.setInterval(() => this.say(run, true), BEAT_MS);
    this.lookWhenHeld(run, BEAT_MS);
    try {
      slot.worker.run(job);
    } catch (error) {
      // A worker that cannot take its job is in a state nobody knows: it is ended, not kept.
      this.log(run, `its worker could not be handed it: ${(error as Error)?.message ?? error}`);
      this.kill(run);
      this.complete(run, { status: this.lostAs(run) });
    }
  }

  /** How many of its runs, going on or not yet saved as over, are of this code. */
  private runsOf(code: string) {
    return [...this.runs.values()].filter((run) => run.code === code).length;
  }

  /** An idle worker for a run of `code`: the one that last ran it if there is one, which may still hold what it loaded, else the last to go idle. */
  private idleFor(code: string): Slot | undefined {
    const at = this.idle.findLastIndex((slot) => slot.code === code);
    return this.idle.splice(at < 0 ? this.idle.length - 1 : at, 1)[0];
  }

  private startWorker(): Slot {
    const slot = { run: null, gone: false } as unknown as Slot;
    // What a worker says counts only while it is handed a run and has not been ended.
    const forRun =
      <Args extends unknown[]>(fn: (run: Running, ...args: Args) => void) =>
      (...args: Args) => {
        if (!slot.gone && slot.run) {
          fn(slot.run, ...args);
        }
      };
    // Its code ended with a message to log: it threw, or declined.
    const endWith = (status: RunStatus) =>
      forRun((run, message: string) => {
        this.log(run, message);
        this.ended(run, { status });
      });
    slot.worker = this.options.executor.start({
      log: forRun((run, message: string) => this.log(run, message)),
      progress: forRun((run, value: unknown) => {
        run.progress = value;
        run.progressNew = true;
        this.saySoon(run);
      }),
      done: forRun((run, result: unknown) => this.ended(run, { status: 'succeeded', result })),
      threw: endWith('failed'),
      // Not the task's failing: this machine is the wrong one for its code. The worker is kept.
      declined: endWith('declined'),
      exit: () => {
        const run = slot.gone ? null : slot.run;
        slot.gone = true;
        this.idle = this.idle.filter((it) => it !== slot);
        if (run) {
          this.log(run, 'its worker died');
          this.ended(run, { status: this.lostAs(run) });
        }
      },
    });
    return slot;
  }

  /** Its code is over by itself. A run being stopped is recorded with its reason, and its worker is not kept. */
  private ended(run: Running, how: { status: RunStatus; result?: unknown }) {
    if (run.stopping) {
      this.kill(run);
      this.complete(run, { status: this.statusOf(run, run.stopping) });
      return;
    }
    const slot = run.slot!;
    slot.run = null;
    if (!slot.gone) {
      this.idle.push(slot);
    }
    this.complete(run, how);
  }

  private stopRun(run: Running, reason: StopReason) {
    if (run.stopping || run.over) {
      return;
    }
    run.stopping = reason;
    // A run being stopped never settles.
    this.stopLookingWhenHeld(run);
    if (!run.slot) {
      return; // not started: `begin` records it once the start is saved
    }
    // The kill is set first, so that a worker that throws or answers at once from `abort` is still ended.
    run.kill = this.clock.setTimeout(() => {
      this.kill(run);
      this.complete(run, { status: this.statusOf(run, reason) });
    }, GRACE_MS);
    const worker = run.slot.worker;
    attempt('aborting a run', () => worker.abort(reason));
  }

  private kill(run: Running) {
    if (run.slot) {
      this.endWorker(run.slot);
    }
  }

  private endWorker(slot: Slot) {
    if (!slot.gone) {
      slot.gone = true;
      slot.run = null;
      attempt('ending a worker', () => slot.worker.terminate());
    }
  }

  /** Writes the run's end, once; saves it; then lets the entry go if the task has ended, and frees the slot. */
  private complete(run: Running, how: { status: RunStatus; result?: unknown }) {
    if (run.over) {
      return;
    }
    run.over = true;
    this.clock.clearInterval(run.beat);
    this.clock.clearTimeout(run.sayTimer);
    this.clock.clearTimeout(run.kill);
    this.stopLookingWhenHeld(run);
    const end = this.clock.now();
    /** How its record says it ended, once this has written that (a record already closed is not written over). */
    let recorded: RunStatus | undefined;
    try {
      run.task.change((doc) => {
        const before = recordOf(doc, run.id);
        const open = !!before && isOpen(before);
        endRun(doc, run.id, { status: how.status, result: how.result, logs: run.logs, end });
        recorded = open ? (recordOf(doc, run.id)?.status ?? undefined) : undefined;
      });
    } catch (error) {
      console.error('pool: recording the end of a run failed', error); // its document is gone
    }
    this.options.repo
      .flush([run.task.documentId])
      .catch((error) => console.error('pool: saving the end of a run failed', error))
      .then(() => {
        try {
          const { task, is } = this.docsOf(run);
          if (mayDelist(task, is)) {
            run.queue.change((doc) => delistTask(doc, run.key, run.task.url));
          }
        } catch (error) {
          console.error('pool: letting an entry go failed', error);
        }
        this.runs.delete(run.id);
        if (recorded) {
          // it leaves `running` and joins `finished` at one moment
          const done: RunDone = {
            queue: run.queue.url,
            task: run.task.url,
            run: run.id,
            key: run.key,
            ...(run.heldSince === undefined ? {} : { since: run.heldSince }),
            ended: end,
            status: recorded,
          };
          this.lastEnded = [done, ...this.lastEnded].slice(0, FINISHED_KEPT);
        }
        this.changed();
        this.sayServingEverywhere();
        run.finish();
        this.review();
      });
  }

  private log(run: Running, message: string) {
    const line = { timestampMillis: this.clock.now(), message };
    run.logs.push(line);
    if (run.logs.length > 2 * MAX_LOG_LINES) {
      run.logs.splice(0, run.logs.length - MAX_LOG_LINES);
    }
    run.unsaid.push(line);
    this.saySoon(run);
  }

  private saySoon(run: Running) {
    if (run.sayTimer === undefined && !run.over) {
      run.sayTimer = this.clock.setTimeout(() => {
        run.sayTimer = undefined;
        this.say(run, false);
      }, SAY_EVERY_MS);
    }
  }

  /** Says the run is going on (`again`), or only that there is news of it, if there is. */
  private say(run: Running, again: boolean) {
    if (run.over || (!again && !run.progressNew && run.unsaid.length === 0)) {
      return;
    }
    const withProgress = run.progressNew || (again && run.progress !== undefined);
    this.send(run.task, {
      type: 'task progress',
      run: run.id,
      ...(withProgress ? { progress: sendable(run.progress) } : {}),
      ...(run.unsaid.length > 0 ? { logs: run.unsaid } : {}),
    } satisfies Omit<RunProgressMessage, keyof Stamp>);
    run.unsaid = [];
    run.progressNew = false;
  }

  /**
   * Says it serves, on every queue it serves: every beat, and at once when
   * what it says changes (its labels, whether it is taking, how many of its
   * slots are busy). Every pool, itself included, ranks pools by the free
   * slots they last said they had, and a count a beat old would have them
   * hold back for a pool that cannot take the task.
   */
  private sayServingEverywhere() {
    if (!this.stopped) {
      for (const queue of this.queues.values()) {
        this.sayServing(queue);
      }
    }
  }

  /**
   * Says it serves the queue, with its slots; with none while it is still
   * listening to the queue, is not taking (`taking`), or hears a pool on
   * newer rules there (`outdated`), and none, `leaving`, as its last word
   * there. What it says is what it ranks itself by.
   */
  private sayServing(served: Served, leaving = false) {
    const handle = served.handle;
    if (handle) {
      const { id: pool, name } = this.options;
      const now = this.clock.now();
      const slots = leaving || this.notTaking || this.outdatedOn(served, now) || this.listening(served, now) ? 0 : this.options.slots;
      served.said = { slots, busy: this.busy };
      const contact = this.options.contact ? { contact: this.options.contact } : {};
      // how many of its runs are this queue's, for people: its busy counts every queue's
      // (and none in its last word there, which takes it off every list at once: nothing
      // it says after would correct a count)
      let running = 0;
      if (!leaving) for (const run of this.runs.values()) if (run.queue.url === handle.url) running++;
      this.send(handle, { type: 'serving', pool, name, slots, busy: this.busy, running, has: this.has, rules: RULES, ...contact } satisfies Omit<ServingMessage, keyof Stamp>);
    }
  }

  private send(handle: Handle<any>, message: { type: string; [field: string]: unknown }) {
    // What is said is advice to listeners; a listener that throws must not stop the pool.
    attempt('saying something', () => this.ears.send(handle, { ...message, ...this.stamp(handle.url) }));
  }
}

/** Does one part of the pool's work, so that what throws there is reported and spoils nothing else. */
function attempt(what: string, fn: () => void) {
  try {
    fn();
  } catch (error) {
    console.error(`pool: ${what} failed`, error);
  }
}

/** A run's record in a task, by its id; nothing where there is none. */
function recordOf(task: Task, runId: string) {
  return Array.isArray(task?.runs) ? task.runs.find((it) => it?.id === runId) : undefined;
}

/** A copy that can be sent in a message. */
function sendable(value: unknown): unknown {
  try {
    return value === undefined ? null : (JSON.parse(JSON.stringify(value)) ?? null);
  } catch {
    return String(value);
  }
}
