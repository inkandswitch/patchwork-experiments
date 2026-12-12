// The page's pool host, with its parts stood in for: the Web Locks, the
// pool's worker, the build channel and the site's Repo. A host asks for the
// lock and starts a worker only while something holds it and the storage
// document lists a served queue; each case below is one way the list and the
// pool can meet.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PoolHostStatus } from './pool-host';

const ACCOUNT = 'automerge:tuasnaJMthhBUKLv9unCJSvTFrC';
const STORAGE = 'automerge:3WewSgnLmFK4FjUXUCzPa939hyNe';
const QUEUE = 'automerge:2XzPUSj52GAd1wnWv1vR5JXH94VZ';

/** The site's Repo: documents by url, each changed by `change`, which its handle's listeners hear; the network adapters added to it; its share settings. */
function standInRepo(docs: Record<string, unknown>) {
  const listeners = new Map<string, Set<() => void>>();
  const adapters = new Set<unknown>();
  const repo = {
    shareConfig: { announce: async () => true, access: async () => true },
    networkSubsystem: {
      addNetworkAdapter: (adapter: unknown) => void adapters.add(adapter),
      removeNetworkAdapter: (adapter: unknown) => void adapters.delete(adapter),
    },
    find: async (url: string) => {
      if (!(url in docs)) {
        throw new Error(`no ${url}`);
      }
      return {
        doc: () => docs[url],
        on: (_event: string, listener: () => void) => {
          if (!listeners.has(url)) listeners.set(url, new Set());
          listeners.get(url)!.add(listener);
        },
        off: (_event: string, listener: () => void) => listeners.get(url)?.delete(listener),
      };
    },
  };
  const change = (url: string, doc: unknown) => {
    docs[url] = doc;
    for (const listener of listeners.get(url) ?? []) listener();
  };
  return { repo: repo as any, change, adapters };
}

/** Web Locks, for one lock at a time, in the order asked; an asking aborted before it is given is dropped. */
function standInLocks() {
  type Asked = { grant: () => void; signal?: AbortSignal };
  const line: Asked[] = [];
  let holder: Asked | null = null;
  /** Shared locks held, by name: what hosts say they want (WANTS_LOCK), and what a test says for another tab. */
  const shared: string[] = [];
  const locks = {
    asked: 0,
    held: () => holder !== null,
    waiting: () => line.length,
    /** The shared locks held now. */
    shared: () => [...shared],
    /** Another tab's shared lock: taken until the function it returns is called. */
    other(name: string) {
      shared.push(name);
      return () => void shared.splice(shared.indexOf(name), 1);
    },
    query: async () => ({ held: shared.map((name) => ({ name })), pending: [] }),
    request(name: string, options: { signal?: AbortSignal; mode?: string }, callback: () => Promise<void>) {
      if (options.mode === 'shared') {
        shared.push(name);
        return Promise.resolve(callback()).finally(() => void shared.splice(shared.indexOf(name), 1));
      }
      locks.asked += 1;
      return new Promise<void>((resolve, reject) => {
        const asked: Asked = {
          signal: options.signal,
          grant: () => {
            holder = asked;
            Promise.resolve(callback()).then(
              () => {
                holder = null;
                resolve();
                next();
              },
              (error) => {
                holder = null;
                reject(error);
                next();
              },
            );
          },
        };
        options.signal?.addEventListener('abort', () => {
          const at = line.indexOf(asked);
          if (at >= 0) {
            line.splice(at, 1);
            reject(new DOMException('aborted', 'AbortError'));
          }
        });
        line.push(asked);
        next();
      });
    },
  };
  const next = () => {
    if (!holder && line.length) {
      line.shift()!.grant();
    }
  };
  return locks;
}

/** The pool's worker: what it was told, whether it was ended, and `say` for what it tells the page. */
class StandInWorker {
  static made: StandInWorker[] = [];
  told: any[] = [];
  ended = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor() {
    StandInWorker.made.push(this);
  }
  postMessage(message: any) {
    this.told.push(message);
  }
  terminate() {
    this.ended = true;
  }
  say(data: unknown) {
    this.onmessage?.({ data });
  }
  /** What it was told, status requests and the registry's snapshot left out. */
  orders() {
    return this.told.filter((message) => message.type !== 'status' && message.type !== 'plugins').map((message) => (message.type === 'start' ? { type: 'start', queues: message.queues } : message));
  }
}

