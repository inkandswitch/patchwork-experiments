// burst-sim.ts: what a burst of quick tasks costs on several pools, measured
// in virtual time with the real Pool (src/pool.ts) and the real rules.
//
// Run it from tasks/ (nothing touches a network; all of it takes about ten
// minutes of real time, most of them the pool's own review passes):
//
//   npx esbuild probes/burst-sim.ts --bundle --platform=node --format=esm --packages=external --log-level=warning | node --input-type=module -
//
// Add section names after the `-` to run only some of: sanity matrix cost cold variants anatomy.
// It is not a test (no `.test.` in its name), so `pnpm test` does not pick it up.
// burst-sim.results.txt beside it is what one whole run printed.
//
// WHAT IS MODELLED
// - Every pool, and the asker, is a `Party` with its own replica of each
//   document: a real Automerge document with its own random actor id. A
//   change made on one replica is sent as that Automerge change to a hub (a
//   sync server) and from there to every other replica: two crossings, each
//   `crossMs` of virtual time. With `crossMs` 0 a change is applied to every
//   replica before anyone is told of it, which is the single shared copy that
//   src/pool.test.ts's world has.
// - Messages (`ears.send`) travel the same way, with the same delay.
// - A party's first `find` of a document takes one round trip to the hub (two
//   crossings); what it then holds is what the hub had sent it by then.
// - `flush` takes `saveMs` (0 unless a variant says otherwise).
// - One virtual clock moves everything: the pools' timers, the crossings, and
//   the code, which "returns" after the task's `input.ms` unless it is stopped
//   first. Stopped code throws at once, or (`deaf`) ignores its signal.
//
// WHAT IS NOT
// - A real Repo: no sync rounds, no storage, no throttling, no reconnecting,
//   nothing lost or reordered; every crossing takes exactly `crossMs`.
// - Starting a worker (65–98 ms for a Node thread, see PLANS.md), importing
//   code, and the CPU the pool itself uses, which costs no virtual time here.
// - An asker's own behaviour (`ask` in task-client.js): the burst is written
//   with the rules' `listTask`, all entries in one change, at one `askedAt`.
// - Clock skew: all parties read one clock.
//
// Run ids come from crypto.randomUUID inside the pool; no rule reads their
// value, and the figures are the same from run to run (checked in `sanity`).

import * as A from '@automerge/automerge';
import type { AutomergeUrl, DocumentId } from '@automerge/automerge-repo/slim';
import { Pool, type Clock, type Docs, type Ears, type Executor, type Handle, type Job } from '../src/pool';
import { BEAT_MS, GRACE_MS, endingRun, listTask, recordsOf, type Queue, type Run, type Task } from '../src/task-rules.js';
import { HOLD_MS, LISTEN_MS } from '../src/task-advice.js';

// Node's own, declared here because this package has no types for Node.
declare const process: { argv: string[]; exit(code: number): never };
declare function setImmediate(fn: () => void): unknown;

// The clock

interface Timer {
  at: number;
  seq: number;
  fn: () => void;
  every?: number;
  dead: boolean;
}

/** Lets every promise that is ready run, before time moves on. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Virtual time: timers fire in order of their time, then of when they were set. A binary heap. */
class VirtualClock implements Clock {
  t = 1_000_000;
  events = 0;
  private seq = 0;
  private heap: Timer[] = [];
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => this.add(fn, ms);
  setInterval = (fn: () => void, ms: number) => this.add(fn, ms, ms);
  clearTimeout = (timer: unknown) => {
    if (timer) {
      (timer as Timer).dead = true;
    }
  };
  clearInterval = this.clearTimeout;

