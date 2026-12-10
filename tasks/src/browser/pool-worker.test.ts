// The pool's worker, with its parts stood in for: its Pool, Repo, executor
// and availability watch. What is checked is what it says to the page of its
// pool's status: when asked, and unasked, once, soon after the pool says
// something changed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PoolOptions } from '../pool';

const QUEUE = 'automerge:2XzPUSj52GAd1wnWv1vR5JXH94VZ';
const TASK = 'automerge:2bG3qvCN6Jc9NqHZ8bBYFMvbaUkk';

/** The Pool the worker makes: its options, and what its getters say, set by the test. */
const made: { options?: PoolOptions; pool?: any } = {};

vi.mock('../pool', () => ({
  Pool: class {
    busy = 0;
    outdated: string[] = [];
    running: unknown[] = [];
    finished: unknown[] = [];
    paused = false;
    constructor(options: PoolOptions) {
      made.options = options;
      made.pool = this;
    }
    serve() {}
    label() {}
    taking() {}
    async stop() {}
  },
}));
vi.mock('../webworker-lib', () => ({ getRepo: async () => ({ export: () => null }), setUpImportMap: async () => {} }));
vi.mock('./executor', () => ({ BrowserExecutor: class { plugins = { set() {} }; } }));
vi.mock('./availability-watch', () => ({ watchAvailability: () => () => {} }));

/** The worker's own scope: what it says to the page, and how the page speaks to it. */
let scope: { said: any[]; postMessage(message: unknown): void; onmessage: ((event: { data: unknown }) => void) | null; navigator: unknown };

const tell = (data: unknown) => scope.onmessage!({ data });
const statuses = () => scope.said.filter((message) => message.type === 'status');

beforeEach(async () => {
  made.options = undefined;
  made.pool = undefined;
  scope = {
    said: [],
    postMessage(message) {
      this.said.push(message);
    },
    onmessage: null,
    // its lock, given at once and held for good
    navigator: { locks: { request: (_name: string, _options: unknown, held: () => Promise<never>) => (held(), new Promise(() => {})) } },
  };
  vi.stubGlobal('self', scope);
  vi.resetModules();
  await import('./pool-worker');
  tell({ type: 'start', id: 'pool', name: 'a pool', slots: 2, queues: [QUEUE], has: [], contact: null, leftOnPurpose: false, importMap: {}, baseURI: 'https://site.example/', link: null });
  await vi.waitFor(() => expect(scope.said).toContainEqual({ type: 'ready' }));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the pool's worker, saying its status", () => {
  const RUN = { queue: QUEUE, task: TASK, run: 'run-1', key: 'k', since: 1000 };
  const DONE = { ...RUN, ended: 1500, status: 'succeeded' };

  it('when asked: what its pool is running, what last ended in it, whether it is paused, and on how many queues it is outdated', async () => {
    Object.assign(made.pool, { busy: 1, running: [RUN], finished: [DONE], paused: true, outdated: [QUEUE] });
    tell({ type: 'status' });
    await vi.waitFor(() => expect(statuses()).toHaveLength(1));
    expect(statuses()[0]).toEqual({ type: 'status', busy: 1, outdated: 1, runs: [RUN], done: [DONE], paused: true });
  });

  it('unasked, once, soon after its pool says something changed, however often it says so: so a run that begins and ends between two polls is still told', async () => {
    expect(typeof made.options!.onChange).toBe('function');
    // taken and begun ...
    Object.assign(made.pool, { busy: 1, running: [RUN] });
    made.options!.onChange!();
    made.options!.onChange!();
    // ... and ended, all before the status is said
    Object.assign(made.pool, { busy: 0, running: [], finished: [DONE] });
    made.options!.onChange!();
    expect(statuses()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(50);
    expect(statuses()).toEqual([{ type: 'status', busy: 0, outdated: 0, runs: [], done: [DONE], paused: false }]);
    // nothing more is said until something changes again
    await vi.advanceTimersByTimeAsync(1_000);
    expect(statuses()).toHaveLength(1);
    made.pool.paused = true;
    made.options!.onChange!();
    await vi.advanceTimersByTimeAsync(50);
    expect(statuses().at(-1)).toMatchObject({ paused: true });
    expect(statuses()).toHaveLength(2);
  });

  it('says nothing more once it has said it stopped', async () => {
    made.options!.onChange!();
    tell({ type: 'stop', drain: false });
    await vi.waitFor(() => expect(scope.said).toContainEqual({ type: 'stopped' }));
    made.options!.onChange!();
    tell({ type: 'status' });
    await vi.advanceTimersByTimeAsync(100);
    const stopped = scope.said.findIndex((message) => message.type === 'stopped');
    expect(scope.said.slice(stopped + 1)).toEqual([]);
  });
});