class SilentChannel {
  onmessage: unknown = null;
  postMessage() {}
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let locks: ReturnType<typeof standInLocks>;

beforeEach(() => {
  StandInWorker.made = [];
  locks = standInLocks();
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
  vi.stubGlobal('Worker', StandInWorker);
  vi.stubGlobal('BroadcastChannel', SilentChannel);
  (globalThis as any).accountDocHandle = { url: ACCOUNT };
  // what a page hidden in an earlier test noted
  localStorage.removeItem('patchwork-tasks-pool-left');
});

afterEach(() => {
  delete (navigator as any).locks;
  vi.unstubAllGlobals();
  delete (globalThis as any).accountDocHandle;
  delete (window as any).patchworkTasks;
  vi.resetModules();
});

/** A page with the given storage list (null: the account names no storage), its host started and watched. */
async function page(served: Record<string, unknown> | null) {
  const { startPoolHost, watchPoolHost } = await import('./pool-host');
  const docs: Record<string, unknown> = {
    [ACCOUNT]: served ? { toolStorage: { 'tasks-next': STORAGE } } : {},
    ...(served ? { [STORAGE]: served } : {}),
  };
  const { repo, change } = standInRepo(docs);
  const seen: PoolHostStatus[] = [];
  const unwatch = watchPoolHost((status) => seen.push(status));
  const release = startPoolHost(repo);
  await settle();
  const states = () => seen.map((status) => status.state).filter((state, i, all) => state !== all[i - 1]);
  const serve = async (list: Record<string, unknown>) => {
    change(STORAGE, list);
    await settle();
  };
  return { seen, states, last: () => seen.at(-1)!, release, unwatch, serve, change };
}

describe("a page's pool host, by what the storage lists", () => {
  it('serving nothing at start: asks for no lock and starts no worker, and says it serves nothing', async () => {
    const p = await page({});
    expect(p.states()).toEqual(['not started', 'reading', 'serves nothing']);
    expect(locks.asked).toBe(0);
    expect(StandInWorker.made).toHaveLength(0);
    p.release();
    expect(p.last().state).toBe('not started');
    expect(locks.asked).toBe(0);
    p.unwatch();
  });

  it('with an account that names no storage: the same', async () => {
    const p = await page(null);
    expect(p.states()).toEqual(['not started', 'reading', 'serves nothing']);
    expect(locks.asked).toBe(0);
    expect(StandInWorker.made).toHaveLength(0);
    p.release();
    p.unwatch();
  });

  it('an account that names no storage, then names one that lists a queue (Make my queue): starts the pool for it', async () => {
    const p = await page(null);
    expect(p.last().state).toBe('serves nothing');
    p.change(STORAGE, { [QUEUE]: true });
    p.change(ACCOUNT, { toolStorage: { 'tasks-next': STORAGE } });
    await settle();
    expect(locks.asked).toBe(1);
    expect(StandInWorker.made).toHaveLength(1);
    expect(StandInWorker.made[0].orders()).toEqual([{ type: 'start', queues: [QUEUE] }]);
    p.release();
    p.unwatch();
  });

  it('a queue joined later: asks for the lock and starts the pool for that queue', async () => {
    const p = await page({});
    await p.serve({ [QUEUE]: true });
    expect(locks.asked).toBe(1);
    expect(StandInWorker.made).toHaveLength(1);
    const worker = StandInWorker.made[0];
    expect(worker.orders()).toEqual([{ type: 'start', queues: [QUEUE] }]);
    expect(p.last().state).toBe('starting');
    worker.say({ type: 'ready' });
    expect(p.last().state).toBe('running');
    expect(p.states()).toEqual(['not started', 'reading', 'serves nothing', 'starting', 'running']);
    p.release();
    p.unwatch();
  });

  it('the last queue left while a run is going: the pool drains, then is ended and lets the lock go', async () => {
    const p = await page({ [QUEUE]: true });
    const worker = StandInWorker.made[0];
    worker.say({ type: 'ready' });
    worker.say({ type: 'status', busy: 1 });
    expect(p.last()).toMatchObject({ state: 'running', busy: 1 });

    await p.serve({});
    expect(worker.orders()).toEqual([
      { type: 'start', queues: [QUEUE] },
      { type: 'serve', queues: [] },
      { type: 'stop', drain: true },
    ]);
    expect(p.last()).toMatchObject({ state: 'winding down', busy: 1 });
    expect(worker.ended).toBe(false);
    expect(locks.held()).toBe(true);

    worker.say({ type: 'status', busy: 0 });
    worker.say({ type: 'stopped' });
    await settle();
    expect(worker.ended).toBe(true);
    expect(locks.held()).toBe(false);
    expect(p.last()).toMatchObject({ state: 'serves nothing', busy: 0 });
    expect(locks.asked).toBe(1);
    expect(StandInWorker.made).toHaveLength(1);
    p.release();
    p.unwatch();
  });

  it('joined again during the drain: no second pool meanwhile, and the lock is asked for anew once the drain is done', async () => {
    const p = await page({ [QUEUE]: true });
    const first = StandInWorker.made[0];
    first.say({ type: 'ready' });
    first.say({ type: 'status', busy: 1 });
    await p.serve({});
    await p.serve({ [QUEUE]: true });
    // Told the list, which a draining pool's worker does not act on, and told to stop only once.
    expect(first.orders().filter((order) => order.type === 'stop')).toHaveLength(1);
    expect(p.last().state).toBe('winding down');
    expect(StandInWorker.made).toHaveLength(1);
    expect(locks.asked).toBe(1);

    first.say({ type: 'stopped' });
    await settle();
    expect(first.ended).toBe(true);
    expect(locks.asked).toBe(2);
    expect(StandInWorker.made).toHaveLength(2);
    const second = StandInWorker.made[1];
    expect(second.orders()).toEqual([{ type: 'start', queues: [QUEUE] }]);
    second.say({ type: 'ready' });
    // Between the drain's end and the lock given again, a moment of asking for it, as any tab might.
    expect(p.states().slice(-5)).toEqual(['running', 'winding down', 'waiting', 'starting', 'running']);
    p.release();
    p.unwatch();
  });

  it('let go while winding down: says it let go, the latest reason, until the drain ends', async () => {
    const p = await page({ [QUEUE]: true });
    const worker = StandInWorker.made[0];
    worker.say({ type: 'ready' });
    await p.serve({});
    expect(p.last().state).toBe('winding down');
    p.release();
    expect(p.last().state).toBe('letting go');
    expect(worker.orders().filter((order) => order.type === 'stop')).toHaveLength(1);
    worker.say({ type: 'stopped' });
    await settle();
    expect(p.last().state).toBe('not started');
    expect(locks.held()).toBe(false);
    p.unwatch();
  });

  it('waiting for the lock another tab holds, the last queue left: stops asking; joined again: asks again', async () => {
    let otherTabLetsGo = () => {};
    void locks.request('patchwork-tasks-pool', {}, () => new Promise<void>((resolve) => (otherTabLetsGo = resolve)));
    const p = await page({ [QUEUE]: true });
    expect(p.last().state).toBe('waiting');
    expect(locks.waiting()).toBe(1);

    await p.serve({});
    expect(locks.waiting()).toBe(0);
    expect(p.last().state).toBe('serves nothing');

    await p.serve({ [QUEUE]: true });
    expect(locks.waiting()).toBe(1);
    expect(p.last().state).toBe('waiting');
    otherTabLetsGo();
    await settle();
    expect(StandInWorker.made).toHaveLength(1);
    expect(p.last().state).toBe('starting');
    p.release();
    p.unwatch();
  });

  it('a pool that could not start, then nothing served: the retry is dropped; served again, it is tried at once', async () => {
    const p = await page({ [QUEUE]: true });
    StandInWorker.made[0].say({ type: 'failed', message: 'no room' });
    expect(p.last()).toMatchObject({ state: 'unavailable', problem: 'no room' });
    expect(p.last().retryAt).toBeGreaterThan(Date.now());

    await p.serve({});
    expect(p.last()).toEqual(expect.objectContaining({ state: 'serves nothing' }));
    expect(p.last().problem).toBeUndefined();
    expect(p.last().retryAt).toBeUndefined();

    await p.serve({ [QUEUE]: true });
    expect(StandInWorker.made).toHaveLength(2);
    expect(p.last().state).toBe('starting');
    p.release();
    p.unwatch();
  });

  it('before the list is read, and with no Repo to read it from: asks for nothing, and says it has not read it', async () => {
    const { startPoolHost, watchPoolHost } = await import('./pool-host');
    const seen: string[] = [];
    const unwatch = watchPoolHost((status) => seen.push(status.state));
    const release = startPoolHost(undefined);
    await settle();
    expect(seen.filter((state, i) => state !== seen[i - 1])).toEqual(['not started', 'reading']);
    expect(locks.asked).toBe(0);
    expect(StandInWorker.made).toHaveLength(0);
    release();
    expect(seen.at(-1)).toBe('not started');
    unwatch();
  });

  it('with no Web Locks and a queue served: unavailable, and never tried again', async () => {
    delete (navigator as any).locks;
    const p = await page({ [QUEUE]: true });
    expect(p.last()).toMatchObject({ state: 'unavailable', problem: expect.stringMatching(/Web Locks/) });
    expect(p.last().retryAt).toBeUndefined();
    expect(StandInWorker.made).toHaveLength(0);
    await p.serve({});
    expect(p.last().state).toBe('serves nothing');
    p.release();
    p.unwatch();
  });
});

describe('a storage document of the older shape', () => {
  const SPARE = 'automerge:3x7cLUJEpjP2EvgFz948PS6YhfhK';

  it('serves own and the spare by their url keys; `own` and the `own:<url>` marks are no queues', async () => {
    const p = await page({ own: QUEUE, [`own:${QUEUE}`]: true, [`own:${SPARE}`]: true, [QUEUE]: true, [SPARE]: true });
    expect(StandInWorker.made[0].orders()).toEqual([{ type: 'start', queues: [QUEUE, SPARE].sort() }]);
    p.release();
    p.unwatch();
  });
});

describe('where a view can see the pool from', () => {
  /** A window whose parent is `parent`, or the top when there is none. */
  const frame = (parent?: any): any => {
    const view: any = { document: {} };
    view.parent = parent ?? view;
    return view;
  };
  /** A window of another origin: its document cannot be read. */
  const foreign = (parent?: any): any => {
    const view: any = {};
    Object.defineProperty(view, 'document', {
      get() {
        throw new DOMException('Blocked a frame from accessing a cross-origin frame.', 'SecurityError');
      },
    });
    view.parent = parent ?? view;
    return view;
  };

  it('a top-level page, and a frame of the same origin all the way up, can see; a frame in a page it cannot read cannot', async () => {
    const { poolOutOfSight } = await import('./pool-host');
    const top = frame();
    expect(poolOutOfSight(top)).toBe(false);
    expect(poolOutOfSight(frame(frame(top)))).toBe(false);
    // a sandboxed (opaque origin) or cross-origin frame in its page
    expect(poolOutOfSight(frame(foreign()))).toBe(true);
    // a frame of the same origin as the sandboxed frame it is in, which is itself in the page
    expect(poolOutOfSight(frame(frame(foreign())))).toBe(true);
    // a frame of the same origin as the top, inside a frame of another origin
    expect(poolOutOfSight(frame(foreign(frame())))).toBe(true);
  });

  it('a view in a frame out of sight of its page says so while nothing here has started a pool host, and follows one started here', async () => {
    const { startPoolHost, watchPoolHost } = await import('./pool-host');
    const realParent = Object.getOwnPropertyDescriptor(window, 'parent');
    Object.defineProperty(window, 'parent', { value: foreign(), configurable: true });
    try {
      const seen: string[] = [];
      const unwatch = watchPoolHost((status) => seen.push(status.state));
      expect(seen).toEqual(['out of sight']);
      const release = startPoolHost(undefined);
      expect(seen.at(-1)).toBe('reading');
      release();
      unwatch();
    } finally {
      if (realParent) {
        Object.defineProperty(window, 'parent', realParent);
      } else {
        delete (window as any).parent;
      }
    }
  });
});

describe('a hidden page, and a newer build heard', () => {
  /** The build channel, with `hear` for a message from another tab. */
  class HearingChannel {
    static made: HearingChannel[] = [];
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor() {
      HearingChannel.made.push(this);
    }
    postMessage() {}
    static hear(data: unknown) {
      for (const channel of HearingChannel.made) channel.onmessage?.({ data });
    }
  }
  const NEWER = { build: Number.MAX_SAFE_INTEGER };
  /** A tab of a newer build that wants the pool: its lock, and its word that the others should look. Returns how it goes. */
  const newerWants = () => {
    const gone = locks.other(`patchwork-tasks-wants-${NEWER.build}`);
    HearingChannel.hear(NEWER);
    return gone;
  };

  beforeEach(() => {
    HearingChannel.made = [];
    vi.stubGlobal('BroadcastChannel', HearingChannel);
  });

  const hide = () => window.dispatchEvent(new Event('pagehide'));
  const show = () => window.dispatchEvent(new Event('pageshow'));

  it('hidden while running: the pool is ended at once and the lock let go; shown again, it asks anew', async () => {
    const p = await page({ [QUEUE]: true });
    const worker = StandInWorker.made[0];
    worker.say({ type: 'ready' });
    hide();
    await settle();
    expect(worker.ended).toBe(true);
    expect(locks.held()).toBe(false);
    show();
    await settle();
    expect(StandInWorker.made).toHaveLength(2);
    expect(p.last().state).toBe('starting');
    p.release();
    hide();
    p.unwatch();
  });

  it('hidden while running: notes that the pool was left on purpose; the next pool is told so, and the note is forgotten once that pool is ready', async () => {
    const p = await page({ [QUEUE]: true });
    const first = StandInWorker.made[0];
    expect(first.told.find((message) => message.type === 'start').leftOnPurpose).toBe(false);
    first.say({ type: 'ready' });
    hide();
    await settle();
    expect(localStorage.getItem('patchwork-tasks-pool-left')).not.toBeNull();
    show();
    await settle();
    const second = StandInWorker.made[1];
    expect(second.told.find((message) => message.type === 'start').leftOnPurpose).toBe(true);
    // still noted until this pool is up: if it never is, the pool after it is told too
    expect(localStorage.getItem('patchwork-tasks-pool-left')).not.toBeNull();
    second.say({ type: 'ready' });
    expect(localStorage.getItem('patchwork-tasks-pool-left')).toBeNull();
    p.release();
    hide();
    p.unwatch();
  });

  it('a pool that stops answering is ended without that note: the runs it had read as lost', async () => {
    const p = await page({ [QUEUE]: true });
    StandInWorker.made[0].say({ type: 'ready' });
    StandInWorker.made[0].say({ type: 'failed', message: 'it broke' });
    expect(localStorage.getItem('patchwork-tasks-pool-left')).toBeNull();
    p.release();
    p.unwatch();
  });

  it('a pool whose worker never says it is ready is ended after a while, the lock let go, and tried again later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    try {
      const { startPoolHost, watchPoolHost } = await import('./pool-host');
      const { repo } = standInRepo({ [ACCOUNT]: { toolStorage: { 'tasks-next': STORAGE } }, [STORAGE]: { [QUEUE]: true } });
      const seen: PoolHostStatus[] = [];
      const unwatch = watchPoolHost((status) => seen.push(status));
      const release = startPoolHost(repo);
      await vi.advanceTimersByTimeAsync(0);
      const worker = StandInWorker.made[0];
      expect(seen.at(-1)!.state).toBe('starting');
      await vi.advanceTimersByTimeAsync(29_000);
      expect(worker.ended).toBe(false);
      expect(locks.held()).toBe(true);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(worker.ended).toBe(true);
      expect(locks.held()).toBe(false);
      expect(seen.at(-1)).toMatchObject({ state: 'unavailable', problem: 'its worker did not start within 30 s' });
      // and it is tried again
      await vi.advanceTimersByTimeAsync(61_000);
      expect(StandInWorker.made).toHaveLength(2);
      // one that does say it is ready in time is left alone
      StandInWorker.made[1].say({ type: 'ready' });
      await vi.advanceTimersByTimeAsync(31_000);
      expect(StandInWorker.made[1].ended).toBe(false);
      release();
      unwatch();
    } finally {
      vi.useRealTimers();
    }
  });