  private add(fn: () => void, ms: number, every?: number): Timer {
    const timer = { at: this.t + Math.max(0, ms), seq: this.seq++, fn, every, dead: false };
    this.push(timer);
    return timer;
  }
  private before(a: Timer, b: Timer) {
    return a.at < b.at || (a.at === b.at && a.seq < b.seq);
  }
  private push(timer: Timer) {
    const heap = this.heap;
    let i = heap.push(timer) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!this.before(heap[i], heap[up])) {
        break;
      }
      [heap[i], heap[up]] = [heap[up], heap[i]];
      i = up;
    }
  }
  private pop(): Timer {
    const heap = this.heap;
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let least = i;
        if (l < heap.length && this.before(heap[l], heap[least])) least = l;
        if (r < heap.length && this.before(heap[r], heap[least])) least = r;
        if (least === i) break;
        [heap[i], heap[least]] = [heap[least], heap[i]];
        i = least;
      }
    }
    return top;
  }

  /** Fires what is due, in order, until `done()` or virtual time `until`. */
  async run(until: number, done: () => boolean = () => false) {
    await turn(); // what the caller just did may have left promises ready
    while (!done()) {
      if (this.heap.length === 0 || this.heap[0].at > until) {
        this.t = until;
        return;
      }
      const timer = this.pop();
      if (timer.dead) {
        continue;
      }
      this.t = timer.at;
      if (timer.every) {
        timer.at += timer.every;
        timer.seq = this.seq++;
        this.push(timer);
      }
      this.events++;
      timer.fn();
      await turn();
    }
  }
}

/** A small seeded generator (mulberry32), so that a run can be repeated. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// The network: parties, their replicas, and the hub between them

class Net {
  parties: Party[] = [];
  private made = 0;
  constructor(
    readonly clock: VirtualClock,
    readonly crossMs: number,
    readonly saveMs: number,
    readonly rand: () => number,
  ) {}
  /** Origin to hub to each of `to`: two crossings. With no delay, at once. */
  relay(to: Party[], deliver: (party: Party) => void) {
    if (this.crossMs === 0) {
      to.forEach(deliver);
      return;
    }
    this.clock.setTimeout(() => {
      for (const party of to) {
        this.clock.setTimeout(() => deliver(party), this.crossMs);
      }
    }, this.crossMs);
  }
  /** A new actor id. Automerge puts the greater actor's of two concurrent appends first, so a fixed one per pool would always win or always lose. */
  actor() {
    let hex = '';
    for (let i = 0; i < 4; i++) {
      hex += Math.floor(this.rand() * 0x100000000).toString(16).padStart(8, '0');
    }
    return hex;
  }
  url() {
    return `automerge:sim${String(this.made++).padStart(5, '0')}` as AutomergeUrl;
  }
}

/** One party's copy of one document: the part of a DocHandle a pool uses. */
class Replica<T> implements Handle<T> {
  readonly documentId: DocumentId;
  private watchers = new Set<() => void>();
  constructor(
    private readonly party: Party,
    readonly url: AutomergeUrl,
    private am: A.Doc<T>,
  ) {
    this.documentId = url.slice('automerge:'.length) as DocumentId;
  }
  doc() {
    return this.am as T;
  }
  change(fn: (doc: T) => void) {
    const after = A.change(this.am, fn as A.ChangeFn<T>);
    if (after === this.am) {
      return; // nothing was written
    }
    this.am = after;
    const change = A.getLastLocalChange(after)!;
    const { url } = this;
    const { net } = this.party;
    if (net.crossMs === 0) {
      // One shared copy: every replica has the change before anyone is told
      // of it. (Telling each as it gets it would let one pool, answering
      // another's change, act before a third has the first.)
      const changed = this.party.others().map((party) => party.replica<T>(url)).filter((copy) => copy.take(change));
      this.tell();
      changed.forEach((copy) => copy.tell());
    } else {
      net.relay(this.party.others(), (party) => {
        const copy = party.replica<T>(url);
        if (copy.take(change)) {
          copy.tell();
        }
      });
      this.tell();
    }
  }
  /** Applies a change made elsewhere; true if this copy is different for it. */
  private take(change: A.Change) {
    const before = this.heads();
    [this.am] = A.applyChanges(this.am, [change]);
    return this.heads() !== before;
  }
  on(event: 'change' | 'delete', fn: () => void) {
    if (event === 'change') {
      this.watchers.add(fn);
    }
  }
  off(_event: 'change' | 'delete', fn: () => void) {
    this.watchers.delete(fn);
  }
  heads() {
    return A.getHeads(this.am).join();
  }
  private tell() {
    for (const fn of [...this.watchers]) {
      fn();
    }
  }
}