  // A frozen page keeps its lock, so a drain in one must end at once whatever
  // it drains for: otherwise no other tab runs the pool until the page wakes.
  for (const [why, cause] of [
    ['let go', (p: Awaited<ReturnType<typeof page>>) => p.release()],
    ['its last queue left', (p: Awaited<ReturnType<typeof page>>) => p.serve({})],
    ['a newer build wants the pool', () => void newerWants()],
  ] as const) {
    it(`hidden while draining (${why}), a run still going: the pool is ended at once and the lock let go`, async () => {
      const p = await page({ [QUEUE]: true });
      const worker = StandInWorker.made[0];
      worker.say({ type: 'ready' });
      worker.say({ type: 'status', busy: 1 });
      await cause(p);
      await settle();
      expect(worker.orders().filter((order) => order.type === 'stop')).toEqual([{ type: 'stop', drain: true }]);
      expect(worker.ended).toBe(false);
      hide();
      await settle();
      expect(worker.ended).toBe(true);
      expect(locks.held()).toBe(false);
      expect(p.last().busy).toBe(0);
      p.release();
      p.unwatch();
    });
  }

  it("a queue a page lends this browser to is served beside the account's, for as long as it is lent, and the status says so", async () => {
    const LENT = 'automerge:4QvJwDgN9Wfnp9Eb1oNmhS8oWfRc';
    const p = await page({ [QUEUE]: true });
    const worker = StandInWorker.made[0];
    worker.say({ type: 'ready' });
    const stopLending = locks.other(`patchwork-tasks-lend:${LENT}`);
    HearingChannel.hear({ queue: LENT });
    await settle();
    expect(worker.orders().at(-1)).toEqual({ type: 'serve', queues: [QUEUE, LENT] });
    worker.say({ type: 'status', busy: 0, outdated: 0 });
    expect(p.last().lent).toBe(1);
    stopLending();
    HearingChannel.hear({ queue: LENT });
    await settle();
    expect(worker.orders().at(-1)).toEqual({ type: 'serve', queues: [QUEUE] });
    worker.say({ type: 'status', busy: 0, outdated: 0 });
    expect(p.last().lent).toBeUndefined();
    p.release();
    p.unwatch();
  });