/** A pool's machine, or the asker's: its replicas, its Repo (`docs`) and its ears. */
class Party {
  private replicas = new Map<string, Replica<any>>();
  private finds = new Map<string, Promise<Replica<any>>>();
  private awaited = new Map<string, ((replica: Replica<any>) => void)[]>();
  private listeners = new Map<string, Set<(message: any) => void>>();
  constructor(readonly net: Net) {
    net.parties.push(this);
  }
  others() {
    return this.net.parties.filter((it) => it !== this);
  }
  replica<T>(url: string): Replica<T> {
    const it = this.replicas.get(url);
    if (!it) {
      throw new Error(`burst-sim: a change to ${url} arrived before the document`); // a fault of the model
    }
    return it;
  }
  /** Makes a document here; it reaches every other party two crossings later. */
  create<T>(initial: T): Replica<T> {
    const url = this.net.url();
    const doc = A.from(initial as Record<string, unknown>, { actor: this.net.actor() }) as A.Doc<T>;
    const bytes = A.save(doc);
    this.net.relay(this.others(), (party) => party.arrive(url, A.load<T>(bytes, { actor: this.net.actor() })));
    return this.arrive(url, doc);
  }
  private arrive<T>(url: AutomergeUrl, doc: A.Doc<T>) {
    const replica = new Replica<T>(this, url, doc);
    this.replicas.set(url, replica);
    for (const resolve of this.awaited.get(url) ?? []) {
      resolve(replica);
    }
    this.awaited.delete(url);
    return replica;
  }
  readonly docs: Docs = {
    // The first find is a round trip to the hub; one for a document not there yet waits for it.
    find: <T>(url: AutomergeUrl) => {
      if (!this.finds.has(url)) {
        this.finds.set(
          url,
          new Promise((resolve) => {
            const answer = () => {
              const here = this.replicas.get(url);
              if (here) {
                resolve(here);
              } else {
                this.awaited.set(url, [...(this.awaited.get(url) ?? []), resolve]);
              }
            };
            if (this.net.crossMs === 0) {
              answer();
            } else {
              this.net.clock.setTimeout(answer, 2 * this.net.crossMs);
            }
          }),
        );
      }
      return this.finds.get(url) as Promise<Handle<T>>;
    },
    flush: () =>
      this.net.saveMs === 0 ? Promise.resolve() : new Promise((resolve) => this.net.clock.setTimeout(resolve, this.net.saveMs)),
  };
  readonly ears: Ears = {
    send: (handle, message) =>
      this.net.relay(this.others(), (party) => {
        for (const listener of [...(party.listeners.get(handle.url) ?? [])]) {
          listener(structuredClone(message));
        }
      }),
    listen: (handle, onMessage) => {
      const all = this.listeners.get(handle.url) ?? new Set();
      this.listeners.set(handle.url, all.add(onMessage));
      return () => all.delete(onMessage);
    },
  };
}

// The code that runs: it returns after the task's `input.ms`

/** One call of a task's code: where, from when to when, and how it stopped. */
interface Call {
  task: string;
  pool: string;
  from: number;
  to?: number;
  how?: 'returned' | 'stopped' | 'killed';
}

function executor(clock: VirtualClock, calls: Call[], pool: string, cooperative: boolean): Executor {
  return {
    start(events) {
      let call: Call | null = null;
      let timer: unknown;
      const over = (how: Call['how']) => {
        clock.clearTimeout(timer);
        if (call) {
          call.to = clock.now();
          call.how = how;
          call = null;
        }
      };
      return {
        run(job: Job) {
          const mine = (call = { task: job.taskUrl, pool, from: clock.now() });
          calls.push(mine);
          timer = clock.setTimeout(() => {
            if (call === mine) {
              over('returned');
              events.done(null);
            }
          }, (job.input as { ms: number }).ms);
        },
        abort(reason) {
          if (cooperative && call) {
            over('stopped');
            events.threw(`stopped: ${reason}`);
          }
        },
        settle() {},
        terminate: () => over('killed'),
      };
    },
  };
}

// What the pool itself costs: every review pass is counted and timed

const cost = { reviews: 0, examined: 0, ms: 0, depth: 0 };
{
  // `reviewOnce` is private to the type checker only. Wrapped here, never edited.
  const proto = Pool.prototype as any;
  const reviewOnce = proto.reviewOnce;
  proto.reviewOnce = function (this: any) {
    cost.reviews++;
    for (const served of this.queues.values()) {
      // what this pass will walk: every entry in this pool's copy of the queue
      cost.examined += Object.keys(served.handle?.doc()?.jobs ?? {}).length;
    }
    const outermost = cost.depth++ === 0; // with no delay, one pool's pass runs inside another's
    const began = performance.now();
    try {
      return reviewOnce.call(this);
    } finally {
      cost.depth--;
      if (outermost) {
        cost.ms += performance.now() - began;
      }
    }
  };
}