  it('a queue lent while the account lists none: the pool starts for it alone, and stops being wanted when the lending ends', async () => {
    const LENT = 'automerge:4QvJwDgN9Wfnp9Eb1oNmhS8oWfRc';
    const p = await page({});
    expect(p.last().state).toBe('serves nothing');
    const stopLending = locks.other(`patchwork-tasks-lend:${LENT}`);
    HearingChannel.hear({ queue: LENT });
    await settle();
    expect(StandInWorker.made).toHaveLength(1);
    expect(StandInWorker.made[0].orders()).toEqual([{ type: 'start', queues: [LENT] }]);
    StandInWorker.made[0].say({ type: 'ready' });
    stopLending();
    HearingChannel.hear({ queue: LENT });
    await settle();
    expect(p.last().state).toBe('winding down');
    p.release();
    p.unwatch();
  });

  it('a host that wants the pool says so with a lock named for its build, for as long as it does', async () => {
    const p = await page({});
    expect(locks.shared()).toEqual([]);
    await p.serve({ [QUEUE]: true });
    expect(locks.shared()).toEqual(['patchwork-tasks-wants-0']);
    await p.serve({});
    await settle();
    expect(locks.shared()).toEqual([]);
    await p.serve({ [QUEUE]: true });
    expect(locks.shared()).toEqual(['patchwork-tasks-wants-0']);
    p.release();
    await settle();
    expect(locks.shared()).toEqual([]);
    p.unwatch();
  });