// One burst

interface Config {
  n: number;
  pools: number;
  slots: number;
  /** How long each task's code takes, ms. */
  ms: number;
  /** One crossing (origin to hub, or hub to a party), ms. A change takes two. */
  crossMs: number;
  /** Each task's time is `ms` ± this fraction, drawn evenly: 0 makes every task take exactly `ms`, and pools free their slots in step. */
  jitter?: number;
  /** Pools start at the same moment as the burst, and so listen for LISTEN_MS first. */
  cold?: boolean;
  /** Stopped code ignores its signal: it runs on to its end, or to GRACE_MS. */
  deaf?: boolean;
  /** What a flush takes, ms. */
  saveMs?: number;
  seed?: number;
}

interface Result {
  config: Config;
  /** First listing to last task ended, virtual ms; NaN if a task never ended. */
  makespan: number;
  ideal: number;
  runs: number;
  yielded: number;
  /** Yielded runs taken before / after every ranked pool has had its turn (pools × HOLD_MS after the listing arrived). */
  yieldedEarly: number;
  yieldedLate: number;
  /** Runs taken in those two periods. */
  runsEarly: number;
  runsLate: number;
  /** Tasks whose code returned more than once. */
  ranTwice: number;
  /** Slot time of runs that did not end their task, over slot time of those that did. */
  waste: number;
  /** Listing to the first call of a task's code: the soonest task, the median, the last. */
  firstStart: number;
  medianStart: number;
  worstStart: number;
  /** Slot-seconds a slot was free while a task had no open run and no ending, between the listing and the last ending. */
  idle: number;
  /** Tasks ended by each pool. */
  share: number[];
  /** Runs taken, and those of them that yielded, in each HOLD_MS since the listing arrived (the last holds all later ones). */
  byTurn: { runs: number; yielded: number }[];
  /** How many tasks had 1, 2, 3… runs. */
  runsPerTask: number[];
  /** Slot time of a yielded run: the mean, ms. */
  yieldedMeanMs: number;
  /** What should never be: tasks failed or not ended, runs left open, entries left, replicas that differ. */
  wrong: string[];
  reviews: number;
  examined: number;
  reviewMs: number;
  wallMs: number;
  events: number;
}

async function burst(config: Config): Promise<Result> {
  const { n, pools, slots, ms, crossMs, jitter = 0.2, cold = false, deaf = false, saveMs = 0, seed = 1 } = config;
  const rand = seeded(seed);
  const clock = new VirtualClock();
  const net = new Net(clock, crossMs, saveMs, rand);
  const asker = new Party(net);
  const parties = Array.from({ length: pools }, () => new Party(net));
  const queue = asker.create<Queue>({ title: 'burst', jobs: {} });
  const calls: Call[] = [];
  const ids = parties.map((_, i) => `pool-${'abcdefgh'[i]}`);
  const start = (i: number) =>
    new Pool({
      repo: parties[i].docs,
      id: ids[i],
      name: ids[i],
      slots,
      has: ['sim'],
      executor: executor(clock, calls, ids[i], !deaf),
      queues: [queue.url],
      ears: parties[i].ears,
      clock,
    });
  Object.assign(cost, { reviews: 0, examined: 0, ms: 0, depth: 0 });
  const wallBegan = performance.now();

  if (!cold) {
    // Warm: the pools started at different moments within a beat, and each
    // has listened, said its slots, and heard every other say theirs.
    for (let i = 0; i < pools; i++) {
      start(i);
      await clock.run(clock.now() + Math.round(BEAT_MS / pools) + 37);
    }
    await clock.run(clock.now() + LISTEN_MS + 2 * BEAT_MS + 4 * crossMs + 123);
    Object.assign(cost, { reviews: 0, examined: 0, ms: 0 });
  }

  // The burst: n tasks made and listed at one moment, in one change to the queue.
  const t0 = clock.now();
  let ended = 0;
  const tasks = Array.from({ length: n }, (_, k) => {
    const took = Math.max(1, Math.round(ms * (1 + jitter * (2 * rand() - 1))));
    const key = `k${String(k).padStart(5, '0')}`;
    const task = asker.create<Task>({ importUrl: 'sim:sleep', input: { ms: took }, key, runs: [] });
    let counted = false;
    task.on('change', () => {
      if (!counted && endingRun(task.doc())) {
        counted = true;
        ended++;
      }
    });
    return { key, task, took };
  });
  queue.change((doc) => {
    for (const { key, task } of tasks) {
      listTask(doc, key, { taskUrl: task.url, askedAt: t0 });
    }
  });
  if (cold) {
    for (let i = 0; i < pools; i++) {
      start(i);
    }
  }

  const ideal = Math.ceil(n / (pools * slots)) * ms;
  await clock.run(t0 + 20 * ideal + 120_000, () => ended === n);
  // The runs that lost are recorded a little after the last ending, and every replica hears of it.
  await clock.run(clock.now() + GRACE_MS + 2 * BEAT_MS + 8 * crossMs + 4 * saveMs);
  const wallMs = performance.now() - wallBegan;

  // What happened, read from the asker's copies.
  const wrong: string[] = [];
  const horizon = clock.now();
  const everyTurnBy = t0 + 2 * crossMs + pools * HOLD_MS;
  const share = new Map(ids.map((id) => [id, 0]));
  const deltas: { at: number; busy: number; waiting: number }[] = [];
  const byTurn = Array.from({ length: 10 }, () => ({ runs: 0, yielded: 0 }));
  const runsPerTask: number[] = [];
  let runs = 0, yielded = 0, yieldedEarly = 0, yieldedMs = 0, runsEarly = 0, used = 0, wasted = 0, last = 0, failed = 0, unended = 0, open = 0;
  for (const { task } of tasks) {
    const doc = task.doc();
    const by = endingRun(doc);
    const endedAt = by?.end ?? Infinity;
    if (!by) unended++;
    else if (by.status !== 'succeeded') failed++;
    else share.set(by.pool!, share.get(by.pool!)! + 1);
    last = Math.max(last, endedAt);
    const edges: [number, number][] = [];
    const records = recordsOf(doc) as Run[];
    runsPerTask[records.length] = (runsPerTask[records.length] ?? 0) + 1;
    for (const run of records) {
      runs++;
      const early = run.start < everyTurnBy;
      const end = run.end ?? horizon;
      const turnOf = byTurn[Math.min(byTurn.length - 1, Math.max(0, Math.floor((run.start - t0 - 2 * crossMs) / HOLD_MS)))];
      turnOf.runs++;
      runsEarly += Number(early);
      if (run.status === 'yielded') {
        yielded++;
        yieldedEarly += Number(early);
        yieldedMs += end - run.start;
        turnOf.yielded++;
      }
      if (run.status === undefined || run.status === null) open++;
      if (run === by) used += end - run.start;
      else wasted += end - run.start;
      deltas.push({ at: run.start, busy: 1, waiting: 0 }, { at: end, busy: -1, waiting: 0 });
      edges.push([run.start, 1], [end, -1]);
    }
    // Waiting: listed, not ended, and no run of it open.
    let held = 0;
    let since: number | null = t0;
    for (const [at, d] of edges.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
      if (at >= endedAt) break;
      held += d;
      if (held > 0 && since !== null) {
        deltas.push({ at: since, busy: 0, waiting: 1 }, { at, busy: 0, waiting: -1 });
        since = null;
      } else if (held === 0 && since === null) {
        since = at;
      }
    }
    if (since !== null) {
      deltas.push({ at: since, busy: 0, waiting: 1 }, { at: Math.min(endedAt, horizon), busy: 0, waiting: -1 });
    }
    for (const party of parties) {
      if (party.replica(task.url).heads() !== task.heads()) {
        wrong.push(`a pool's copy of ${task.url} differs from the asker's`);
      }
    }
  }
  if (failed) wrong.push(`${failed} tasks failed`);
  if (unended) wrong.push(`${unended} tasks never ended`);
  if (open) wrong.push(`${open} runs left open`);
  const left = Object.keys(queue.doc().jobs).length;
  if (left) wrong.push(`${left} entries left in the queue`);

  let idle = 0, busy = 0, waiting = 0, at = t0;
  for (const delta of deltas.sort((a, b) => a.at - b.at)) {
    const upTo = Math.min(delta.at, last);
    if (upTo > at) {
      idle += Math.min(pools * slots - busy, waiting) * (upTo - at);
      at = upTo;
    }
    busy += delta.busy;
    waiting += delta.waiting;
  }

  // When each task's code was first called, and how often it returned.
  const firstCall = new Map<string, number>();
  const returned = new Map<string, number>();
  for (const call of calls) {
    firstCall.set(call.task, Math.min(firstCall.get(call.task) ?? Infinity, call.from));
    if (call.how === 'returned') {
      returned.set(call.task, (returned.get(call.task) ?? 0) + 1);
    }
  }
  const starts = tasks.map(({ task }) => (firstCall.get(task.url) ?? Infinity) - t0).sort((a, b) => a - b);

  return {
    config,
    makespan: unended ? NaN : last - t0,
    ideal,
    runs,
    yielded,
    yieldedEarly,
    yieldedLate: yielded - yieldedEarly,
    runsEarly,
    runsLate: runs - runsEarly,
    ranTwice: [...returned.values()].filter((times) => times > 1).length,
    waste: wasted / used,
    firstStart: starts[0],
    medianStart: starts[Math.floor(n / 2)],
    worstStart: starts[n - 1],
    idle: idle / 1000,
    share: [...share.values()],
    byTurn,
    runsPerTask: Array.from(runsPerTask, (count) => count ?? 0).slice(1),
    yieldedMeanMs: yielded ? yieldedMs / yielded : 0,
    wrong,
    reviews: cost.reviews,
    examined: cost.examined,
    reviewMs: cost.ms,
    wallMs,
    events: clock.events,
  };
}