  it('a newer build only heard of, wanting nothing: nothing changes', async () => {
    const p = await page({ [QUEUE]: true });
    StandInWorker.made[0].say({ type: 'ready' });
    HearingChannel.hear(NEWER);
    await settle();
    expect(p.last().state).toBe('running');
    p.release();
    p.unwatch();
  });

  it('a newer build that wants the pool, while running: hands over, then stands aside, served or not, for as long as that one wants it', async () => {
    const p = await page({ [QUEUE]: true });
    const worker = StandInWorker.made[0];
    worker.say({ type: 'ready' });
    const gone = newerWants();
    await settle();
    expect(p.last().state).toBe('handing over');
    worker.say({ type: 'stopped' });
    await settle();
    expect(p.last().state).toBe('stood down');
    expect(locks.held()).toBe(false);
    // it no longer says it wants the pool itself
    expect(locks.shared()).toEqual([`patchwork-tasks-wants-${NEWER.build}`]);
    await p.serve({});
    await p.serve({ [QUEUE]: true });
    hide();
    show();
    await settle();
    expect(p.last().state).toBe('stood down');
    expect(locks.asked).toBe(1);
    expect(StandInWorker.made).toHaveLength(1);

    // the newer tab goes (closed, or it serves nothing now): this one takes the pool again, with nothing reloaded
    gone();
    HearingChannel.hear(NEWER);
    await settle();
    expect(locks.asked).toBe(2);
    expect(StandInWorker.made).toHaveLength(2);
    expect(p.last().state).toBe('starting');
    p.release();
    p.unwatch();
  });