// The tables

const s = (ms: number) => (Number.isFinite(ms) ? (ms / 1000).toFixed(ms < 10_000 ? 2 : 1) : '—');
const label = (c: Config) =>
  `${c.pools}×${c.slots} | ${c.ms} | ${c.crossMs}` +
  (c.cold ? ' cold' : '') + (c.deaf ? ' deaf' : '') + (c.saveMs ? ` save ${c.saveMs}` : '') + (c.jitter !== undefined ? ` ±${c.jitter * 100}%` : '') +
  (c.seed ? ` seed ${c.seed}` : '');

const columns: [string, (r: Result) => string | number][] = [
  ['n', (r) => r.config.n],
  ['pools×slots | task ms | cross ms', (r) => label(r.config)],
  ['makespan s', (r) => s(r.makespan)],
  ['ideal s', (r) => s(r.ideal)],
  ['×ideal', (r) => (r.makespan / r.ideal).toFixed(2)],
  ['runs', (r) => r.runs],
  ['yielded', (r) => r.yielded],
  ['yielded early/late', (r) => `${r.yieldedEarly}/${r.yieldedLate}`],
  ['runs early/late', (r) => `${r.runsEarly}/${r.runsLate}`],
  ['ran twice', (r) => r.ranTwice],
  ['waste %', (r) => (100 * r.waste).toFixed(1)],
  ['start first/median/worst s', (r) => `${s(r.firstStart)}/${s(r.medianStart)}/${s(r.worstStart)}`],
  ['idle slot·s', (r) => r.idle.toFixed(1)],
  ['ended by each pool', (r) => r.share.join(' ')],
  ['reviews', (r) => r.reviews],
  ['entries walked', (r) => r.examined],
  ['review CPU ms', (r) => r.reviewMs.toFixed(0)],
  ['wall s', (r) => (r.wallMs / 1000).toFixed(1)],
  ['wrong', (r) => r.wrong.join('; ') || '—'],
];

/** A table's first two lines. */
function head(names: string) {
  console.log(`| ${names} |\n|${names.split('|').map(() => '---').join('|')}|`);
}

async function table(title: string, configs: Config[]) {
  console.log(`\n### ${title}\n`);
  head(columns.map(([name]) => name).join(' | '));
  const results: Result[] = [];
  for (const config of configs) {
    const result = await burst(config);
    results.push(result);
    console.log(`| ${columns.map(([, cell]) => cell(result)).join(' | ')} |`);
  }
  return results;
}

const SHAPES: [number, number][] = [[1, 4], [2, 4], [5, 4], [5, 8]];
const TIMES = [20, 100, 1000, 5000];
const CROSSINGS = [0, 40, 100, 250];
const grid = (n: number, shapes = SHAPES, times = TIMES, crossings = CROSSINGS): Config[] =>
  shapes.flatMap(([pools, slots]) => times.flatMap((ms) => crossings.map((crossMs) => ({ n, pools, slots, ms, crossMs }))));

const sections: Record<string, () => Promise<void>> = {
  async sanity() {
    await table('Sanity: 20 tasks (virtual time)', grid(20, [[1, 4], [5, 4]], TIMES, [0, 100]));
    const one = { n: 100, pools: 5, slots: 4, ms: 1000, crossMs: 100 };
    const [a, b] = await table('The same burst twice: the figures must agree', [one, one]);
    const figures = ({ makespan, runs, yielded, ranTwice, idle, share }: Result) => JSON.stringify({ makespan, runs, yielded, ranTwice, idle, share });
    console.log(`\n${figures(a) === figures(b) ? 'They agree.' : `THEY DIFFER: ${figures(a)} / ${figures(b)}`}`);
  },
  async matrix() {
    await table('500 tasks, each ms ± 20% (virtual time; warm pools)', grid(500));
  },
  async cost() {
    // The pool's own work as the burst grows: reviews and entries walked are counts, CPU is real time.
    await table('The pool\'s own cost as n grows: 5×4, 100 ms tasks, 100 ms crossings', [50, 100, 200, 500, 1000].map((n) => ({ n, pools: 5, slots: 4, ms: 100, crossMs: 100 })));
    await table('The same on one pool with no delay: 1×4, 100 ms tasks', [50, 100, 200, 500, 1000].map((n) => ({ n, pools: 1, slots: 4, ms: 100, crossMs: 0 })));
  },
  async cold() {
    await table(
      'Cold: the pools start at the same moment as the burst (compare the matrix rows)',
      [0, 100].flatMap((crossMs) => [100, 1000].flatMap((ms) => [false, true].map((cold) => ({ n: 500, pools: 5, slots: 4, ms, crossMs, cold })))),
    );
  },
  async variants() {
    const base = { n: 500, pools: 5, slots: 4, crossMs: 100 };
    await table('Every task exactly as long as the next (±0%), against ±20% and ±50%', [100, 1000, 5000].flatMap((ms) => [0, 0.2, 0.5].map((jitter) => ({ ...base, ms, jitter }))));
    await table('Stopped code that ignores its signal (deaf), and a flush that takes 50 ms', [
      { ...base, ms: 1000 },
      { ...base, ms: 1000, deaf: true },
      { ...base, ms: 5000 },
      { ...base, ms: 5000, deaf: true },
      { ...base, ms: 1000, saveMs: 50 },
      { ...base, ms: 100, saveMs: 50 },
    ]);
    await table('Other seeds: 5×4, 1 s tasks, 100 ms crossings', [2, 3, 4].map((seed) => ({ ...base, ms: 1000, seed })));
  },
  async anatomy() {
    // Where in time the yielded runs are: each HOLD_MS since the listing arrived is one turn.
    const configs: Config[] = [
      { n: 500, pools: 5, slots: 4, ms: 1000, crossMs: 100 },
      { n: 500, pools: 5, slots: 4, ms: 5000, crossMs: 100 },
      { n: 500, pools: 2, slots: 4, ms: 1000, crossMs: 100 },
      { n: 1000, pools: 5, slots: 4, ms: 200, crossMs: 100 },
      { n: 500, pools: 5, slots: 4, ms: 1000, crossMs: 250 },
    ];
    const results = await table('Anatomy: where in time the runs are taken', configs);
    console.log('\nRuns taken (yielded) in each HOLD_MS since the listing arrived; the last column is everything later:\n');
    head(`n | pools×slots | task ms | cross ms | ${results[0].byTurn.map((_, i, all) => (i === all.length - 1 ? `${i}+` : i)).join(' | ')} | tasks with 1, 2, 3… runs | a yielded run held its slot, mean ms`);
    for (const r of results) {
      console.log(`| ${r.config.n} | ${label(r.config)} | ${r.byTurn.map((turn) => `${turn.runs} (${turn.yielded})`).join(' | ')} | ${r.runsPerTask.join(' ')} | ${r.yieldedMeanMs.toFixed(0)} |`);
    }
  },
};

const asked = process.argv.slice(2).filter((name) => name in sections);
console.log(`BEAT_MS ${BEAT_MS}, HOLD_MS ${HOLD_MS}, LISTEN_MS ${LISTEN_MS}, GRACE_MS ${GRACE_MS}. All times but "review CPU" and "wall" are simulated.`);
for (const name of asked.length ? asked : Object.keys(sections)) {
  await sections[name]();
}
process.exit(0); // the pools' beats would never end by themselves; they are virtual and hold nothing open