  it('a newer tab that goes without a word (closed): the one standing aside looks again within a lapse, and takes the pool', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    try {
      const gone = locks.other(`patchwork-tasks-wants-${NEWER.build}`);
      const { startPoolHost, watchPoolHost } = await import('./pool-host');
      const { repo } = standInRepo({ [ACCOUNT]: { toolStorage: { 'tasks-next': STORAGE } }, [STORAGE]: { [QUEUE]: true } });
      const seen: PoolHostStatus[] = [];
      const unwatch = watchPoolHost((status) => seen.push(status));
      const release = startPoolHost(repo);
      await vi.advanceTimersByTimeAsync(0);
      expect(seen.at(-1)!.state).toBe('stood down');
      expect(StandInWorker.made).toHaveLength(0);
      gone();
      await vi.advanceTimersByTimeAsync(11_000);
      expect(StandInWorker.made).toHaveLength(1);
      expect(seen.at(-1)!.state).toBe('starting');
      release();
      unwatch();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a newer build that wants the pool, while waiting for another tab: stops asking, and says it stands aside', async () => {
    void locks.request('patchwork-tasks-pool', {}, () => new Promise<void>(() => {}));
    const p = await page({ [QUEUE]: true });
    expect(p.last().state).toBe('waiting');
    newerWants();
    await settle();
    expect(locks.waiting()).toBe(0);
    expect(p.last().state).toBe('stood down');
    p.release();
    p.unwatch();
  });

  it('a pool that could not start does not say it wants the pool while it waits to try again, so an older build is not held back', async () => {
    const p = await page({ [QUEUE]: true });
    expect(locks.shared()).toEqual(['patchwork-tasks-wants-0']);
    StandInWorker.made[0].say({ type: 'failed', message: 'no room' });
    await settle();
    expect(p.last().state).toBe('unavailable');
    expect(locks.shared()).toEqual([]);
    p.release();
    p.unwatch();
  });

  it('the last queue left before the pool said it was ready: told to drain once, and asks anew only after it stopped', async () => {
    const p = await page({ [QUEUE]: true });
    const worker = StandInWorker.made[0];
    expect(p.last().state).toBe('starting');
    await p.serve({});
    expect(p.last().state).toBe('winding down');
    worker.say({ type: 'ready' });
    expect(p.last().state).toBe('winding down');
    await p.serve({ [QUEUE]: true });
    worker.say({ type: 'stopped' });
    await settle();
    expect(worker.ended).toBe(true);
    expect(StandInWorker.made).toHaveLength(2);
    p.release();
    hide();
    p.unwatch();
  });
});

describe('the pipe', () => {
  const SERVED = { [ACCOUNT]: { toolStorage: { 'tasks-next': STORAGE } }, [STORAGE]: { [QUEUE]: true } };

  it("joins the site's Repo to the pool's worker as it starts, and to each run worker it says, until that one ends or the pool does", async () => {
    const { startPoolHost } = await import('./pool-host');
    const { repo, adapters } = standInRepo(SERVED);
    const release = startPoolHost(repo);
    await settle();
    const worker = StandInWorker.made[0];
    // (a port is compared by identity: printing one overflows the stack)
    expect(typeof worker.told.find((message) => message.type === 'start').link?.postMessage).toBe('function');
    expect(adapters.size).toBe(1);
    worker.say({ type: 'ready' });
    const one = new MessageChannel();
    const two = new MessageChannel();
    worker.say({ type: 'link', id: 1, port: one.port1 });
    worker.say({ type: 'link', id: 2, port: two.port1 });
    expect(adapters.size).toBe(3);
    worker.say({ type: 'unlink', id: 1 });
    expect(adapters.size).toBe(2);
    worker.say({ type: 'failed', message: 'on purpose' });
    expect(adapters.size).toBe(0);
    release();
    for (const port of [one.port2, two.port2]) port.close();
  });

  it("the site's Repo offers a worker's Repo nothing, and every other peer what it offered before", async () => {
    const { startPoolHost } = await import('./pool-host');
    const { WORKER_PEER } = await import('../ids');
    const { repo } = standInRepo(SERVED);
    const release = startPoolHost(repo);
    await settle();
    expect(await repo.shareConfig.announce(`${WORKER_PEER}run-1`, 'doc')).toBe(false);
    expect(await repo.shareConfig.announce('someone-else', 'doc')).toBe(true);
    expect(await repo.shareConfig.access(`${WORKER_PEER}run-1`, 'doc')).toBe(true);
    release();
  });

  it('a pipe said after the pool was ended is closed, not added', async () => {
    const { startPoolHost } = await import('./pool-host');
    const { repo, adapters } = standInRepo(SERVED);
    const release = startPoolHost(repo);
    await settle();
    const worker = StandInWorker.made[0];
    worker.say({ type: 'ready' });
    worker.say({ type: 'stopped' });
    expect(adapters.size).toBe(0);
    const { port1, port2 } = new MessageChannel();
    worker.say({ type: 'link', id: 3, port: port1 });
    expect(adapters.size).toBe(0);
    release();
    port2.close();
  });
});

describe("what this browser's pool is doing, said between its tabs", () => {
  /** Every channel made, by name, with what was posted on it and `hear` for a message from another tab. */
  class SayingChannel {
    static made: SayingChannel[] = [];
    posted: any[] = [];
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor(readonly name: string) {
      SayingChannel.made.push(this);
    }
    postMessage(data: unknown) {
      this.posted.push(data);
    }
    static on(name: string) {
      return SayingChannel.made.filter((channel) => channel.name === name);
    }
    static said(name: string) {
      return SayingChannel.on(name).flatMap((channel) => channel.posted);
    }
    static hear(name: string, data: unknown) {
      for (const channel of SayingChannel.on(name)) channel.onmessage?.({ data });
    }
  }
  const WORK = 'patchwork-tasks-work';
  const RUN = { queue: QUEUE, task: 'automerge:2bG3qvCN6Jc9NqHZ8bBYFMvbaUkk', run: 'run-1', key: 'k', since: 1000 };
  const DONE = { ...RUN, run: 'run-0', ended: 900, status: 'succeeded' };

  beforeEach(() => {
    SayingChannel.made = [];
    vi.stubGlobal('BroadcastChannel', SayingChannel);
  });

  it('a tab that has just opened asks the tab running the pool what it is doing', async () => {
    const p = await page({});
    expect(SayingChannel.said(WORK)).toContainEqual({ type: 'ask' });
    p.release();
    p.unwatch();
  });

  it('running the pool, a tab shows and says what it runs and serves, each time its worker answers, and says when it stops', async () => {
    const p = await page({ [QUEUE]: true });
    const worker = StandInWorker.made[0];
    worker.say({ type: 'ready' });
    worker.say({ type: 'status', busy: 1, outdated: 0, runs: [RUN], done: [DONE], paused: false });
    const work = { name: p.last().name, slots: p.last().slots, runs: [RUN], done: [DONE], paused: false, serving: [QUEUE] };
    expect(p.last().work).toEqual(work);
    expect(SayingChannel.said(WORK).at(-1)).toEqual({ type: 'work', work });
    const before = SayingChannel.said(WORK).length;
    worker.say({ type: 'status', busy: 1, outdated: 0, runs: [RUN], done: [DONE], paused: false });
    expect(SayingChannel.said(WORK).length).toBe(before + 1); // said again: the beat others go by

    worker.say({ type: 'status', busy: 0, outdated: 0, runs: [], done: [DONE], paused: false });
    p.release();
    await settle();
    // letting go, it still runs the pool until its worker has stopped
    worker.say({ type: 'stopped' });
    await settle();
    expect(p.last().work).toBeUndefined();
    expect(SayingChannel.said(WORK).at(-1)).toEqual({ type: 'work', work: null });
    p.unwatch();
  });

  it('asked by a tab that has just opened, the tab running the pool says at once', async () => {
    const p = await page({ [QUEUE]: true });
    StandInWorker.made[0].say({ type: 'ready' });
    const before = SayingChannel.said(WORK).length;
    SayingChannel.hear(WORK, { type: 'ask' });
    expect(SayingChannel.said(WORK).length).toBe(before + 1);
    p.release();
    p.unwatch();
  });

  it('asked by a tab that has just opened, a tab that does not run the pool says nothing, so what the others heard stands', async () => {
    const p = await page({});
    const before = SayingChannel.said(WORK).length;
    SayingChannel.hear(WORK, { type: 'ask' });
    expect(SayingChannel.said(WORK).length).toBe(before);
    p.release();
    p.unwatch();
  });

  it('not running the pool, a tab shows what the tab that runs it says, until that tab says it stopped', async () => {
    const p = await page({});
    const work = { name: 'Chrome on this Mac', slots: 4, runs: [RUN], done: [DONE], paused: false, serving: [QUEUE] };
    SayingChannel.hear(WORK, { type: 'work', work });
    expect(p.last().work).toEqual(work);
    SayingChannel.hear(WORK, { type: 'work', work: null });
    expect(p.last().work).toBeUndefined();
    p.release();
    p.unwatch();
  });

  it('the tab that runs the pool gone quiet (hidden, its timers slowed to one a minute) but still holding the lock: what it said stands, and it is asked again each lapse', async () => {
    const p = await page({});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const running = locks.other('patchwork-tasks-pool'); // another tab runs the pool
    try {
      const work = { name: 'Chrome on this Mac', slots: 4, runs: [RUN], done: [DONE], paused: false, serving: [QUEUE] };
      SayingChannel.hear(WORK, { type: 'work', work });
      const asks = () => SayingChannel.said(WORK).filter((said) => said?.type === 'ask').length;
      const before = asks();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(p.last().work).toEqual(work);
      expect(asks()).toBe(before + 1);
      await vi.advanceTimersByTimeAsync(50_000);
      expect(p.last().work).toEqual(work);
      expect(asks()).toBe(before + 6);
      // and what it says when asked is shown
      const later = { ...work, runs: [], done: [DONE, DONE] };
      SayingChannel.hear(WORK, { type: 'work', work: later });
      expect(p.last().work).toEqual(later);
      p.release();
      p.unwatch();
    } finally {
      running();
      vi.useRealTimers();
    }
  });

  it('the tab that ran the pool gone without a word (closed, crashed): once no tab holds the lock, what it said is forgotten within a lapse', async () => {
    const p = await page({});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const running = locks.other('patchwork-tasks-pool');
    try {
      const work = { name: 'Chrome on this Mac', slots: 4, runs: [RUN], done: [DONE], paused: false, serving: [QUEUE] };
      SayingChannel.hear(WORK, { type: 'work', work });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(p.last().work).toEqual(work);
      running(); // its tab closed: the browser lets its lock go
      await vi.advanceTimersByTimeAsync(10_000);
      expect(p.last().work).toBeUndefined();
      p.release();
      p.unwatch();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a tab that takes the pool forgets what it heard of another, and tells the others at once that it has nothing yet (a tab that crashed said nothing as it went)', async () => {
    const p = await page({});
    const work = { name: 'Chrome on this Mac', slots: 4, runs: [RUN], done: [DONE], paused: false, serving: [QUEUE] };
    SayingChannel.hear(WORK, { type: 'work', work });
    expect(p.last().work).toEqual(work);
    const before = SayingChannel.said(WORK).length;
    // the account comes to list a queue: this tab asks for the lock, which is free, and runs the pool
    await p.serve({ [QUEUE]: true });
    expect(StandInWorker.made).toHaveLength(1);
    expect(p.last().work).toBeUndefined(); // not ready yet: nothing to show, and nothing of the other tab
    expect(SayingChannel.said(WORK).slice(before)).toContainEqual({ type: 'work', work: null });
    // let go before its worker said it was ready: what it heard does not come back
    p.release();
    await settle();
    StandInWorker.made[0].say({ type: 'stopped' });
    await settle();
    expect(p.last().work).toBeUndefined();
    p.unwatch();
  });

  it('where there are no Web Locks to ask, what was heard is forgotten after a lapse of quiet, as before', async () => {
    const p = await page({});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const query = locks.query;
    locks.query = async () => {
      throw new Error('no Web Locks');
    };
    try {
      const work = { name: 'Chrome on this Mac', slots: 4, runs: [RUN], done: [DONE], paused: false, serving: [QUEUE] };
      SayingChannel.hear(WORK, { type: 'work', work });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(p.last().work).toBeUndefined();
      p.release();
      p.unwatch();
    } finally {
      locks.query = query;
      vi.useRealTimers();
    }
  });
  it('a run that begins and ends between two polls is shown, and said to the other tabs, the moment the worker says so unasked', async () => {
    const p = await page({ [QUEUE]: true });
    const worker = StandInWorker.made[0];
    worker.say({ type: 'ready' });
    const asked = worker.told.filter((message) => message.type === 'status').length;
    const before = SayingChannel.said(WORK).length;
    // the worker's status, said unasked as the run ended (pool-worker.ts): nothing running, one run done
    worker.say({ type: 'status', busy: 0, outdated: 0, runs: [], done: [DONE], paused: false });
    expect(worker.told.filter((message) => message.type === 'status')).toHaveLength(asked); // no poll came between
    expect(p.last().work).toMatchObject({ runs: [], done: [DONE] });
    expect(SayingChannel.said(WORK)).toHaveLength(before + 1);
    expect(SayingChannel.said(WORK).at(-1)).toMatchObject({ type: 'work', work: { runs: [], done: [DONE] } });
    p.release();
    p.unwatch();
  });

  it('shows the pool paused while its worker says so, and says so to the other tabs', async () => {
    const p = await page({ [QUEUE]: true });
    const worker = StandInWorker.made[0];
    worker.say({ type: 'ready' });
    worker.say({ type: 'status', busy: 0, outdated: 0, runs: [], done: [], paused: true });
    expect(p.last()).toMatchObject({ paused: true, work: { paused: true } });
    expect(SayingChannel.said(WORK).at(-1)).toMatchObject({ work: { paused: true } });
    worker.say({ type: 'status', busy: 0, outdated: 0, runs: [], done: [], paused: false });
    expect(p.last().paused).toBeUndefined();
    expect(p.last().work?.paused).toBe(false);
    p.release();
    p.unwatch();
  });

  it('a tab of an older build, which says nothing of the runs done or of being paused, is heard as having none and not paused', async () => {
    const p = await page({});
    const old = { name: 'Chrome on this Mac', slots: 4, runs: [RUN], serving: [QUEUE] };
    SayingChannel.hear(WORK, { type: 'work', work: old });
    expect(p.last().work).toEqual({ ...old, done: [], paused: false });
    expect(p.last().paused).toBeUndefined();
    // and one that says it is paused is shown so
    SayingChannel.hear(WORK, { type: 'work', work: { ...old, done: [DONE], paused: true } });
    expect(p.last()).toMatchObject({ paused: true, work: { done: [DONE], paused: true } });
    p.release();
    p.unwatch();
  });
});
