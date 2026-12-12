// @vitest-environment node
//
// The asker's side, task-client.js, on real automerge-repo documents. Where
// two askers or an asker and a pool act at once, each has a Repo of its own
// and the documents are merged by hand, in the order a test names. Time is
// vitest's fake clock, so a lapse passes when a test says. A pool's word on a
// task's or a queue's channel is delivered as the sync server would deliver
// it, as an `ephemeral-message` on the handle.

import * as A from '@automerge/automerge';
import { generateAutomergeUrl, initSubduction, Repo, type AutomergeUrl, type DocHandle } from '@automerge/automerge-repo';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  HERE_MS,
  OWN_QUEUE_TITLE,
  POOL_ID_KEY,
  PROVIDER_WAIT_MS,
  QUEUE_DATATYPE_ID,
  TASK_DATATYPE_ID,
  TASKS_STORAGE_ID,
  ask,
  cancel,
  doWork,
  joinQueue,
  leaveQueue,
  lend,
  makeQueue,
  makeQueueFor,
  markQueueFor,
  queueFor,
  LEND_LOCK,
  NOT_WAITED_FOR,
  findWhenThere,
  inSamePackage,
  joinPool,
  isNotDraftContent,
  ownQueue,
  ownQueueOf,
  parseAutomergeImport,
  run,
  served,
  servedOf,
  setServed,
  stopWork,
  storageUrlOf,
  tasksStorage,
  watch,
  watchWork,
  type Serving,
  type TaskView,
} from './task-client.js';
import { LOCAL_MESSAGES_CHANNEL, listen, send, stamper } from './messages.js';
import { getTaskQueues, isOnTaskQueue, joinTaskQueue, leaveTaskQueue } from './helpers';
import { TaskQueueDatatype } from './datatype';
import { BEAT_MS, LAPSE_MS, LOST_TOO_OFTEN, MAX_LOG_LINES, claimRun, delistTask, endRun, listTask, type Queue, type RunStatus, type Task } from './task-rules.js';
import { NetworkAdapter, type StorageAdapterInterface } from '@automerge/automerge-repo';
import { Repo as SiteRepo, initSubduction as initSiteSubduction } from 'site-automerge-repo';
import { readFileSync, writeFileSync } from 'node:fs';
import { entryAt, isWanted, recordsOf } from './task-rules.js';
import { LISTEN_MS } from './task-advice.js';
import { Pool, type Docs, type Ears, type Executor, type Job, type RunWorker, type WorkerEvents } from './pool';
import { browserPoolId } from './browser/pool-id';

await initSubduction();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

// The harness

/** Lets promises, and the Repo's own work, run, without moving the clock. */
async function settle() {
  for (let i = 0; i < 5; i++) {
    await vi.advanceTimersByTimeAsync(0);
  }
}

/** Lets a message on a BroadcastChannel arrive: it comes on the real event loop. */
async function delivered(until: () => boolean) {
  for (let i = 0; i < 50 && !until(); i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const CODE = 'data:text/javascript,export default () => 1';
const PKG = 'automerge:2mv3rTpAcL5aUfYiQqb1RnQkQi3P';
const HEADS = '2iYYnqERhPWhH9VN5HunnB5bzATxTBYAWDBdnS4CjKpbjmjVXU';
const codeIn = (pkg: string) => `https://site.example/${encodeURIComponent(pkg)}/dist/task.js`;

const newRepo = () => new Repo({ network: [] } as any);

function world() {
  const repo = newRepo();
  const queue = repo.create<Queue>({ title: 'q', jobs: {} });
  return { repo, queue };
}

/** The same documents in another Repo: another machine that has synced them once. */
function replicate<T>(repo: Repo, handle: DocHandle<T>): DocHandle<T> {
  return repo.import<T>(A.save(handle.doc() as A.Doc<T>), { docId: handle.documentId } as any);
}

/** Actor ids a test names, so that which of two conflicting writes Automerge keeps is the test's choice. */
const ACTORS = ['aa'.repeat(16), 'bb'.repeat(16), 'cc'.repeat(16)] as const;
const ACTOR_ORDERS = [
  [ACTORS[0], ACTORS[1]],
  [ACTORS[1], ACTORS[0]],
] as const;

/** Every order of `items`. */
function permutations<T>(items: readonly T[]): T[][] {
  return items.length <= 1 ? [[...items]] : items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

/** Makes a handle's further changes under `actor`. */
function asActor(handle: DocHandle<any>, actor: string) {
  handle.update((doc) => A.clone(doc, actor as A.ActorId));
}

/** What a pool writes. */
const take = (task: DocHandle<Task>, id: string, pool = 'P') =>
  task.change((doc) => claimRun(doc, { id, pool, start: Date.now() }));
const complete = (task: DocHandle<Task>, id: string, status: RunStatus, more: { result?: unknown; logs?: { timestampMillis: number; message: string }[] } = {}) =>
  task.change((doc) => endRun(doc, id, { status, end: Date.now(), ...more }));

let seq = 0;
/** A pool's word that a run is going on, as the sync server delivers it. */
const beat = (task: DocHandle<any>, run: string, more: Record<string, unknown> = {}) =>
  task.emit('ephemeral-message', {
    handle: task,
    senderId: 'pool' as any,
    message: { type: 'task progress', run, from: 'a pool', seq: seq++, ...more },
  });
const line = (message: string) => ({ timestampMillis: 0, message });

/** A watcher that keeps every view it is given. */
function follow(repo: Repo, queueUrl: AutomergeUrl, key: string, options?: { keep?: boolean; from?: string; only?: boolean }) {
  const views: TaskView[] = [];
  const stop = watch(repo, queueUrl, key, (view) => views.push(view), options);
  return {
    views,
    stop,
    get last() {
      return views.at(-1)!;
    },
    states: () => views.map((view) => view.state),
  };
}

const entryOf = (queue: DocHandle<Queue>, key: string) => queue.doc()!.jobs[key];

/** Lists a document under `key` as an asker that wrote the documents itself would, and returns its handle: a task with these runs, unless `doc` is given. */
function listed(repo: Repo, queue: DocHandle<Queue>, key: string, runs: Task['runs'] = [], doc?: unknown) {
  const task = repo.create<Task>((doc ?? { importUrl: CODE, input: null, key, runs }) as Task);
  queue.change((it) => listTask(it, key, { taskUrl: task.url, askedAt: Date.now() }));
  return task;
}

const closed = (id: string, status: RunStatus, message?: string) => ({
  id,
  pool: 'P',
  start: 0,
  end: 1,
  status,
  result: status === 'succeeded' ? 'done' : null,
  logs: message ? [line(message)] : [],
});
const opened = (id: string, pool = 'P') => ({ id, pool, start: 0 });
/** A stop, as `cancel` appends it: a record with no pool that says cancelled. */
const stopped = (id = 'stop') => ({ id, start: 0, end: 0, status: 'cancelled' as const });

// Asking

describe('ask', () => {
  it("lists a new task: exactly {@patchwork, importUrl, input, key, runs: []}, the input copied as JSON, and the entry {taskUrl, askedAt, package, needs: []}", async () => {
    const { repo, queue } = world();
    const input = { n: 1, gone: undefined, when: new Date(0), list: [1, undefined] };
    const askedAt = Date.now();
    const got = await ask(repo, queue.url, { importUrl: codeIn(PKG), input, key: 'k' });
    expect(got.key).toBe('k');
    const task = await repo.find<Task>(got.taskUrl as AutomergeUrl);
    expect(task.doc()).toEqual({
      '@patchwork': { type: TASK_DATATYPE_ID, draftContent: false },
      importUrl: codeIn(PKG),
      input: { n: 1, when: '1970-01-01T00:00:00.000Z', list: [1, null] },
      key: 'k',
      runs: [],
    });
    expect(Object.keys(task.doc()!).sort()).toEqual(['@patchwork', 'importUrl', 'input', 'key', 'runs']);
    // (the mark is read by nothing here: a task is a task, and wanted, as before)
    expect(isWanted(task.doc())).toBe(true);
    expect(queue.doc()!.jobs).toEqual({ k: { taskUrl: got.taskUrl, askedAt, needs: [] } });
    input.n = 2;
    expect((task.doc()!.input as { n: number }).n).toBe(1);

    // with no input, null
    const bare = await ask(repo, queue.url, { importUrl: CODE, key: 'bare' });
    expect((await repo.find<Task>(bare.taskUrl as AutomergeUrl)).doc()!.input).toBeNull();
  });

  it('marks the queue as not draft content in the change that lists the task, unless it says so already', async () => {
    const repo = newRepo();
    const typed = repo.create<any>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: 'q', jobs: {} });
    const bare = repo.create<any>({ title: 'q', jobs: {} });
    const odd = repo.create<any>({ '@patchwork': 'not a map', title: 'q', jobs: {} });
    for (const queue of [typed, bare, odd]) {
      const before = A.getAllChanges(queue.doc()).length;
      await ask(repo, queue.url, { importUrl: CODE, key: 'k' });
      expect(A.getAllChanges(queue.doc()).length).toBe(before + 1);
    }
    expect(typed.doc()['@patchwork']).toEqual({ type: QUEUE_DATATYPE_ID, draftContent: false });
    expect(bare.doc()['@patchwork']).toEqual({ draftContent: false });
    expect(odd.doc()['@patchwork']).toBe('not a map');
    // asked again, the queue is written as before, and its mark not again
    const heads = A.getHeads(typed.doc());
    await ask(repo, typed.url, { importUrl: CODE, key: 'other' });
    const [change] = A.getChanges(A.view(typed.doc(), heads), typed.doc()).map(A.decodeChange);
    expect(change.ops.some((op: any) => op.key === 'draftContent')).toBe(false);
    expect(isNotDraftContent(typed.doc())).toBe(true);
  });

  it('writes needs on the task and copies them onto the entry; near goes on the entry alone', async () => {
    const { repo, queue } = world();
    const needs = ['unix', 'pool:P'];
    const got = await ask(repo, queue.url, { importUrl: CODE, key: 'k', needs, near: 'P' });
    const task = await repo.find<Task>(got.taskUrl as AutomergeUrl);
    expect(task.doc()!.needs).toEqual(['unix', 'pool:P']);
    expect(entryOf(queue, 'k')).toMatchObject({ needs: ['unix', 'pool:P'], near: 'P' });
    expect('near' in task.doc()!).toBe(false);
    needs.push('gpu');
    expect(task.doc()!.needs).toEqual(['unix', 'pool:P']);
    expect(entryOf(queue, 'k').needs).toEqual(['unix', 'pool:P']);
  });

  it('asked again under a key whose task is wanted, the task keeps the needs it was first asked with', async () => {
    const { repo, queue } = world();
    const first = await ask(repo, queue.url, { importUrl: CODE, key: 'k', needs: ['unix'] });
    const again = await ask(repo, queue.url, { importUrl: CODE, key: 'k', needs: ['gpu'], near: 'P' });
    expect(again.taskUrl).toBe(first.taskUrl);
    expect((await repo.find<Task>(first.taskUrl as AutomergeUrl)).doc()!.needs).toEqual(['unix']);
    expect(entryOf(queue, 'k')).toEqual({ taskUrl: first.taskUrl, askedAt: expect.any(Number), needs: ['unix'] });
  });

  it('writes atOnce on the task alone, only when it is given, and keeps the first asking\'s', async () => {
    const { repo, queue } = world();
    const one = await ask(repo, queue.url, { importUrl: CODE, key: 'model', atOnce: 1 });
    const none = await ask(repo, queue.url, { importUrl: CODE, key: 'plain' });
    const again = await ask(repo, queue.url, { importUrl: CODE, key: 'model', atOnce: 3 });
    expect(again.taskUrl).toBe(one.taskUrl);
    expect((await repo.find<Task>(one.taskUrl as AutomergeUrl)).doc()!.atOnce).toBe(1);
    expect('atOnce' in (await repo.find<Task>(none.taskUrl as AutomergeUrl)).doc()!).toBe(false);
    expect('atOnce' in entryOf(queue, 'model')).toBe(false);
  });

  it('writes a title on the task when it is given, trimmed and cut to 200 characters; a blank or missing one, or one that is not a string, is left out', async () => {
    const { repo, queue } = world();
    const titleOf = async (key: string, title?: unknown) =>
      (await repo.find<Task>((await ask(repo, queue.url, { importUrl: CODE, key, title: title as never })).taskUrl as AutomergeUrl)).doc()!;
    expect((await titleOf('a', 'Count block 3 of 10')).title).toBe('Count block 3 of 10');
    expect((await titleOf('b', '  Count block 4 of 10 \n')).title).toBe('Count block 4 of 10');
    expect((await titleOf('c', 'x'.repeat(500))).title).toBe('x'.repeat(200));
    expect((await titleOf('d', `${'y'.repeat(199)} and more`)).title).toBe('y'.repeat(199));
    for (const [key, title] of [['e', undefined], ['f', ''], ['g', '   '], ['h', 7], ['i', null], ['j', { says: 'no' }]] as const) {
      expect('title' in (await titleOf(key, title)), key).toBe(false);
    }
    // the title is the task's alone: the queue's entry is as it was
    expect(Object.keys(entryOf(queue, 'a')).sort()).toEqual(['askedAt', 'needs', 'taskUrl']);
  });

  it("a watcher's view carries the task's title, or null where it has none", async () => {
    const { repo, queue } = world();
    await ask(repo, queue.url, { importUrl: CODE, key: 'titled', title: 'Count block 3 of 10' });
    await ask(repo, queue.url, { importUrl: CODE, key: 'plain' });
    const titled = follow(repo, queue.url, 'titled');
    const plain = follow(repo, queue.url, 'plain');
    await settle();
    expect(titled.last.title).toBe('Count block 3 of 10');
    expect(plain.last.title).toBeNull();
    titled.stop();
    plain.stop();
  });

  it('asked again under a key whose task is wanted, the task keeps the title it was first asked with (or none)', async () => {
    const { repo, queue } = world();
    const first = await ask(repo, queue.url, { importUrl: CODE, key: 'k', title: 'First' });
    const again = await ask(repo, queue.url, { importUrl: CODE, key: 'k', title: 'Second' });
    expect(again.taskUrl).toBe(first.taskUrl);
    expect((await repo.find<Task>(first.taskUrl as AutomergeUrl)).doc()!.title).toBe('First');
    const untitled = await ask(repo, queue.url, { importUrl: CODE, key: 'plain' });
    await ask(repo, queue.url, { importUrl: CODE, key: 'plain', title: 'Late' });
    expect('title' in (await repo.find<Task>(untitled.taskUrl as AutomergeUrl)).doc()!).toBe(false);
  });

  it('asked again under a key whose task has ended, the new task has the new title', async () => {
    const { repo, queue } = world();
    const first = await ask(repo, queue.url, { importUrl: CODE, key: 'k', title: 'First' });
    const task = await repo.find<Task>(first.taskUrl as AutomergeUrl);
    take(task, 'r');
    complete(task, 'r', 'succeeded');
    const again = await ask(repo, queue.url, { importUrl: CODE, key: 'k', title: 'Second' });
    expect(again.taskUrl).not.toBe(first.taskUrl);
    expect((await repo.find<Task>(again.taskUrl as AutomergeUrl)).doc()!.title).toBe('Second');
  });

  it('refuses an atOnce that is not a whole number above 0, writing nothing', async () => {
    const { repo, queue } = world();
    const handles = Object.keys(repo.handles).length;
    for (const atOnce of [0, -1, 1.5, '1', Number.NaN, Infinity]) {
      await expect(ask(repo, queue.url, { importUrl: CODE, key: 'k', atOnce: atOnce as never }), String(atOnce)).rejects.toThrow(/atOnce/);
    }
    expect(queue.doc()!.jobs).toEqual({});
    expect(Object.keys(repo.handles)).toHaveLength(handles);
  });

  it('refuses needs that are not a list of labels, and a near that is not a string, writing nothing', async () => {
    const { repo, queue } = world();
    const handles = Object.keys(repo.handles).length;
    for (const needs of ['unix', [''], [7], ['unix', null], { 0: 'unix' }]) {
      await expect(ask(repo, queue.url, { importUrl: CODE, key: 'k', needs: needs as never }), JSON.stringify(needs)).rejects.toThrow(/list of labels/);
    }
    await expect(ask(repo, queue.url, { importUrl: CODE, key: 'k', near: 7 as never })).rejects.toThrow(/near/);
    expect(queue.doc()!.jobs).toEqual({});
    expect(Object.keys(repo.handles)).toHaveLength(handles);
  });

  it('saves the task before the queue names it', async () => {
    const { repo, queue } = world();
    const order: string[] = [];
    const flush = repo.flush.bind(repo);
    const what = (ids?: string[]) => (ids ?? []).map((id) => (id === queue.documentId ? 'queue' : 'task')).join();
    (repo as any).flush = async (ids?: any[]) => {
      order.push(`saving ${what(ids)}`);
      await flush(ids);
      order.push(`saved ${what(ids)}`);
    };
    queue.on('change', () => order.push('named'));
    await ask(repo, queue.url, { importUrl: CODE, key: 'k' });
    expect(order.slice(0, 3)).toEqual(['saving task', 'saved task', 'named']);
  });

  it('asking again under a key whose task is still wanted (no record has ended it) returns the same task and makes none', async () => {
    const cases: [string, Task['runs']][] = [
      ['waiting', []],
      ['an open run', [opened('r')]],
      ['two lost runs', [closed('a', 'lost'), closed('b', 'lost')]],
      ['a yielded run', [closed('a', 'yielded')]],
      // losses recorded at once by machines that each saw two: no record ends it, so it is wanted
      ['three lost runs', [closed('a', 'lost'), closed('b', 'lost'), closed('c', 'lost')]],
      ['three lost runs and an open run', [closed('a', 'lost'), closed('b', 'lost'), closed('c', 'lost'), opened('r')]],
    ];
    for (const [name, runs] of cases) {
      const { repo, queue } = world();
      const task = listed(repo, queue, 'k', runs);
      const create = vi.spyOn(repo, 'create');
      const again = await ask(repo, queue.url, { importUrl: CODE, key: 'k' });
      expect(again, name).toEqual({ key: 'k', taskUrl: task.url });
      expect(create, name).not.toHaveBeenCalled();
      expect(entryOf(queue, 'k').taskUrl, name).toBe(task.url);
    }
  });

  it('asking under a key whose document is not wanted lists a new task over it: a record ended it (open runs or not), or it is not a task at all', async () => {
    const cases: [string, Task['runs'], unknown?][] = [
      ['succeeded', [closed('a', 'succeeded')]],
      ['failed', [closed('a', 'failed')]],
      ['cancelled by a run', [closed('a', 'cancelled')]],
      ['a later run succeeded after one yielded', [closed('a', 'yielded'), closed('b', 'succeeded')]],
      ['its third loss recorded', [closed('a', 'lost'), closed('b', 'lost'), closed('c', 'failed', LOST_TOO_OFTEN)]],
      ['stopped, no runs', [stopped()]],
      ['stopped, a yielded run', [closed('a', 'yielded'), stopped()]],
      ['stopped, with an open run', [opened('r'), stopped()]],
      ['a failure after an open run (which may yet rescue it)', [opened('r'), closed('b', 'failed')]],
      ['a document with a title only', [], { title: 'not a task' }],
      ['a document whose runs are not a list', [], { importUrl: CODE, runs: 'r' }],
      ['a document with no importUrl', [], { runs: [] }],
    ];
    for (const [name, runs, doc] of cases) {
      const { repo, queue } = world();
      const old = listed(repo, queue, 'k', runs, doc);
      const before = structuredClone(old.doc());
      const again = await ask(repo, queue.url, { importUrl: CODE, input: 2, key: 'k' });
      expect(again.taskUrl, name).not.toBe(old.url);
      expect(entryOf(queue, 'k').taskUrl, name).toBe(again.taskUrl);
      expect((await repo.find<Task>(again.taskUrl as AutomergeUrl)).doc()!.input, name).toBe(2);
      expect(old.doc(), name).toEqual(before);
    }
  });

  it('asking under a key whose task has still not arrived after waiting for it lists a new task over it', async () => {
    const { repo, queue } = world();
    const nowhere = generateAutomergeUrl();
    queue.change((doc) => listTask(doc, 'k', { taskUrl: nowhere, askedAt: 0 }));
    let got: { key: string; taskUrl: string } | undefined;
    void ask(repo, queue.url, { importUrl: CODE, input: 3, key: 'k' }).then((it) => (got = it));
    // not at once: the entry may have crossed before its task
    await vi.advanceTimersByTimeAsync(1_000);
    expect(got).toBeUndefined();
    expect(entryOf(queue, 'k').taskUrl).toBe(nowhere);
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 3);
    expect(got!.taskUrl).not.toBe(nowhere);
    expect(entryOf(queue, 'k').taskUrl).toBe(got!.taskUrl);
    expect((await repo.find<Task>(got!.taskUrl as AutomergeUrl)).doc()!.input).toBe(3);
    // and the next ask under the key is asking for that task
    expect((await ask(repo, queue.url, { importUrl: CODE, key: 'k' })).taskUrl).toBe(got!.taskUrl);
  });

  it("asking under a key whose task's document arrives a moment after its entry asks for that task: nothing is listed over it, and nothing is made", async () => {
    const { repo, queue } = world();
    // made elsewhere, a moment ago: its entry is here, its document is not yet
    const theirs = repo.create<Task>({ importUrl: CODE, input: 'theirs', key: 'k', runs: [] });
    queue.change((doc) => listTask(doc, 'k', { taskUrl: theirs.url, askedAt: 0 }));
    let arrived = false;
    const late = {
      find: (url: string) => (url === theirs.url && !arrived ? Promise.reject(new Error(`${url} is unavailable`)) : repo.find(url as AutomergeUrl)),
      create: vi.fn((doc: any) => repo.create(doc)),
      flush: (ids?: any) => repo.flush(ids),
    };
    let got: { key: string; taskUrl: string } | undefined;
    void ask(late, queue.url, { importUrl: CODE, input: 'mine', key: 'k' }).then((it) => (got = it));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(got).toBeUndefined();
    arrived = true;
    await vi.advanceTimersByTimeAsync(LAPSE_MS);
    expect(got).toEqual({ key: 'k', taskUrl: theirs.url });
    expect(entryOf(queue, 'k').taskUrl).toBe(theirs.url);
    expect(late.create).not.toHaveBeenCalled();
  });

  it("asking or cancelling under a key whose task's runs hold something that is no record goes through: the key is not stuck", async () => {
    // { importUrl, runs: [null] } is a task with no records (see recordsOf).
    const { repo, queue } = world();
    listed(repo, queue, 'k', [null as unknown as Task['runs'][number]]);
    const outcomes = await Promise.allSettled([ask(repo, queue.url, { importUrl: CODE, key: 'k' }), cancel(repo, queue.url, 'k')]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled']);
  });

  it('without a key, each ask gets a key and a task of its own', async () => {
    const { repo, queue } = world();
    const one = await ask(repo, queue.url, { importUrl: CODE, input: 1 });
    const two = await ask(repo, queue.url, { importUrl: CODE, input: 1 });
    expect(one.key).not.toBe(two.key);
    expect(one.taskUrl).not.toBe(two.taskUrl);
    expect(Object.keys(queue.doc()!.jobs).sort()).toEqual([one.key, two.key].sort());
  });

  it("rejects '__proto__' as a key before making any document, and lists nothing", async () => {
    const { repo, queue } = world();
    const handles = Object.keys(repo.handles).length;
    const create = vi.spyOn(repo, 'create');
    const find = vi.spyOn(repo, 'find');
    await expect(ask(repo, queue.url, { importUrl: CODE, key: '__proto__' })).rejects.toThrow(/__proto__/);
    expect(create).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
    expect(Object.keys(repo.handles)).toHaveLength(handles);
    expect(queue.doc()!.jobs).toEqual({});
    expect(Object.getPrototypeOf(queue.doc()!.jobs)).toBe(Object.prototype);
  });

  it('two asks at once on two replicas leave one entry, and both askers follow it after the merge', async () => {
    const repoA = newRepo();
    const repoB = newRepo();
    const queueA = repoA.create<Queue>({ title: 'q', jobs: {} });
    const queueB = replicate(repoB, queueA);
    const [a, b] = await Promise.all([
      ask(repoA, queueA.url, { importUrl: CODE, input: 'a', key: 'k' }),
      ask(repoB, queueB.url, { importUrl: CODE, input: 'b', key: 'k' }),
    ]);
    expect(a.taskUrl).not.toBe(b.taskUrl);
    // each task reaches the other machine
    replicate(repoB, await repoA.find<Task>(a.taskUrl as AutomergeUrl));
    replicate(repoA, await repoB.find<Task>(b.taskUrl as AutomergeUrl));
    const onA = follow(repoA, queueA.url, 'k');
    const onB = follow(repoB, queueB.url, 'k');
    await settle();
    expect([onA.last.taskUrl, onB.last.taskUrl]).toEqual([a.taskUrl, b.taskUrl]);

    queueA.merge(queueB);
    queueB.merge(queueA);
    await settle();
    expect(queueA.doc()!.jobs).toEqual(queueB.doc()!.jobs);
    expect(Object.keys(queueA.doc()!.jobs)).toEqual(['k']);
    const winner = entryOf(queueA, 'k').taskUrl;
    expect([a.taskUrl, b.taskUrl]).toContain(winner);
    expect([onA.last.taskUrl, onB.last.taskUrl]).toEqual([winner, winner]);
    expect([onA.last.input, onB.last.input]).toEqual([winner === a.taskUrl ? 'a' : 'b', winner === a.taskUrl ? 'a' : 'b']);
    // and asking again, on either machine, is asking for the survivor
    expect((await ask(repoA, queueA.url, { importUrl: CODE, key: 'k' })).taskUrl).toBe(winner);
    expect((await ask(repoB, queueB.url, { importUrl: CODE, key: 'k' })).taskUrl).toBe(winner);
    onA.stop();
    onB.stop();
  });
});

// Cancelling

describe('cancel', () => {
  it('appends a stop, {id, start, end, status: cancelled} with no pool, after the runs there are, deletes the entry, and says so; the task gets no other field', async () => {
    for (const runs of [[], [opened('r')], [closed('a', 'lost'), closed('b', 'yielded')]]) {
      const { repo, queue } = world();
      const task = listed(repo, queue, 'k', runs);
      const at = Date.now();
      expect(await cancel(repo, queue.url, 'k')).toBe(true);
      expect(entryOf(queue, 'k')).toBeUndefined();
      const after = task.doc()!.runs;
      expect(after.slice(0, runs.length)).toEqual(runs);
      expect(after).toHaveLength(runs.length + 1);
      const stop = after.at(-1)!;
      expect(Object.keys(stop).sort()).toEqual(['end', 'id', 'start', 'status']);
      expect(stop).toEqual({ id: expect.any(String), start: at, end: at, status: 'cancelled' });
      expect(runs.map((run) => run.id)).not.toContain(stop.id);
      expect(Object.keys(task.doc()!).sort()).toEqual(['importUrl', 'input', 'key', 'runs']);
      expect(task.doc()).not.toHaveProperty('cancelled');
    }
  });

  it('is false for a key that names nothing, and writes nothing', async () => {
    const { repo, queue } = world();
    const other = listed(repo, queue, 'other');
    const heads = [queue.heads(), other.heads()];
    for (const key of ['k', 'constructor', '__proto__']) {
      expect(await cancel(repo, queue.url, key), key).toBe(false);
    }
    expect([queue.heads(), other.heads()]).toEqual(heads);
  });

  it('a task some record has ended gets no stop; its stale entry is removed, and the answer is false', async () => {
    const cases: [string, Task['runs']][] = [
      ['succeeded', [closed('a', 'succeeded')]],
      ['failed', [closed('a', 'failed')]],
      ['cancelled by a run', [closed('a', 'cancelled')]],
      ['stopped already', [stopped()]],
      ['third loss', [closed('a', 'lost'), closed('b', 'lost'), closed('c', 'failed', LOST_TOO_OFTEN)]],
      ['a failure after an open run', [opened('r'), closed('b', 'failed')]],
    ];
    for (const [name, runs] of cases) {
      const { repo, queue } = world();
      const task = listed(repo, queue, 'k', runs);
      const heads = task.heads();
      expect(await cancel(repo, queue.url, 'k'), name).toBe(false);
      expect(task.heads(), name).toEqual(heads);
      expect(task.doc()!.runs, name).toEqual(runs);
      expect(entryOf(queue, 'k'), name).toBeUndefined();
    }
  });

  it('a document under the key that is not a task is not written to; its entry is removed, and the answer is false', async () => {
    for (const doc of [{ title: 'not a task' }, { runs: [] }, { importUrl: CODE, runs: 'r' }, { importUrl: CODE }]) {
      const { repo, queue } = world();
      const notATask = listed(repo, queue, 'k', [], doc);
      const heads = notATask.heads();
      expect(await cancel(repo, queue.url, 'k'), JSON.stringify(doc)).toBe(false);
      expect(notATask.heads()).toEqual(heads);
      expect(notATask.doc()).toEqual(doc);
      expect(entryOf(queue, 'k')).toBeUndefined();
    }
  });

  it('on a key whose task has still not arrived after waiting for it: is false, and leaves the entry, since taking it off would stop nothing', async () => {
    const { repo, queue } = world();
    const nowhere = generateAutomergeUrl();
    queue.change((doc) => listTask(doc, 'k', { taskUrl: nowhere, askedAt: 0 }));
    const other = listed(repo, queue, 'other');
    const otherHeads = other.heads();
    const create = vi.spyOn(repo, 'create');
    let said: boolean | undefined;
    void cancel(repo, queue.url, 'k').then((it) => (said = it));
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 3);
    expect(said).toBe(false);
    expect(entryOf(queue, 'k').taskUrl).toBe(nowhere);
    expect(entryOf(queue, 'other').taskUrl).toBe(other.url);
    expect(other.heads()).toEqual(otherHeads);
    expect(create).not.toHaveBeenCalled();
  });

  it("on a key whose task's document arrives a moment after its entry: waits for it, stops it, and takes the entry off", async () => {
    const { repo, queue } = world();
    const theirs = repo.create<Task>({ importUrl: CODE, input: null, key: 'k', runs: [{ id: 'r', pool: 'P', start: 0 }] });
    queue.change((doc) => listTask(doc, 'k', { taskUrl: theirs.url, askedAt: 0 }));
    let arrived = false;
    const late = {
      find: (url: string) => (url === theirs.url && !arrived ? Promise.reject(new Error(`${url} is unavailable`)) : repo.find(url as AutomergeUrl)),
      flush: (ids?: any) => repo.flush(ids),
    };
    let said: boolean | undefined;
    void cancel(late, queue.url, 'k').then((it) => (said = it));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(said).toBeUndefined();
    expect(entryOf(queue, 'k').taskUrl).toBe(theirs.url);
    arrived = true;
    await vi.advanceTimersByTimeAsync(LAPSE_MS);
    expect(said).toBe(true);
    expect(theirs.doc()!.runs.map((run) => run.status)).toEqual([undefined, 'cancelled']);
    expect(entryOf(queue, 'k')).toBeUndefined();
  });

  it('cancelling twice: true, then false; one stop is recorded', async () => {
    const { repo, queue } = world();
    const task = listed(repo, queue, 'k');
    expect(await cancel(repo, queue.url, 'k')).toBe(true);
    expect(await cancel(repo, queue.url, 'k')).toBe(false);
    expect(task.doc()!.runs.map((run) => run.status)).toEqual(['cancelled']);
    // and twice while the key still names it (another replica listed it again meanwhile): still one stop
    queue.change((doc) => listTask(doc, 'k', { taskUrl: task.url, askedAt: Date.now() }));
    expect(await cancel(repo, queue.url, 'k')).toBe(false);
    expect(task.doc()!.runs.map((run) => run.status)).toEqual(['cancelled']);
    expect(entryOf(queue, 'k')).toBeUndefined();
  });

  it('two cancels on two replicas at once: two stops, and the first in list order is the ending on both', async () => {
    const repoA = newRepo();
    const repoB = newRepo();
    const queueA = repoA.create<Queue>({ title: 'q', jobs: {} });
    const taskA = listed(repoA, queueA, 'k');
    const queueB = replicate(repoB, queueA);
    const taskB = replicate(repoB, taskA);
    expect(await cancel(repoA, queueA.url, 'k')).toBe(true);
    expect(await cancel(repoB, queueB.url, 'k')).toBe(true);
    taskA.merge(taskB);
    taskB.merge(taskA);
    expect(taskA.doc()!.runs).toEqual(taskB.doc()!.runs);
    expect(taskA.doc()!.runs.map((run) => run.status)).toEqual(['cancelled', 'cancelled']);
    for (const task of [taskA, taskB]) {
      const watcher = follow(task === taskA ? repoA : repoB, (task === taskA ? queueA : queueB).url, 'k', { from: task.url });
      await settle();
      expect(watcher.last.state).toBe('cancelled');
      watcher.stop();
    }
  });
});

// Following

describe('watch', () => {
  it("is 'missing' only while the key names nothing and has never named a task", async () => {
    const { repo, queue } = world();
    const watcher = follow(repo, queue.url, 'k');
    await settle();
    expect(watcher.views).toHaveLength(1);
    expect(watcher.last).toMatchObject({ key: 'k', state: 'missing', taskUrl: null, importUrl: null, runs: [], logs: [], progress: null });
    const task = listed(repo, queue, 'k');
    await settle();
    expect(watcher.last).toMatchObject({ state: 'waiting', taskUrl: task.url, importUrl: CODE });
    const seen = watcher.views.length;
    queue.change((doc) => delistTask(doc, 'k', task.url));
    await settle();
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    expect(watcher.states().slice(seen)).not.toContain('missing');
    expect(watcher.last.taskUrl).toBe(task.url);
    watcher.stop();
  });

  it("is never 'missing' when started with `from`, though the key names nothing", async () => {
    const { repo, queue } = world();
    const task = repo.create<Task>({ importUrl: CODE, input: null, key: 'k', runs: [] });
    const watcher = follow(repo, queue.url, 'k', { from: task.url });
    await settle();
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    expect(watcher.views.length).toBeGreaterThan(0);
    expect(watcher.states()).not.toContain('missing');
    expect(watcher.last).toMatchObject({ state: 'waiting', taskUrl: task.url });
    watcher.stop();
  });

  it('with `only`, follows the task it was given and never the key: its ending is reported though the key names another task by then', async () => {
    const { repo, queue } = world();
    const first = listed(repo, queue, 'k', [opened('r')]);
    const watcher = follow(repo, queue.url, 'k', { from: first.url, only: true });
    const byKey = follow(repo, queue.url, 'k', { from: first.url });
    await settle();
    // the key is asked for again, over the first: a watcher of the key moves on
    const second = repo.create<Task>({ importUrl: CODE, input: 'second', key: 'k', runs: [] });
    queue.change((it) => listTask(it, 'k', { taskUrl: second.url, askedAt: Date.now() }, first.url));
    await settle();
    expect(byKey.last.taskUrl).toBe(second.url);
    expect(watcher.last.taskUrl).toBe(first.url);
    complete(first, 'r', 'succeeded', { result: 'done' });
    await settle();
    expect(watcher.last).toMatchObject({ state: 'succeeded', taskUrl: first.url, result: 'done' });
    expect(watcher.views.map((view) => view.taskUrl)).not.toContain(second.url);
    watcher.stop();
    byKey.stop();
  });

  it("hears a new task afresh when the key moves to it: what was heard of the first task's runs does not count for the second, even under the same run names", async () => {
    const { repo, queue } = world();
    // the first task's run has gone unheard for longer than the lapse: stalled
    const first = listed(repo, queue, 'k', [opened('r')]);
    const watcher = follow(repo, queue.url, 'k');
    await settle();
    expect(watcher.last.state).toBe('running');
    await vi.advanceTimersByTimeAsync(LAPSE_MS + LAPSE_MS / 4);
    expect(watcher.last).toMatchObject({ state: 'stalled', taskUrl: first.url });
    // a copy carrying the same run name takes the key: first sight of its run counts as heard
    const second = repo.create<Task>({ importUrl: CODE, input: 'copy', key: 'k', runs: [opened('r')] });
    queue.change((doc) => listTask(doc, 'k', { taskUrl: second.url, askedAt: Date.now() }, first.url));
    await settle();
    expect(watcher.last).toMatchObject({ state: 'running', taskUrl: second.url });
    // and a beat on the first task's channel says nothing of the second's run of that name
    beat(first, 'r');
    await vi.advanceTimersByTimeAsync(LAPSE_MS - 1);
    expect(watcher.last.state).toBe('running');
    beat(first, 'r');
    await vi.advanceTimersByTimeAsync(1 + LAPSE_MS / 4);
    expect(watcher.last).toMatchObject({ state: 'stalled', taskUrl: second.url });
    watcher.stop();
  });

  it('follows the key to another task when a merge replaces the entry, and hears no more of the one it followed', async () => {
    const repoA = newRepo();
    const repoB = newRepo();
    const queueA = repoA.create<Queue>({ title: 'q', jobs: {} });
    const queueB = replicate(repoB, queueA);
    const a = await ask(repoA, queueA.url, { importUrl: CODE, input: 'a', key: 'k' });
    const b = await ask(repoB, queueB.url, { importUrl: CODE, input: 'b', key: 'k' });
    const tasks = {
      [a.taskUrl]: [await repoA.find<Task>(a.taskUrl as AutomergeUrl), replicate(repoB, await repoA.find<Task>(a.taskUrl as AutomergeUrl))],
      [b.taskUrl]: [replicate(repoA, await repoB.find<Task>(b.taskUrl as AutomergeUrl)), await repoB.find<Task>(b.taskUrl as AutomergeUrl)],
    };
    const onA = follow(repoA, queueA.url, 'k');
    const onB = follow(repoB, queueB.url, 'k');
    await settle();
    queueA.merge(queueB);
    queueB.merge(queueA);
    await settle();
    const winner = entryOf(queueA, 'k').taskUrl;
    const loser = winner === a.taskUrl ? b.taskUrl : a.taskUrl;
    // the watcher whose task lost the key was moved, the other stayed
    const [moved, stayed] = winner === a.taskUrl ? [onB, onA] : [onA, onB];
    const [loserHere, winnerHere] = winner === a.taskUrl ? [tasks[loser][1], tasks[winner][1]] : [tasks[loser][0], tasks[winner][0]];
    expect(moved.views.map((view) => view.taskUrl)).toContain(loser);
    expect(moved.last.taskUrl).toBe(winner);
    expect(stayed.views.every((view) => view.taskUrl === winner)).toBe(true);
    const count = moved.views.length;
    take(loserHere, 'old');
    beat(loserHere, 'old', { progress: 'of the old task' });
    await settle();
    expect(moved.views.length).toBe(count);
    take(winnerHere, 'w');
    complete(winnerHere, 'w', 'succeeded', { result: 'the survivor' });
    await settle();
    expect(moved.last).toMatchObject({ state: 'succeeded', taskUrl: winner, result: 'the survivor' });
    onA.stop();
    onB.stop();
  });

  for (const order of ['the deletion first, then the final run', 'the final run first, then the deletion'] as const) {
    it(`keeps following the last task named after its entry is deleted, and reports the task's own ending: ${order}; never cancelled or missing in between`, async () => {
      // The asker's machine W and the pool's machine P.
      const W = newRepo();
      const P = newRepo();
      const queueW = W.create<Queue>({ title: 'q', jobs: {} });
      const { taskUrl } = await ask(W, queueW.url, { importUrl: CODE, key: 'k' });
      const taskW = await W.find<Task>(taskUrl as AutomergeUrl);
      const queueP = replicate(P, queueW);
      const taskP = replicate(P, taskW);
      const watcher = follow(W, queueW.url, 'k');
      await settle();
      take(taskP, 'r');
      taskW.merge(taskP);
      await settle();
      expect(watcher.last.state).toBe('running');
      complete(taskP, 'r', 'succeeded', { result: 42 });
      queueP.change((doc) => delistTask(doc, 'k', taskUrl));
      const deliveries =
        order === 'the deletion first, then the final run'
          ? [() => queueW.merge(queueP), () => taskW.merge(taskP)]
          : [() => taskW.merge(taskP), () => queueW.merge(queueP)];
      deliveries[0]();
      await settle();
      await vi.advanceTimersByTimeAsync(BEAT_MS);
      deliveries[1]();
      await settle();
      await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
      const states = watcher.states();
      expect(states.at(-1)).toBe('succeeded');
      expect(watcher.last).toMatchObject({ taskUrl, result: 42, error: null });
      const before = states.slice(0, states.indexOf('succeeded'));
      expect(before.every((state) => ['waiting', 'running', 'stalled'].includes(state)), states.join()).toBe(true);
      expect(states.slice(states.indexOf('succeeded')).every((state) => state === 'succeeded')).toBe(true);
      watcher.stop();
    });
  }

  it('goes from running to stalled when beats stop for the lapse with no document change, and back when a beat is heard', async () => {
    const { repo, queue } = world();
    const task = listed(repo, queue, 'k', [opened('r')]);
    const watcher = follow(repo, queue.url, 'k');
    await settle();
    beat(task, 'r');
    expect(watcher.last.state).toBe('running');
    const heads = task.heads();
    const count = watcher.views.length;
    await vi.advanceTimersByTimeAsync(LAPSE_MS - 1);
    expect(watcher.last.state).toBe('running');
    // looked at again every quarter of a lapse, so it is told at most that late
    await vi.advanceTimersByTimeAsync(1 + LAPSE_MS / 4);
    expect(watcher.last.state).toBe('stalled');
    expect(task.heads()).toEqual(heads);
    // told once that it stalled, not on every look
    expect(watcher.views.length).toBe(count + 1);
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    expect(watcher.views.length).toBe(count + 1);
    beat(task, 'r');
    expect(watcher.last.state).toBe('running');
    watcher.stop();
  });

  it("gives the progress and logs heard for the run that holds the task, starts afresh for a new run, and after the end gives the ending run's logs", async () => {
    const { repo, queue } = world();
    const task = listed(repo, queue, 'k', [opened('r1')]);
    const watcher = follow(repo, queue.url, 'k');
    await settle();
    expect(watcher.last).toMatchObject({ state: 'running', progress: null, logs: [] });
    beat(task, 'r1', { progress: { step: 1 }, logs: [line('a')] });
    expect(watcher.last).toMatchObject({ progress: { step: 1 }, logs: [line('a')] });
    beat(task, 'r1', { logs: [line('b')] });
    expect(watcher.last).toMatchObject({ progress: { step: 1 }, logs: [line('a'), line('b')] });
    beat(task, 'r1', { progress: 2 });
    expect(watcher.last).toMatchObject({ progress: 2, logs: [line('a'), line('b')] });
    // the log heard is capped as a run's is
    beat(task, 'r1', { logs: Array.from({ length: MAX_LOG_LINES + 5 }, (_, n) => line(`n${n}`)) });
    expect(watcher.last.logs).toHaveLength(MAX_LOG_LINES);
    expect(watcher.last.logs.at(-1)).toEqual(line(`n${MAX_LOG_LINES + 4}`));

    // r1 is lost; r2 takes the task
    complete(task, 'r1', 'lost');
    take(task, 'r2');
    await settle();
    expect(watcher.last).toMatchObject({ state: 'running', progress: null, logs: [] });
    beat(task, 'r2', { logs: [line('m')] });
    expect(watcher.last).toMatchObject({ progress: null, logs: [line('m')] });

    complete(task, 'r2', 'succeeded', { result: 'ok', logs: [line('kept 1'), line('kept 2')] });
    await settle();
    expect(watcher.last).toMatchObject({ state: 'succeeded', result: 'ok', progress: null, logs: [line('kept 1'), line('kept 2')] });
    watcher.stop();
  });

  it('a beat of a later run that is giving way does not wipe what was heard of the run that holds the task', async () => {
    // Case (b): two pools took the task at once, and both say so until the later one hears the earlier.
    const { repo, queue } = world();
    const task = listed(repo, queue, 'k', [opened('r1'), opened('r2')]);
    const watcher = follow(repo, queue.url, 'k');
    await settle();
    beat(task, 'r1', { progress: 1, logs: [line('a')] });
    beat(task, 'r2', { progress: 9, logs: [line('x')] });
    expect(watcher.last).toMatchObject({ progress: 1, logs: [line('a')] });
    beat(task, 'r1', { logs: [line('b')] });
    expect(watcher.last).toMatchObject({ progress: 1, logs: [line('a'), line('b')] });
    watcher.stop();
  });

  it('on a task document whose runs are malformed (missing, null, a map, a number, a string): reports a view and does not throw; it reads waiting with no runs, a beat changes nothing, and with keep it is never listed again', async () => {
    const malformed: [string, Record<string, unknown>][] = [
      ['missing', { importUrl: CODE, input: 1, key: 'k' }],
      ['null', { importUrl: CODE, input: 1, key: 'k', runs: null }],
      ['a map', { importUrl: CODE, input: 1, key: 'k', runs: { r: { id: 'r', pool: 'P', start: 0 } } }],
      ['a number', { importUrl: CODE, input: 1, key: 'k', runs: 5 }],
      ['a string', { importUrl: CODE, input: 1, key: 'k', runs: 'r' }],
    ];
    for (const [name, doc] of malformed) {
      const { repo, queue } = world();
      const task = listed(repo, queue, 'k', [], doc);
      const watcher = follow(repo, queue.url, 'k', { keep: true });
      await settle();
      expect(watcher.last, name).toMatchObject({ state: 'waiting', taskUrl: task.url, importUrl: CODE, input: 1, runs: [], logs: [], result: undefined, error: null });
      beat(task, 'r', { progress: 0.5 });
      await settle();
      expect(watcher.last, name).toMatchObject({ state: 'waiting', runs: [], progress: null });
      queue.change((it) => delistTask(it, 'k', task.url));
      await vi.advanceTimersByTimeAsync(LAPSE_MS * 3);
      expect(entryOf(queue, 'k'), name).toBeUndefined();
      expect(watcher.states(), name).not.toContain('missing');
      watcher.stop();
    }
  });

  it('a message that is not a well-formed beat changes nothing and breaks nothing', async () => {
    const { repo, queue } = world();
    const task = listed(repo, queue, 'k', [opened('r')]);
    const watcher = follow(repo, queue.url, 'k');
    await settle();
    beat(task, 'r', { logs: [line('a')] });
    const view = watcher.last;
    for (const message of [
      { type: 'task progress', from: 'x', seq: 1 },
      { type: 'task progress', run: 7, from: 'x', seq: 2 },
      { type: 'something else', run: 'r', from: 'x', seq: 3 },
      { type: 'task progress', run: 'r' },
    ]) {
      task.emit('ephemeral-message', { handle: task, senderId: 'x' as any, message });
    }
    beat(task, 'r', { logs: 7 });
    beat(task, 'r', { logs: 'not lines' });
    expect(watcher.last.logs).toEqual(view.logs);
    expect(watcher.last.state).toBe('running');
    watcher.stop();
  });

  it('stop() leaves no timer and no listener, on either document or on the local channel', async () => {
    const { repo, queue } = world();
    const task = listed(repo, queue, 'k', [opened('r')]);
    await settle();
    const timers = vi.getTimerCount();
    const count = () => [queue.listenerCount('change'), task.listenerCount('change'), task.listenerCount('ephemeral-message')];
    const before = count();
    const watcher = follow(repo, queue.url, 'k', { keep: true });
    await settle();
    expect(count()).toEqual(before.map((n) => n + 1));
    expect(vi.getTimerCount()).toBeGreaterThan(timers);
    // it hears the local channel
    const local = new BroadcastChannel(LOCAL_MESSAGES_CHANNEL);
    local.postMessage({ channel: task.url, message: { type: 'task progress', run: 'r', progress: 'near', from: 'neighbour', seq: 1 } });
    await delivered(() => watcher.last.progress === 'near');
    expect(watcher.last.progress).toBe('near');

    watcher.stop();
    expect(count()).toEqual(before);
    expect(vi.getTimerCount()).toBe(timers);
    const seen = watcher.views.length;
    local.postMessage({ channel: task.url, message: { type: 'task progress', run: 'r', progress: 'after', from: 'neighbour', seq: 2 } });
    beat(task, 'r');
    queue.change((doc) => delistTask(doc, 'k', task.url));
    task.change((doc) => endRun(doc, 'r', { status: 'succeeded', end: Date.now() }));
    await delivered(() => false);
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 3);
    expect(watcher.views.length).toBe(seen);
    expect(entryOf(queue, 'k')).toBeUndefined();
    local.close();
  });

  it('stop() before the queue is found leaves nothing behind either', async () => {
    const { repo, queue } = world();
    await settle();
    const timers = vi.getTimerCount();
    const changes = queue.listenerCount('change');
    const watcher = follow(repo, queue.url, 'k');
    watcher.stop();
    await settle();
    await vi.advanceTimersByTimeAsync(LAPSE_MS);
    expect(watcher.views).toEqual([]);
    expect(queue.listenerCount('change')).toBe(changes);
    expect(vi.getTimerCount()).toBe(timers);
  });
});

describe('watch with keep', () => {
  it('lists the task again, once, a lapse after its key came to name nothing while it was wanted and unheard: the same task, not before', async () => {
    const { repo, queue } = world();
    const { taskUrl } = await ask(repo, queue.url, { importUrl: codeIn(PKG), key: 'k' });
    const watcher = follow(repo, queue.url, 'k', { keep: true });
    await settle();
    queue.change((doc) => delistTask(doc, 'k', taskUrl));
    await settle();
    const goneAt = Date.now();
    let writes = 0;
    queue.on('change', () => writes++);
    await vi.advanceTimersByTimeAsync(LAPSE_MS - 1);
    expect(entryOf(queue, 'k')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1 + LAPSE_MS / 4);
    expect(entryOf(queue, 'k')).toMatchObject({ taskUrl });
    expect(entryOf(queue, 'k').askedAt).toBeGreaterThanOrEqual(goneAt + LAPSE_MS);
    expect(entryOf(queue, 'k').needs).toEqual([]);
    expect(writes).toBe(1);
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 3);
    expect(writes).toBe(1);
    expect(watcher.states()).not.toContain('missing');
    watcher.stop();
  });

  it("lists it again with the needs its document holds, and without the first asking's near", async () => {
    const { repo, queue } = world();
    const { taskUrl } = await ask(repo, queue.url, { importUrl: CODE, key: 'k', needs: ['unix'], near: 'P' });
    const watcher = follow(repo, queue.url, 'k', { keep: true });
    await settle();
    queue.change((doc) => delistTask(doc, 'k', taskUrl));
    await settle();
    await vi.advanceTimersByTimeAsync(LAPSE_MS + LAPSE_MS / 4);
    expect(entryOf(queue, 'k')).toEqual({ taskUrl, askedAt: expect.any(Number), needs: ['unix'] });
    watcher.stop();
  });

  it('lists again a task whose document holds needs that are not a list of labels with those needs, which no pool satisfies', async () => {
    const { repo, queue } = world();
    const task = listed(repo, queue, 'k', [], { importUrl: CODE, input: null, key: 'k', needs: 'unix', runs: [] });
    const watcher = follow(repo, queue.url, 'k', { keep: true });
    await settle();
    queue.change((doc) => delistTask(doc, 'k', task.url));
    await settle();
    await vi.advanceTimersByTimeAsync(LAPSE_MS + LAPSE_MS / 4);
    expect(entryOf(queue, 'k')).toMatchObject({ taskUrl: task.url, needs: 'unix' });
    watcher.stop();
  });

  const never: [string, Task['runs'], boolean][] = [
    ['it has ended by a run', [closed('a', 'succeeded')], false],
    ['it is stopped', [stopped()], false],
    ['it is stopped, with an open run nobody hears', [opened('r'), stopped()], false],
    ['its third loss is recorded', [closed('a', 'lost'), closed('b', 'lost'), closed('c', 'failed', LOST_TOO_OFTEN)], false],
    ['a failure follows an open run that is heard', [opened('r'), closed('b', 'failed')], true],
    ['an open run of it is heard', [opened('r')], true],
  ];
  for (const [why, runs, beating] of never) {
    it(`never lists the task again when ${why}`, async () => {
      const { repo, queue } = world();
      const task = listed(repo, queue, 'k', runs);
      const watcher = follow(repo, queue.url, 'k', { keep: true });
      await settle();
      queue.change((doc) => delistTask(doc, 'k', task.url));
      await settle();
      for (let t = 0; t < LAPSE_MS * 3; t += BEAT_MS) {
        if (beating) {
          beat(task, 'r');
        }
        await vi.advanceTimersByTimeAsync(BEAT_MS);
      }
      expect(entryOf(queue, 'k')).toBeUndefined();
      watcher.stop();
    });
  }

  it('lists again a task that lost three runs with no record ending it (losses recorded at once by machines that each saw two)', async () => {
    const { repo, queue } = world();
    const task = listed(repo, queue, 'k', [closed('a', 'lost'), closed('b', 'lost'), closed('c', 'lost')]);
    const watcher = follow(repo, queue.url, 'k', { keep: true });
    await settle();
    queue.change((doc) => delistTask(doc, 'k', task.url));
    await settle();
    await vi.advanceTimersByTimeAsync(LAPSE_MS + LAPSE_MS / 4);
    expect(entryOf(queue, 'k')?.taskUrl).toBe(task.url);
    expect(watcher.last.state).toBe('waiting');
    watcher.stop();
  });

  it('without keep, never lists it again', async () => {
    const { repo, queue } = world();
    const { taskUrl } = await ask(repo, queue.url, { importUrl: CODE, key: 'k' });
    const watcher = follow(repo, queue.url, 'k');
    await settle();
    queue.change((doc) => delistTask(doc, 'k', taskUrl));
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 3);
    expect(entryOf(queue, 'k')).toBeUndefined();
    expect(watcher.last.state).toBe('waiting');
    watcher.stop();
  });
});

describe('run', () => {
  /** Asks under `key` with run(), and hands back the task it listed and the promise. */
  async function started(key = 'k') {
    const { repo, queue } = world();
    const views: TaskView[] = [];
    const settled: { value?: unknown; error?: Error } = {};
    const promise = run(repo, queue.url, { importUrl: CODE, key }, (view) => views.push(view)).then(
      (value) => void (settled.value = value),
      (error: Error) => void (settled.error = error),
    );
    await settle();
    const task = await repo.find<Task>(entryOf(queue, key).taskUrl as AutomergeUrl);
    return { repo, queue, task, views, settled, promise };
  }

  it('asks with the title it is given', async () => {
    const { repo, queue } = world();
    const stop = new AbortController();
    const asked = run(repo, queue.url, { importUrl: CODE, key: 'k', title: 'Count block 3 of 10' }, undefined, stop.signal).catch((error: Error) => error);
    await settle();
    const task = await repo.find<Task>(entryOf(queue, 'k').taskUrl as AutomergeUrl);
    expect(task.doc()!.title).toBe('Count block 3 of 10');
    stop.abort();
    await settle();
    expect(((await asked) as Error).message).toBe(CANCELLED);
  });

  it('resolves with the result of a succeeded task', async () => {
    const { queue, task, views, settled, promise } = await started();
    take(task, 'r');
    complete(task, 'r', 'succeeded', { result: { answer: 42 } });
    queue.change((doc) => delistTask(doc, 'k', task.url));
    await settle();
    await promise;
    expect(settled).toEqual({ value: { answer: 42 } });
    expect(views.at(-1)?.state).toBe('succeeded');
    // and it stops following: nothing more is heard or written for it
    const count = views.length;
    beat(task, 'r');
    task.change((doc) => void (doc.title = 'renamed'));
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    expect(views.length).toBe(count);
    expect(entryOf(queue, 'k')).toBeUndefined();
  });

  it('with `until` aborted: the waiting stops and hears no more, it rejects saying the task goes on, and the task is left as it is', async () => {
    const { repo, queue } = world();
    const views: TaskView[] = [];
    const until = new AbortController();
    const settled: { value?: unknown; error?: Error } = {};
    const promise = run(repo, queue.url, { importUrl: CODE, key: 'k' }, (view) => views.push(view), undefined, until.signal).then(
      (value) => void (settled.value = value),
      (error: Error) => void (settled.error = error),
    );
    await settle();
    const task = await repo.find<Task>(entryOf(queue, 'k').taskUrl as AutomergeUrl);
    take(task, 'r');
    await settle();
    expect(views.at(-1)?.state).toBe('running');
    until.abort();
    await promise;
    expect(settled.error?.message).toBe(NOT_WAITED_FOR);
    // nothing was stopped, and nothing more is heard
    expect(task.doc()!.runs.map((it) => it.status ?? 'open')).toEqual(['open']);
    expect(entryOf(queue, 'k').taskUrl).toBe(task.url);
    const count = views.length;
    complete(task, 'r', 'succeeded', { result: 1 });
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    expect(views.length).toBe(count);
    // and asking again under the key waits for that same task
    expect((await ask(repo, queue.url, { importUrl: CODE, key: 'other' })).taskUrl).not.toBe(task.url);
  });

  it('with `until` aborted before it is asked for: the task is asked all the same, and nobody waits', async () => {
    const { repo, queue } = world();
    const until = new AbortController();
    until.abort();
    const error = await run(repo, queue.url, { importUrl: CODE, key: 'k' }, undefined, undefined, until.signal).then(
      () => null,
      (it: Error) => it,
    );
    expect(error?.message).toBe(NOT_WAITED_FOR);
    expect(entryOf(queue, 'k')).toBeDefined();
  });

  it("rejects with the failing run's last log line", async () => {
    const { task, settled, promise } = await started();
    take(task, 'r');
    complete(task, 'r', 'failed', { logs: [line('first'), line('Error: boom')] });
    await settle();
    await promise;
    expect(settled.error?.message).toBe('Error: boom');
  });

  it("rejects with 'The task was cancelled' when it is cancelled", async () => {
    const { repo, queue, settled, promise } = await started();
    expect(await cancel(repo, queue.url, 'k')).toBe(true);
    await settle();
    await promise;
    expect(settled.error?.message).toBe('The task was cancelled');
  });

  it('resolves with a result that arrives after the entry was deleted', async () => {
    const { queue, task, settled, promise } = await started();
    take(task, 'r');
    queue.change((doc) => delistTask(doc, 'k', task.url));
    await settle();
    await vi.advanceTimersByTimeAsync(BEAT_MS);
    expect(settled).toEqual({});
    complete(task, 'r', 'succeeded', { result: 'late' });
    await settle();
    await promise;
    expect(settled).toEqual({ value: 'late' });
  });

  it("survives its entry being replaced by another asker's task, and resolves with that task's result", async () => {
    const { repo, queue, task, settled, promise } = await started();
    const theirs = repo.create<Task>({ importUrl: CODE, input: 'theirs', key: 'k', runs: [] });
    queue.change((doc) => {
      doc.jobs.k = { taskUrl: theirs.url, askedAt: 0 };
    });
    await settle();
    take(task, 'mine');
    complete(task, 'mine', 'yielded');
    take(theirs, 'r');
    complete(theirs, 'r', 'succeeded', { result: 'their result' });
    await settle();
    await promise;
    expect(settled).toEqual({ value: 'their result' });
  });

  // A task some record has ended while an earlier open run still comes before
  // that record is not wanted and has not ended, for as long as that run is
  // heard. If the run's pool is gone for good, nothing will ever write to the
  // task again; run() settles all the same, a lapse after the run was last
  // heard, because it reads with ears, not with allHeard.
  const behindADeadRun: [string, (task: DocHandle<Task>, repo: Repo, queueUrl: AutomergeUrl) => Promise<void>, string][] = [
    ['stopped', async (_, repo, queueUrl) => void (await cancel(repo, queueUrl, 'k')), 'The task was cancelled'],
    ['failed after it', async (task) => complete(task, 'later', 'failed', { logs: [line('Error: later broke')] }), 'Error: later broke'],
  ];
  for (const [how, end, message] of behindADeadRun) {
    it(`is not left waiting on a task ${how} behind an open run whose pool is gone for good: it rejects a lapse after that run was last heard`, async () => {
      const { repo, queue, task, settled, promise } = await started();
      take(task, 'dead', 'gone for good');
      take(task, 'later', 'Q');
      beat(task, 'dead');
      await settle();
      await end(task, repo, queue.url);
      await settle();
      const lastWord = Date.now();
      beat(task, 'dead');
      await vi.advanceTimersByTimeAsync(LAPSE_MS - 1);
      expect(settled).toEqual({});
      await vi.advanceTimersByTimeAsync(1 + LAPSE_MS / 4);
      await promise;
      expect(settled.error?.message).toBe(message);
      expect(Date.now() - lastWord).toBeLessThanOrEqual(LAPSE_MS + LAPSE_MS / 4);
    });
  }
});

describe('served', () => {
  let seqServing = 0;
  const serving = (queue: DocHandle<Queue>, pool: string, more: Record<string, unknown> = {}) =>
    queue.emit('ephemeral-message', {
      handle: queue,
      senderId: pool as any,
      message: { type: 'serving', pool, name: `pool ${pool}`, slots: 2, busy: 0, from: `stamp ${pool}`, seq: seqServing++, ...more },
    });

  function hear(repo: Repo, queue: DocHandle<Queue>) {
    const reports: Serving[][] = [];
    const stop = served(repo, queue.url, (pools) => reports.push(pools));
    return { reports, stop };
  }

  it('reports [] at once, before anything is found or heard', () => {
    const { repo, queue } = world();
    const { reports, stop } = hear(repo, queue);
    expect(reports).toEqual([[]]);
    stop();
  });

  it("lists a pool on its first 'serving' message, and the pools in order of their names", async () => {
    const { repo, queue } = world();
    const { reports, stop } = hear(repo, queue);
    await settle();
    serving(queue, 'B', { busy: 1 });
    expect(reports.at(-1)).toEqual([{ pool: 'B', name: 'pool B', slots: 2, busy: 1, has: [] }]);
    serving(queue, 'A');
    expect(reports.at(-1)?.map((it) => it.pool)).toEqual(['A', 'B']);
    stop();
  });

  it('lists a pool that takes no more but is finishing some of the queue’s tasks only when asked to, with no slots', async () => {
    const { repo, queue } = world();
    const plain = hear(repo, queue);
    const finishing: Serving[][] = [];
    const stop = served(repo, queue.url, (pools) => finishing.push(pools), { finishing: true });
    await settle();
    serving(queue, 'A', { slots: 0, busy: 2, running: 2 });
    expect(plain.reports.at(-1)).toEqual([]);
    expect(finishing.at(-1)).toMatchObject([{ pool: 'A', slots: 0, running: 2 }]);
    // and once it has finished them, or says nothing of them, it is gone
    serving(queue, 'A', { slots: 0, busy: 0, running: 0 });
    expect(finishing.at(-1)).toEqual([]);
    serving(queue, 'A', { slots: 0, busy: 2, running: 2 });
    serving(queue, 'A', { slots: 0, busy: 2 });
    expect(finishing.at(-1)).toEqual([]);
    plain.stop();
    stop();
  });

  it("reports how many of the queue's tasks a pool runs, when it says, and nothing when it says something else", async () => {
    const { repo, queue } = world();
    const { reports, stop } = hear(repo, queue);
    await settle();
    serving(queue, 'A', { busy: 3, running: 2 });
    expect(reports.at(-1)?.[0]).toMatchObject({ busy: 3, running: 2 });
    for (const running of [-1, 1.5, '2', null]) {
      serving(queue, 'A', { running });
      expect(reports.at(-1)?.[0], String(running)).not.toHaveProperty('running');
    }
    stop();
  });

  it('reports what each pool has, as labels: none when it says something else, and only the non-empty strings of a list', async () => {
    const { repo, queue } = world();
    const { reports, stop } = hear(repo, queue);
    await settle();
    const cases: [unknown, string[]][] = [
      [['node', 'unix', 'pool:A'], ['node', 'unix', 'pool:A']],
      [undefined, []],
      ['unix', []],
      [{ 0: 'unix' }, []],
      [['unix', 7, '', null, 'gpu'], ['unix', 'gpu']],
    ];
    for (const [has, labels] of cases) {
      serving(queue, 'A', { has });
      expect(reports.at(-1)?.[0].has, JSON.stringify(has)).toEqual(labels);
    }
    stop();
  });

  it('drops at once a pool that says it has no slots (it has stopped), and lists it again when it says it has some', async () => {
    const { repo, queue } = world();
    const { reports, stop } = hear(repo, queue);
    await settle();
    serving(queue, 'A');
    serving(queue, 'B');
    const cases: [unknown, string[]][] = [
      [0, ['B']],
      [2, ['A', 'B']],
      ['none', ['B']],
      [undefined, ['B']],
      [-1, ['B']],
      [1, ['A', 'B']],
    ];
    for (const [slots, pools] of cases) {
      serving(queue, 'A', { slots });
      expect(reports.at(-1)?.map((it) => it.pool), JSON.stringify(slots)).toEqual(pools);
    }
    stop();
  });

  it('drops a pool 1 ms after one lapse from its last message, each pool at its own lapse: the timer fires at the oldest pool lapse', async () => {
    const { repo, queue } = world();
    const { reports, stop } = hear(repo, queue);
    await settle();
    serving(queue, 'A');
    await vi.advanceTimersByTimeAsync(BEAT_MS);
    serving(queue, 'A');
    const lastA = Date.now();
    await vi.advanceTimersByTimeAsync(3_000);
    serving(queue, 'B');
    const lastB = Date.now();
    const pools = () => reports.at(-1)?.map((it) => it.pool);
    await vi.advanceTimersByTimeAsync(lastA + LAPSE_MS - Date.now());
    expect(pools()).toEqual(['A', 'B']);
    await vi.advanceTimersByTimeAsync(1);
    expect(pools()).toEqual(['B']);
    await vi.advanceTimersByTimeAsync(lastB + LAPSE_MS - Date.now());
    expect(pools()).toEqual(['B']);
    await vi.advanceTimersByTimeAsync(1);
    expect(reports.at(-1)).toEqual([]);
    stop();
  });

  it('reports only when the list changes', async () => {
    const { repo, queue } = world();
    const { reports, stop } = hear(repo, queue);
    await settle();
    for (let i = 0; i < 5; i++) {
      serving(queue, 'A');
      await vi.advanceTimersByTimeAsync(BEAT_MS);
    }
    expect(reports).toHaveLength(2);
    serving(queue, 'A', { busy: 2 });
    expect(reports).toHaveLength(3);
    stop();
  });

  it('stop() leaves no timer and no listener', async () => {
    const { repo, queue } = world();
    await settle();
    const timers = vi.getTimerCount();
    const listeners = queue.listenerCount('ephemeral-message');
    const { reports, stop } = hear(repo, queue);
    await settle();
    serving(queue, 'A');
    expect(vi.getTimerCount()).toBeGreaterThan(timers);
    stop();
    expect(vi.getTimerCount()).toBe(timers);
    expect(queue.listenerCount('ephemeral-message')).toBe(listeners);
    const count = reports.length;
    serving(queue, 'B');
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    expect(reports).toHaveLength(count);
  });
});

describe('messages', () => {
  it('listen passes each stamped message on once, by either route, and nothing unstamped; its stop removes both routes', async () => {
    const { queue } = world();
    const heard: unknown[] = [];
    const stop = listen(queue, (message) => heard.push(message));
    const local = new BroadcastChannel(LOCAL_MESSAGES_CHANNEL);
    const message = { type: 'x', from: 'someone', seq: 1 };
    queue.emit('ephemeral-message', { handle: queue, senderId: 's' as any, message });
    local.postMessage({ channel: queue.url, message });
    local.postMessage({ channel: 'automerge:elsewhere', message: { ...message, seq: 2 } });
    local.postMessage({ channel: queue.url, message: { ...message, seq: 3 } });
    await delivered(() => heard.length >= 2);
    queue.emit('ephemeral-message', { handle: queue, senderId: 's' as any, message: { type: 'unstamped' } });
    queue.emit('ephemeral-message', { handle: queue, senderId: 's' as any, message: { type: 'half', from: 'someone' } });
    expect(heard).toEqual([message, { ...message, seq: 3 }]);
    stop();
    local.postMessage({ channel: queue.url, message: { ...message, seq: 4 } });
    queue.emit('ephemeral-message', { handle: queue, senderId: 's' as any, message: { ...message, seq: 5 } });
    await delivered(() => false);
    expect(heard).toHaveLength(2);
    local.close();
  });

  it('send broadcasts on the document and posts on the local channel, as one stamped message', async () => {
    const { queue } = world();
    const local = new BroadcastChannel(LOCAL_MESSAGES_CHANNEL);
    const posted: any[] = [];
    local.onmessage = ({ data }) => posted.push(data);
    const broadcast = vi.spyOn(queue, 'broadcast');
    const stamp = stamper();
    const message = { type: 'x', ...stamp(queue.url) };
    send(queue, message);
    await delivered(() => posted.length > 0);
    expect(broadcast).toHaveBeenCalledWith(message);
    expect(posted).toEqual([{ channel: queue.url, message }]);
    local.close();
  });

  it('a stamper names its sender once and counts per channel from 0', () => {
    const stamp = stamper();
    const [a0, a1, b0] = [stamp('a'), stamp('a'), stamp('b')];
    expect([a0.seq, a1.seq, b0.seq]).toEqual([0, 1, 0]);
    expect(new Set([a0.from, a1.from, b0.from]).size).toBe(1);
    expect(stamper()('a').from).not.toBe(a0.from);
  });
});

describe('import URLs', () => {
  const ID = PKG.slice('automerge:'.length);

  it('inSamePackage keeps the heads of the module it is called from, and drops its origin and query', () => {
    const from = `https://site.example/automerge%3A${ID}%23${HEADS}/dist/assets/chunk.js?v=1`;
    expect(inSamePackage(from, 'dist/task.js')).toBe(`/automerge%3A${ID}%23${HEADS}/dist/task.js`);
    expect(inSamePackage(`https://site.example/automerge%3A${ID}/dist/x.js`, 'dist/task.js')).toBe(`/automerge%3A${ID}/dist/task.js`);
    expect(parseAutomergeImport(inSamePackage(from, 'dist/task.js')!)?.packageUrl).toBe(PKG);
  });

  it('inSamePackage is null from anything that is not a file in a package', () => {
    for (const from of [
      'data:text/javascript,export default 1',
      'file:///x/y.js',
      `https://site.example/automerge%3A${ID}`,
      `https://site.example/automerge%3A${ID}/`,
      'https://site.example/not-a-package/x.js',
      '',
    ]) {
      expect(inSamePackage(from, 'dist/task.js'), from).toBeNull();
    }
  });

  it('reads odd inputs as no package, without throwing', () => {
    for (const odd of [
      '',
      'automerge:' + ID,
      `automerge:${ID}/dist/x.js`,
      'https://site.example/%E0%A4%A/x.js',
      `https://site.example/automerge%3A${ID}%23/x.js`,
      `https://site.example/automerge%3Ashort/x.js`,
      `https://site.example/automerge%3A${ID}0OIl/x.js`,
      'blob:https://site.example/1234',
      'http://[::1',
    ]) {
      expect(parseAutomergeImport(odd), odd).toBeNull();
    }
  });
});

// A person's own queue

/**
 * A frame's tool-storage provider, as Patchwork's ToolStorageProvider answers
 * through patchwork-providers' `accept()`: on a `patchwork:subscribe` event
 * for `{ type: 'patchwork:tool-storage', toolId }` it stops the event, listens
 * on the event's port for `{ type: 'unsubscribe' }`, and later posts
 * `{ type: 'change', value: url }` there: the url the account names under
 * `toolStorage[toolId]`, or of a document it makes and links there first.
 */
function toolStorageProvider(target: EventTarget, repo: Repo, account: DocHandle<any>) {
  const asked: unknown[] = [];
  const onSubscribe = (event: Event) => {
    const { selector, port } = (event as CustomEvent).detail;
    if (selector?.type !== 'patchwork:tool-storage' || typeof selector.toolId !== 'string' || !selector.toolId) {
      return;
    }
    asked.push(selector);
    const toolId: string = selector.toolId;
    event.stopPropagation();
    let alive = true;
    port.onmessage = (message: MessageEvent) => {
      if (message.data?.type === 'unsubscribe' && alive) {
        alive = false;
        port.close();
      }
    };
    void Promise.resolve()
      .then(() => {
        const existing = account.doc().toolStorage?.[toolId];
        if (existing) {
          return existing;
        }
        const made = repo.create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
        account.change((doc: any) => {
          if (!doc.toolStorage) doc.toolStorage = {};
          if (!doc.toolStorage[toolId]) doc.toolStorage[toolId] = made.url;
        });
        return account.doc().toolStorage[toolId];
      })
      .then((url) => {
        if (alive && url) port.postMessage({ type: 'change', value: url });
      });
  };
  target.addEventListener('patchwork:subscribe', onSubscribe);
  return { asked, stop: () => target.removeEventListener('patchwork:subscribe', onSubscribe) };
}

/** Waits for a promise while letting fake time, the Repo's work and port messages (which come on the real event loop) go on. */
async function outcome<T>(promise: Promise<T>, advanceMs = 0): Promise<{ value?: T; error?: Error }> {
  let result: { value?: T; error?: Error } | undefined;
  promise.then(
    (value) => (result = { value }),
    (error) => (result = { error }),
  );
  if (advanceMs) {
    await vi.advanceTimersByTimeAsync(advanceMs);
  }
  for (let i = 0; i < 200 && !result; i++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (!result) {
    throw new Error('it never settled');
  }
  return result;
}

describe('ownQueue', () => {
  const g = globalThis as any;
  afterEach(() => {
    delete g.accountDocHandle;
    delete g.document;
  });

  /** A page: an account open on it, with its handle where the site puts it, and the element a tool was mounted on. */
  function page(account: object = {}) {
    const repo = newRepo();
    const accountHandle = repo.create<any>(account);
    g.accountDocHandle = accountHandle;
    const element = new EventTarget();
    return { repo, account: accountHandle, element };
  }
  const handleCount = (repo: Repo) => Object.keys(repo.handles).length;
  const changeCount = (handle: DocHandle<any>) => A.getAllChanges(handle.doc()).length;

  it('returns own when the storage names it and this Repo has its document, asking nobody and writing nothing', async () => {
    const { repo, account, element } = page();
    const queue = repo.create<any>({ '@patchwork': { type: QUEUE_DATATYPE_ID, draftContent: false }, title: OWN_QUEUE_TITLE, jobs: {} });
    const storage = repo.create<any>({ own: queue.url, [queue.url]: true });
    account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
    const provider = toolStorageProvider(element, repo, account);
    const heads = [A.getHeads(account.doc()), A.getHeads(storage.doc()), A.getHeads(queue.doc())];
    const handles = handleCount(repo);
    const started = Date.now();
    const got = await outcome(ownQueue(repo, element));
    expect(got.value).toBe(queue.url);
    expect(Date.now()).toBe(started);
    expect(provider.asked).toEqual([]);
    expect([A.getHeads(account.doc()), A.getHeads(storage.doc()), A.getHeads(queue.doc())]).toEqual(heads);
    expect(handleCount(repo)).toBe(handles);
  });

  it('an own queue made before queues said they are not draft content is marked so, once, and nothing else is written', async () => {
    const { repo, account, element } = page();
    const queue = repo.create<any>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: OWN_QUEUE_TITLE, jobs: {} });
    const storage = repo.create<any>({ own: queue.url, [queue.url]: true });
    account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
    toolStorageProvider(element, repo, account);
    const heads = [A.getHeads(account.doc()), A.getHeads(storage.doc())];
    const before = changeCount(queue);
    expect((await outcome(ownQueue(repo, element))).value).toBe(queue.url);
    expect(queue.doc()).toEqual({ '@patchwork': { type: QUEUE_DATATYPE_ID, draftContent: false }, title: OWN_QUEUE_TITLE, jobs: {} });
    expect(changeCount(queue)).toBe(before + 1);
    expect((await outcome(ownQueue(repo, element))).value).toBe(queue.url);
    expect(changeCount(queue)).toBe(before + 1);
    expect([A.getHeads(account.doc()), A.getHeads(storage.doc())]).toEqual(heads);
  });

  it("on an account with no storage: asks the provider once, makes one queue of the datatype's shape, and writes own and its url key, without the clock moving", async () => {
    const { repo, account, element } = page();
    const provider = toolStorageProvider(element, repo, account);
    const started = Date.now();
    const got = await outcome(ownQueue(repo, element));
    expect(got.error).toBeUndefined();
    expect(Date.now()).toBe(started);
    expect(provider.asked).toEqual([{ type: 'patchwork:tool-storage', toolId: TASKS_STORAGE_ID }]);
    const storageUrl = storageUrlOf(account.doc())!;
    const storage = await repo.find<any>(storageUrl as AutomergeUrl);
    expect(storage.doc()).toEqual({ '@patchwork': { type: 'patchwork:tool-storage' }, own: got.value, [got.value!]: true });
    expect(ownQueueOf(storage.doc())).toBe(got.value);
    expect(servedOf(storage.doc())).toEqual({ [got.value!]: true });
    const queue = await repo.find<any>(got.value as AutomergeUrl);
    expect(queue.doc()).toEqual({ '@patchwork': { type: QUEUE_DATATYPE_ID, draftContent: false }, title: OWN_QUEUE_TITLE, jobs: {} });
  });

  it('on a storage document with no own: one change writes the pointer and one url key, and nothing else', async () => {
    const { repo, account, element } = page();
    const storage = repo.create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
    account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
    const before = changeCount(storage);
    const own = (await outcome(ownQueue(repo, element))).value!;
    expect(changeCount(storage)).toBe(before + 1);
    expect(storage.doc()).toEqual({ '@patchwork': { type: 'patchwork:tool-storage' }, own, [own]: true });
  });

  it('is made once: asked again, it returns the same queue and makes and writes nothing', async () => {
    const { repo, account, element } = page();
    const provider = toolStorageProvider(element, repo, account);
    const first = (await outcome(ownQueue(repo, element))).value;
    const storage = await repo.find<any>(storageUrlOf(account.doc()) as AutomergeUrl);
    const heads = [A.getHeads(account.doc()), A.getHeads(storage.doc())];
    const handles = handleCount(repo);
    const again = (await outcome(ownQueue(repo, element))).value;
    expect(again).toBe(first);
    expect(provider.asked).toHaveLength(1);
    expect(handleCount(repo)).toBe(handles);
    expect([A.getHeads(account.doc()), A.getHeads(storage.doc())]).toEqual(heads);
  });

  it('a person who left their own queue gets it back from ownQueue unserved: their leaving stands', async () => {
    const { repo, account, element } = page();
    toolStorageProvider(element, repo, account);
    const own = (await outcome(ownQueue(repo, element))).value!;
    const storage = await repo.find<any>(storageUrlOf(account.doc()) as AutomergeUrl);
    storage.change((doc: any) => leaveTaskQueue(doc, own as AutomergeUrl));
    expect((await outcome(ownQueue(repo, element))).value).toBe(own);
    expect(servedOf(storage.doc())).toEqual({});
  });

  /**
   * Replicas of one account's task storage: the document the provider made,
   * with `start` written into it, then in each Repo under an actor id of the
   * test's choosing, so that a test can name which replica's write Automerge
   * ranks higher where two conflict. The first is in the page's Repo, where
   * the account is.
   */
  function replicas(actors: readonly string[], start: (doc: any) => void = () => {}) {
    const one = page();
    const first = one.repo.create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
    first.change(start);
    one.account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: first.url }));
    const repos = [one.repo, ...actors.slice(1).map(() => newRepo())];
    const storages = repos.map((repo, i) => (i === 0 ? first : replicate(repo, first)));
    storages.forEach((storage, i) => asActor(storage, actors[i]));
    return { one, repos, storages };
  }

  /** Every replica merges every other, so each has every change. */
  function mergeAll(...handles: DocHandle<any>[]) {
    for (const to of handles) {
      for (const from of handles) {
        if (to !== from) to.merge(from);
      }
    }
  }

  /** The queues of one's own made in `repo`. */
  const madeIn = (repo: Repo) =>
    Object.values(repo.handles)
      .filter((handle) => handle.isReady() && (handle.doc() as any)?.title === OWN_QUEUE_TITLE)
      .map((handle) => handle.url)
      .sort();

  /** Has `repo` merge `from` into `into` as it saves its next document: news that arrives while a making saves its queue. */
  function arrivesOnNextSave(repo: Repo, into: DocHandle<any>, from: DocHandle<any>[]) {
    const flush = repo.flush.bind(repo);
    let done = false;
    repo.flush = async (ids?: any[]) => {
      if (!done) {
        done = true;
        for (const other of from) into.merge(other);
      }
      return flush(ids);
    };
  }

  it('two calls at once on one Repo share one making: one queue made, one pointer', async () => {
    const { repo, account, element } = page();
    toolStorageProvider(element, repo, account);
    const [a, b] = await Promise.all([outcome(ownQueue(repo, element)), outcome(ownQueue(repo, element))]);
    expect(a.value).toMatch(/^automerge:/);
    expect(b.value).toBe(a.value);
    expect(madeIn(repo)).toEqual([a.value]);
    const storage = await repo.find<any>(storageUrlOf(account.doc()) as AutomergeUrl);
    expect(ownQueueOf(storage.doc())).toBe(a.value);
    expect(servedOf(storage.doc())).toEqual({ [a.value!]: true });
  });

  it("two copies of the client on one Repo at once: one pointer; the second copy's queue is named, served and asked by nothing", async () => {
    // @ts-expect-error a second instance of the module, as another build of the package is
    const other = (await import('./task-client.js?copy=2')) as typeof import('./task-client.js');
    expect(other.ownQueue).not.toBe(ownQueue);
    const { repo, account, element } = page();
    const storage = repo.create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
    account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
    const [a, b] = await Promise.all([outcome(ownQueue(repo, element)), outcome(other.ownQueue(repo, element))]);
    expect(b.value).toBe(a.value);
    const made = madeIn(repo);
    expect(made).toHaveLength(2);
    const unnamed = made.find((url) => url !== a.value)!;
    expect(storage.doc()).toEqual({ '@patchwork': { type: 'patchwork:tool-storage' }, own: a.value, [a.value!]: true });
    expect(Object.keys(storage.doc()).some((key) => key.includes(unnamed))).toBe(false);
  });

  for (const n of [2, 3]) {
    it(`${n} Repos that never met each make a queue; after the merge they agree on own, in every actor order, every queue made stays served`, async () => {
      const winners = new Set<number>();
      for (const actors of permutations(ACTORS.slice(0, n))) {
        const { one, repos, storages } = replicas(actors);
        const made: string[] = [];
        for (const repo of repos) {
          made.push((await outcome(ownQueue(repo, one.element))).value!);
        }
        expect(new Set(made).size).toBe(n);
        storages.forEach((storage, i) => {
          expect(ownQueueOf(storage.doc())).toBe(made[i]);
        });
        // the first two meet before the third
        mergeAll(storages[0], storages[1]);
        mergeAll(...storages);
        const own = ownQueueOf(storages[0].doc())!;
        expect(made).toContain(own);
        for (const storage of storages) {
          expect(ownQueueOf(storage.doc())).toBe(own);
          expect(getTaskQueues(storage.doc())).toEqual(Object.fromEntries(made.map((url) => [url, true])));
        }
        winners.add(made.indexOf(own));
        await vi.advanceTimersByTimeAsync(0);
      }
      // the actor orders reach every maker winning
      expect([...winners].sort()).toEqual([...Array(n).keys()]);
    });
  }

  it("own named, its document not here (made on another device, not yet arrived): ownQueue makes nothing and waits for it; once it arrives, own is given", async () => {
    const { repo, account, element } = page();
    const elsewhere = newRepo();
    const away = elsewhere.create<Queue>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: OWN_QUEUE_TITLE, jobs: {} } as any);
    const storage = repo.create<any>({ own: away.url, [away.url]: true });
    account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
    const heads = A.getHeads(storage.doc());
    let got: { value?: string; error?: Error } | undefined;
    ownQueue(repo, element).then((value) => (got = { value }), (error) => (got = { error }));
    await vi.advanceTimersByTimeAsync(2 * HERE_MS);
    expect(got).toBeUndefined();
    expect(madeIn(repo)).toEqual([]);
    expect(A.getHeads(storage.doc())).toEqual(heads);
    replicate(repo, away);
    await outcome(Promise.resolve(), 8_000);
    expect(got).toEqual({ value: away.url });
  });

  it('the storage document arriving late: ownQueue waits for it, then resolves with own', async () => {
    const { repo, account, element } = page();
    const elsewhere = newRepo();
    const queue = elsewhere.create<any>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: OWN_QUEUE_TITLE, jobs: {} });
    const storage = elsewhere.create<any>({ own: queue.url, [queue.url]: true });
    account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
    let got: { value?: string; error?: Error } | undefined;
    ownQueue(repo, element).then((value) => (got = { value }), (error) => (got = { error }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(got).toBeUndefined();
    replicate(repo, storage);
    replicate(repo, queue);
    await outcome(Promise.resolve(), 8_000);
    expect(got).toEqual({ value: queue.url });
  });

  it("a pointer that arrives while this call saves its new queue: it writes no pointer, returns the pointer's queue, and its own queue is named, served and asked by nothing", async () => {
    for (const actors of ACTOR_ORDERS) {
      const { one, repos, storages } = replicas(actors);
      const b = (await outcome(ownQueue(repos[1], one.element))).value!;
      replicate(one.repo, Object.values(repos[1].handles).find((handle) => handle.url === b)!);
      arrivesOnNextSave(one.repo, storages[0], [storages[1]]);
      // Automerge reports conflicts only where there are two or more
      const pointers = () => Object.keys(A.getConflicts(storages[0].doc(), 'own') ?? { one: storages[0].doc().own });
      const got = (await outcome(ownQueue(one.repo, one.element), HERE_MS)).value!;
      const a = madeIn(one.repo).find((url) => url !== b)!;
      expect(pointers()).toHaveLength(1);
      expect(ownQueueOf(storages[0].doc())).toBe(b);
      expect(got).toBe(b);
      expect(Object.keys(storages[0].doc()).some((key) => key.includes(a))).toBe(false);
    }
  });

  it('a leave of own on one replica at the same time as a making on one that never saw the pointer, in either actor order: one pointer after the merge, the leaving stands, and the queue the other made stays served', async () => {
    const outcomes = new Set<string>();
    for (const actors of ACTOR_ORDERS) {
      const { one, repos, storages } = replicas(actors);
      const a = (await outcome(ownQueue(repos[0], one.element))).value!;
      storages[0].change((doc: any) => leaveTaskQueue(doc, a as AutomergeUrl));
      const b = (await outcome(ownQueue(repos[1], one.element))).value!;
      mergeAll(...storages);
      const own = ownQueueOf(storages[0].doc());
      expect(ownQueueOf(storages[1].doc())).toBe(own);
      expect([a, b]).toContain(own);
      expect(getTaskQueues(storages[0].doc())).toEqual({ [b]: true });
      outcomes.add(own === a ? 'the left queue is own' : 'the new queue is own');
    }
    expect([...outcomes].sort()).toEqual(['the left queue is own', 'the new queue is own']);
  });

  it('with no provider to answer: rejects plainly after PROVIDER_WAIT_MS, and has written and made nothing', async () => {
    const { repo, account, element } = page();
    const heads = A.getHeads(account.doc());
    const handles = handleCount(repo);
    const early = ownQueue(repo, element);
    const before = await outcome(Promise.race([early, new Promise((resolve) => setTimeout(resolve, PROVIDER_WAIT_MS - 1, 'waiting'))]), PROVIDER_WAIT_MS - 1);
    expect(before.value).toBe('waiting');
    const got = await outcome(early, 1);
    expect(got.error?.message).toBe('This page has nowhere to keep your task queues, so nothing was changed.');
    expect(A.getHeads(account.doc())).toEqual(heads);
    expect(account.doc().toolStorage).toBeUndefined();
    expect(handleCount(repo)).toBe(handles);
  });

  it('a provider that answers something that is no url is no answer', async () => {
    const { repo, account, element } = page();
    element.addEventListener('patchwork:subscribe', (event) => {
      event.stopPropagation();
      (event as CustomEvent).detail.port.postMessage({ type: 'change', value: 42 });
    });
    const got = await outcome(ownQueue(repo, element), PROVIDER_WAIT_MS);
    expect(got.error?.message).toBe('This page has nowhere to keep your task queues, so nothing was changed.');
    expect(account.doc().toolStorage).toBeUndefined();
  });

  it('called from Node, with no account open and no element: rejects plainly and makes nothing', async () => {
    const repo = newRepo();
    const handles = handleCount(repo);
    for (const element of [undefined, new EventTarget()]) {
      const got = await outcome(ownQueue(repo, element));
      expect(got.error?.message).toBe('Task queues can only be kept from a Patchwork page with your account open.');
      expect((await outcome(tasksStorage(repo, element))).error?.message).toBe(got.error?.message);
    }
    expect(handleCount(repo)).toBe(handles);
  });

  it('with an account open that names no storage, no element and no page: rejects the same way, and writes nothing', async () => {
    const { repo, account } = page();
    const heads = A.getHeads(account.doc());
    const got = await outcome(ownQueue(repo, undefined));
    expect(got.error?.message).toBe('Task queues can only be kept from a Patchwork page with your account open.');
    expect(A.getHeads(account.doc())).toEqual(heads);
  });

  it("with no element, in a page: asks the page's first tool-storage provider, and with none there says the page has nowhere to keep them", async () => {
    const { repo, account } = page();
    const provider = new EventTarget();
    const asked = toolStorageProvider(provider, repo, account);
    const selectors: string[] = [];
    g.document = { querySelector: (selector: string) => (selectors.push(selector), provider) };
    const own = (await outcome(ownQueue(repo))).value!;
    expect(selectors).toEqual(['patchwork-view[component="patchwork-tool-storage-provider"]']);
    expect(asked.asked).toHaveLength(1);
    expect(ownQueueOf((await repo.find<any>(storageUrlOf(account.doc()) as AutomergeUrl)).doc())).toBe(own);
    // a page with no provider, on an account that names no storage yet
    const other = page();
    g.document = { querySelector: () => null };
    const got = await outcome(ownQueue(other.repo));
    expect(got.error?.message).toBe('This page has nowhere to keep your task queues, so nothing was changed.');
    expect(other.account.doc().toolStorage).toBeUndefined();
  });

  it('a queue it makes can be asked for work under the usual rules', async () => {
    const { repo, account, element } = page();
    toolStorageProvider(element, repo, account);
    const own = (await outcome(ownQueue(repo, element))).value as AutomergeUrl;
    const asked = (await outcome(ask(repo, own, { importUrl: CODE, key: 'k' }))).value!;
    const queue = await repo.find<Queue>(own);
    expect(queue.doc()!.jobs.k.taskUrl).toBe(asked.taskUrl);
  });

  it('a document of the older shape, with marks and a spare, reads correctly: marks are no queues, the spare is served, own is own, and nothing is written', async () => {
    const Q = 'automerge:2mv3rTpAcL5aUfYiQqb1RnQkQi3P';
    const R = 'automerge:3x7cLUJEpjP2EvgFz948PS6YhfhK';
    const old = { own: Q, [`own:${Q}`]: true, [`own:${R}`]: true, [Q]: true, [R]: true };
    expect(servedOf(old)).toEqual({ [Q]: true, [R]: true });
    expect(getTaskQueues(old)).toEqual({ [Q]: true, [R]: true });
    expect(ownQueueOf(old)).toBe(Q);
    expect(() => setServed({} as any, `own:${Q}`, true)).toThrow(/not a queue/);
    const { repo, account, element } = page();
    const queue = repo.create<any>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: OWN_QUEUE_TITLE, jobs: {} });
    const storage = repo.create<any>({ own: queue.url, [`own:${queue.url}`]: true, [`own:${R}`]: true, [queue.url]: true, [R]: true });
    account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
    const before = storage.doc();
    expect((await outcome(ownQueue(repo, element))).value).toBe(queue.url);
    expect(storage.doc()).toEqual(before);
  });
});

describe('the served queues on two replicas at once (helpers.ts writers on real documents)', () => {
  const Q1 = 'automerge:2mv3rTpAcL5aUfYiQqb1RnQkQi3P' as AutomergeUrl;
  const Q2 = 'automerge:3x7cLUJEpjP2EvgFz948PS6YhfhK' as AutomergeUrl;
  const Q0 = 'automerge:bstquQmZKqNMFBRgzm57aYAKFgX' as AutomergeUrl;
  const MADE = { '@patchwork': { type: 'patchwork:tool-storage' } };

  /**
   * The storage document as the provider made it, with `start` written in,
   * then changed by `a` on one replica and `b` on another, each under its
   * own actor, in both actor orders; merged both ways. Checks that both
   * replicas read the same, and gives what each order read.
   */
  function race(start: (doc: any) => void, a: (doc: any) => void, b: (doc: any) => void) {
    return ACTOR_ORDERS.map(([x, y]) => {
      const made = A.change(A.from<any>(structuredClone(MADE), ACTORS[2]), start);
      const one = A.change(A.clone(made, x), a);
      const other = A.change(A.clone(made, y), b);
      const oneMerged = A.merge(A.clone(one), other);
      const otherMerged = A.merge(A.clone(other), one);
      expect(servedOf(oneMerged)).toEqual(servedOf(otherMerged));
      expect(ownQueueOf(oneMerged)).toBe(ownQueueOf(otherMerged));
      return servedOf(oneMerged);
    });
  }

  it('two first joins of different queues at once: both served, in either order', () => {
    for (const served of race(() => {}, (d) => joinTaskQueue(d, Q1), (d) => joinTaskQueue(d, Q2))) {
      expect(served).toEqual({ [Q1]: true, [Q2]: true });
    }
  });

  it('two joins of different queues at once beside a served queue and a pointer: all stand', () => {
    for (const served of race(
      (d) => ((d.own = Q0), joinTaskQueue(d, Q0)),
      (d) => joinTaskQueue(d, Q1),
      (d) => joinTaskQueue(d, Q2),
    )) {
      expect(served).toEqual({ [Q0]: true, [Q1]: true, [Q2]: true });
    }
  });

  it('a join and a leave of different queues at once: both stand', () => {
    for (const served of race((d) => joinTaskQueue(d, Q0), (d) => joinTaskQueue(d, Q1), (d) => leaveTaskQueue(d, Q0))) {
      expect(served).toEqual({ [Q1]: true });
    }
  });

  it('a join and a leave of the same queue at once, where the leaver had served it unseen: the join wins, on both, in either order', () => {
    for (const served of race(
      () => {},
      (d) => (joinTaskQueue(d, Q1), leaveTaskQueue(d, Q1)),
      (d) => joinTaskQueue(d, Q1),
    )) {
      expect(served).toEqual({ [Q1]: true });
    }
  });

  it('a join and a leave of the same queue at once, where both saw it served: the join writes nothing, so the leave wins, on both, in either order', () => {
    for (const served of race(
      (d) => joinTaskQueue(d, Q1),
      (d) => joinTaskQueue(d, Q1),
      (d) => leaveTaskQueue(d, Q1),
    )) {
      expect(served).toEqual({});
    }
  });

  it('keys on a real document that are not queue urls are never read as served', () => {
    const doc = A.change(A.from<any>(structuredClone(MADE)), (d) => {
      d.own = Q0;
      d.served = { [Q2]: true };
      d.title = 'automerge:not a key that counts';
      joinTaskQueue(d, Q1);
    });
    expect(servedOf(doc)).toEqual({ [Q1]: true });
    expect(isOnTaskQueue(doc, Q0)).toBe(false);
    expect(isOnTaskQueue(doc, Q2)).toBe(false);
  });
});

// Finding a document that may not have arrived, one try at a time

describe('findWhenThere, each try', () => {
  /** A Repo whose finds answer as `answers` says, in turn: 'never', a handle, or an error. */
  function finds(...answers: ('never' | { late: number; value: any } | { value: any } | { error: string })[]) {
    let i = 0;
    const find = vi.fn(() => {
      const answer = answers[Math.min(i++, answers.length - 1)];
      if (answer === 'never') return new Promise<any>(() => {});
      if ('error' in answer) return Promise.reject(new Error(answer.error));
      if ('late' in answer) return new Promise<any>((resolve) => setTimeout(() => resolve(answer.value), answer.late));
      return Promise.resolve(answer.value);
    });
    return { find };
  }
  const handle = (doc: unknown) => ({ doc: () => doc });
  const watched = (promise: Promise<unknown>) => {
    const got: { value?: any; error?: Error } = {};
    promise.then(
      (value) => void (got.value = value),
      (error) => void (got.error = error),
    );
    return got;
  };

  it('gives up a find that never settles after `each`, and tries again after the wait', async () => {
    const repo = finds('never', { value: handle({ ok: true }) });
    const got = watched(findWhenThere(repo, 'u', { tries: 3, wait: 10, each: 100 }));
    await vi.advanceTimersByTimeAsync(99);
    expect(repo.find).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1 + 9);
    expect(repo.find).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(repo.find).toHaveBeenCalledTimes(2);
    await settle();
    expect(got.value?.doc()).toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is bounded: tries × each and the waits between, then it rejects with what the last try said, and leaves no timer', async () => {
    const repo = finds('never');
    const got = watched(findWhenThere(repo, 'u', { tries: 3, wait: 10, each: 100 }));
    await vi.advanceTimersByTimeAsync(3 * 100 + 10 + 20 - 1);
    expect(got).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(got.error?.message).toBe('u did not arrive in 100 ms');
    expect(repo.find).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a find that answers within its try is not waited on further, and leaves no timer', async () => {
    const repo = finds({ late: 50, value: handle({ ok: 1 }) });
    const got = watched(findWhenThere(repo, 'u', { tries: 3, each: 100 }));
    await vi.advanceTimersByTimeAsync(50);
    await settle();
    expect(got.value?.doc()).toEqual({ ok: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a find that answers after its try was given up changes nothing: the next try is what counts', async () => {
    const repo = finds({ late: 150, value: handle({ from: 'late' }) }, 'never', { value: handle({ from: 'third' }) });
    const got = watched(findWhenThere(repo, 'u', { tries: 3, wait: 100, each: 100 }));
    // the first try is given up at 100, its answer comes at 150 during the wait, the second try starts at 200 and is given up at 300
    await vi.advanceTimersByTimeAsync(299);
    expect(got).toEqual({});
    expect(repo.find).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1 + 200);
    await settle();
    expect(got.value?.doc()).toEqual({ from: 'third' });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('run with a signal', () => {
  const asking = (repo: Repo, queue: DocHandle<Queue>, signal: AbortSignal, key = 'k') => {
    const views: TaskView[] = [];
    const settled: { value?: unknown; error?: Error } = {};
    const promise = run(repo, queue.url, { importUrl: CODE, key }, (view) => views.push(view), signal).then(
      (value) => void (settled.value = value),
      (error: Error) => void (settled.error = error),
    );
    return { views, settled, promise };
  };
  const stopsOf = (task: DocHandle<Task>) => task.doc()!.runs.filter((r: any) => r.status === 'cancelled' && r.pool === undefined);

  it('aborted before it is called: rejects at once, and makes and lists nothing', async () => {
    const { repo, queue } = world();
    await settle();
    const handles = Object.keys(repo.handles).length;
    const heads = A.getHeads(queue.doc()!);
    const controller = new AbortController();
    controller.abort();
    const { settled, promise } = asking(repo, queue, controller.signal);
    await promise;
    expect(settled.error?.message).toBe('The task was cancelled');
    expect(Object.keys(repo.handles)).toHaveLength(handles);
    expect(A.getHeads(queue.doc()!)).toEqual(heads);
  });

  it('aborted while it asks, before the task is listed: the task it lists is stopped and delisted, and it rejects', async () => {
    const { repo, queue } = world();
    const controller = new AbortController();
    const { settled, promise } = asking(repo, queue, controller.signal);
    controller.abort();
    await settle();
    await promise;
    expect(settled.error?.message).toBe('The task was cancelled');
    expect(entryOf(queue, 'k')).toBeUndefined();
    const made = Object.values(repo.handles).filter((h: any) => h.doc()?.key === 'k') as DocHandle<Task>[];
    expect(made).toHaveLength(1);
    expect(stopsOf(made[0])).toHaveLength(1);
  });

  it('aborted after the task is listed: appends a stop, delists it, and rejects', async () => {
    const { repo, queue } = world();
    const controller = new AbortController();
    const { views, settled, promise } = asking(repo, queue, controller.signal);
    await settle();
    const task = await repo.find<Task>(entryOf(queue, 'k').taskUrl as AutomergeUrl);
    expect(settled).toEqual({});
    controller.abort();
    await settle();
    await promise;
    expect(settled.error?.message).toBe('The task was cancelled');
    expect(stopsOf(task)).toHaveLength(1);
    expect(entryOf(queue, 'k')).toBeUndefined();
    expect(views.at(-1)?.state).toBe('cancelled');
  });

  it('aborted while a pool runs it: the stop is appended, and it rejects once the pool records the run cancelled', async () => {
    const { repo, queue } = world();
    const controller = new AbortController();
    const { settled, promise } = asking(repo, queue, controller.signal);
    await settle();
    const task = await repo.find<Task>(entryOf(queue, 'k').taskUrl as AutomergeUrl);
    take(task, 'r');
    beat(task, 'r');
    await settle();
    controller.abort();
    await settle();
    expect(stopsOf(task)).toHaveLength(1);
    expect(settled).toEqual({});
    complete(task, 'r', 'cancelled');
    await settle();
    await promise;
    expect(settled.error?.message).toBe('The task was cancelled');
  });

  it('aborted after the task ended: nothing is written, and what it resolved to stands', async () => {
    const { repo, queue } = world();
    const controller = new AbortController();
    const { settled, promise } = asking(repo, queue, controller.signal);
    await settle();
    const task = await repo.find<Task>(entryOf(queue, 'k').taskUrl as AutomergeUrl);
    take(task, 'r');
    complete(task, 'r', 'succeeded', { result: 'done' });
    await settle();
    await promise;
    const heads = [A.getHeads(task.doc()!), A.getHeads(queue.doc()!)];
    controller.abort();
    await settle();
    expect(settled).toEqual({ value: 'done' });
    expect([A.getHeads(task.doc()!), A.getHeads(queue.doc()!)]).toEqual(heads);
  });
});

// Having work done from a page

describe('doWork', () => {
  const g = globalThis as any;
  /** The work every test here asks for: it hands its arguments to whatever the test put at globalThis.__work, which no test expects to be called. */
  const WORK = 'data:text/javascript,export default function (input, ctx) { return globalThis.__work(input, ctx, this); }';
  afterEach(() => {
    delete g.accountDocHandle;
    delete g.__work;
    delete g.localStorage;
    // a test's stand-in Web Locks (the host's, if any, are on the prototype)
    delete g.navigator?.locks;
  });

  type Setup = 'no account' | 'no storage' | 'no own queue' | 'an own queue';
  /** A page in one of the setups, with the person's own queue if it has one. */
  function page(setup: Setup) {
    const repo = newRepo();
    let queue: DocHandle<Queue> | undefined;
    if (setup !== 'no account') {
      const account = repo.create<any>({});
      g.accountDocHandle = account;
      if (setup !== 'no storage') {
        const storage = repo.create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
        account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
        if (setup !== 'no own queue') {
          queue = repo.create<Queue>({ '@patchwork': { type: QUEUE_DATATYPE_ID, draftContent: false }, title: OWN_QUEUE_TITLE, jobs: {} } as any);
          storage.change((doc: any) => {
            doc.own = queue!.url;
            doc[queue!.url] = true;
          });
        }
      }
    }
    return { repo, queue };
  }
  /** Every document a Repo has, and its heads: what a refused asking must leave as it was. */
  const everything = (repo: Repo) => Object.values(repo.handles).map((h: any) => [h.url, A.getHeads(h.doc())]);

  function doing(repo: Repo, request: { importUrl?: string; input?: unknown; key?: string; needs?: string[]; near?: string } = {}, signal?: AbortSignal) {
    const views: TaskView[] = [];
    const settled: { value?: unknown; error?: Error } = {};
    const promise = doWork(repo, { importUrl: WORK, input: { n: 1 }, key: 'k', ...request }, { onProgress: (view) => views.push(view), signal }).then(
      (value) => void (settled.value = value),
      (error: Error) => void (settled.error = error),
    );
    return { views, settled, promise };
  }
  /** Lets the Repo's work go on, moving fake time by `ms` first. */
  async function until(done: () => boolean, ms = 0) {
    if (ms) await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 400 && !done(); i++) {
      await vi.advanceTimersByTimeAsync(0);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** The person's own queue in `repo`, as the storage names it there now (made by doWork, for a page that had none). */
  function ownIn(repo: Repo): DocHandle<Queue> | undefined {
    const storageUrl = storageUrlOf(g.accountDocHandle?.doc());
    const storage = Object.values(repo.handles).find((handle) => handle.url === storageUrl);
    const own = storage ? ownQueueOf(storage.doc()) : null;
    return own ? (Object.values(repo.handles).find((handle) => handle.url === own) as DocHandle<Queue> | undefined) : undefined;
  }

  it("with `queue`: that queue is asked and not the person's own, which lists nothing; watchWork and stopWork with it follow and stop the work there", async () => {
    const { repo, queue: own } = page('an own queue');
    const shared = repo.create<Queue>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: 'Shared', jobs: {} } as any);
    await settle();
    g.__work = vi.fn();
    const views: TaskView[] = [];
    const settled: { value?: unknown; error?: Error } = {};
    const promise = doWork(repo, { importUrl: WORK, input: { n: 1 }, key: 'k' }, { queue: shared.url, onProgress: (view) => views.push(view) }).then(
      (value) => void (settled.value = value),
      (error: Error) => void (settled.error = error),
    );
    await until(() => !!shared.doc()!.jobs.k);
    expect(shared.doc()!.jobs.k).toBeDefined();
    expect(own!.doc()!.jobs).toEqual({});
    // followed there, and not on own
    const there: TaskView[] = [];
    const here: TaskView[] = [];
    const unwatchThere = watchWork(repo, 'k', (view) => there.push(view), { queue: shared.url });
    const unwatchHere = watchWork(repo, 'k', (view) => here.push(view));
    await until(() => there.length > 0 && here.length > 0);
    expect(there.at(-1)?.state).toBe('waiting');
    expect(here.at(-1)?.state).toBe('missing');
    // stopped there
    expect(await stopWork(repo, 'k')).toBe(false);
    expect(await stopWork(repo, 'k', { queue: shared.url })).toBe(true);
    await until(() => !!settled.error);
    expect(settled.error?.message).toBe(CANCELLED);
    expect(there.at(-1)?.state).toBe('cancelled');
    expect(g.__work).not.toHaveBeenCalled();
    unwatchThere();
    unwatchHere();
    await promise;
  });

  it('with `queue` and no account open: asks all the same, since nothing of the person\'s own is needed', async () => {
    const { repo } = page('no account');
    const shared = repo.create<Queue>({ title: 'Shared', jobs: {} } as any);
    const stop = new AbortController();
    const asked = doWork(repo, { importUrl: WORK, key: 'k' }, { queue: shared.url, signal: stop.signal }).catch((error: Error) => error);
    await until(() => !!shared.doc()!.jobs.k);
    expect(shared.doc()!.jobs.k).toBeDefined();
    stop.abort();
    expect(((await asked) as Error).message).toBe(CANCELLED);
  });

  it("joinQueue and leaveQueue: a queue is written into the person's task storage, served by every browser of theirs, and taken out again; own stays", async () => {
    const { repo, queue: own } = page('an own queue');
    const other = repo.create<Queue>({ title: 'Theirs', jobs: {} } as any);
    const storage = await repo.find<any>(storageUrlOf(g.accountDocHandle.doc()) as AutomergeUrl);
    await joinQueue(repo, other.url);
    expect(storage.doc()![other.url]).toBe(true);
    expect(storage.doc()![own!.url]).toBe(true);
    await joinQueue(repo, other.url);
    expect(storage.doc()![other.url]).toBe(true);
    await leaveQueue(repo, other.url);
    expect(Object.hasOwn(storage.doc()!, other.url)).toBe(false);
    expect(storage.doc()!.own).toBe(own!.url);
    await expect(joinQueue(repo, 'not a url')).rejects.toThrow(/not a queue's automerge: url/);
  });

  it('lend: holds a shared lock named for the queue until told to stop, so whichever page runs the pool can see what is lent; refuses what is no queue', async () => {
    // Web Locks as lend uses them, not the host's: Node has them only from 24.5.
    // A lock is granted a moment after it is asked, and held until what its
    // callback returned settles; any number may hold one name.
    const held: { name: string; mode: string }[] = [];
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (name: string, options: { mode?: string }, callback: () => unknown) => {
          const lock = { name, mode: options?.mode ?? 'exclusive' };
          return Promise.resolve()
            .then(() => (held.push(lock), callback()))
            .finally(() => void held.splice(held.indexOf(lock), 1));
        },
        query: async () => ({ held: held.map((lock) => ({ ...lock })), pending: [] }),
      },
    });
    const queueUrl = generateAutomergeUrl();
    const lentNow = async () => {
      const lent = (await navigator.locks.query()).held!.filter((lock) => lock.name?.startsWith(LEND_LOCK));
      // shared, so that several pages may lend to one queue at once
      expect(lent.map((lock) => lock.mode)).toEqual(lent.map(() => 'shared'));
      return lent.map((lock) => lock.name);
    };
    expect(await lentNow()).toEqual([]);
    const stop = lend(queueUrl);
    const again = lend(queueUrl);
    await until(() => false, 1);
    expect(await lentNow()).toEqual([`${LEND_LOCK}${queueUrl}`, `${LEND_LOCK}${queueUrl}`]);
    stop();
    stop();
    await until(() => false, 1);
    expect(await lentNow()).toEqual([`${LEND_LOCK}${queueUrl}`]);
    again();
    await until(() => false, 1);
    expect(await lentNow()).toEqual([]);
    expect(() => lend('https://example.invalid/queue')).toThrow(/not a queue's automerge: url/);
  });

  it('asks with the title it is given, for code that travels and for code that stays here alike', async () => {
    const { repo, queue } = page('an own queue');
    g.localStorage = { getItem: (key: string) => (key === POOL_ID_KEY ? 'this-browser' : null), setItem: () => {} };
    await settle();
    g.__work = vi.fn();
    const stop = new AbortController();
    const asked = [
      doWork(repo, { importUrl: WORK, key: 'travels', title: 'Count block 3 of 10' }, { signal: stop.signal }).catch((error: Error) => error),
      doWork(repo, { importUrl: 'http://localhost:5173/task.js', key: 'stays', title: 'Count block 4 of 10' }, { signal: stop.signal }).catch((error: Error) => error),
    ];
    await until(() => !!queue!.doc()!.jobs.travels && !!queue!.doc()!.jobs.stays);
    for (const [key, title] of [['travels', 'Count block 3 of 10'], ['stays', 'Count block 4 of 10']]) {
      const task = await repo.find<Task>(queue!.doc()!.jobs[key].taskUrl as AutomergeUrl);
      expect(task.doc()!.title, key).toBe(title);
    }
    stop.abort();
    for (const error of await Promise.all(asked)) {
      expect((error as Error).message).toBe(CANCELLED);
    }
    expect(g.__work).not.toHaveBeenCalled();
  });

  it('makeQueue: a queue of the given title that nothing serves and nothing names, which work can be asked of', async () => {
    const { repo } = page('an own queue');
    const storage = await repo.find<any>(storageUrlOf(g.accountDocHandle.doc()) as AutomergeUrl);
    const before = JSON.stringify(storage.doc());
    const url = await makeQueue(repo, 'Work on a sheet');
    const queue = await repo.find<any>(url as AutomergeUrl);
    expect(queue.doc()).toEqual({ '@patchwork': { type: QUEUE_DATATYPE_ID, draftContent: false }, title: 'Work on a sheet', jobs: {} });
    expect(JSON.stringify(storage.doc())).toBe(before);
    const asked = await ask(repo, url, { importUrl: 'data:text/javascript,export default () => 1', key: 'one' });
    expect(queue.doc()!.jobs.one.taskUrl).toBe(asked.taskUrl);
  });

  it('makeQueue with `for`: the queue names the document its work is for; one that is not a document\'s url is left out', async () => {
    const { repo } = page('an own queue');
    const sheet = repo.create<any>({ title: 'A sheet' });
    const url = await makeQueue(repo, 'Work on a sheet', { for: sheet.url });
    const queue = await repo.find<any>(url as AutomergeUrl);
    expect(queue.doc()).toEqual({ '@patchwork': { type: QUEUE_DATATYPE_ID, draftContent: false }, title: 'Work on a sheet', for: sheet.url, jobs: {} });
    expect(queueFor(queue.doc())).toBe(sheet.url);
    for (const bad of ['', 'https://example.invalid/sheet', `${sheet.url}#heads`, 'automerge:nope', 7, null]) {
      const plain = await repo.find<any>((await makeQueue(repo, 'Plain', { for: bad as never })) as AutomergeUrl);
      expect('for' in plain.doc(), String(bad)).toBe(false);
      expect(queueFor(plain.doc())).toBeNull();
    }
    // with no options, as before
    const before = await repo.find<any>((await makeQueue(repo, 'Old')) as AutomergeUrl);
    expect(Object.keys(before.doc()).sort()).toEqual(['@patchwork', 'jobs', 'title']);
  });

  it('makeQueueFor: a queue that names the document its work is for and keeps no title of its own; a url that is no document\'s makes nothing', async () => {
    const { repo } = page('an own queue');
    const sheet = repo.create<any>({ title: 'A sheet' });
    const url = await makeQueueFor(repo, sheet.url);
    const queue = await repo.find<any>(url as AutomergeUrl);
    expect(queue.doc()).toEqual({ '@patchwork': { type: QUEUE_DATATYPE_ID, draftContent: false }, for: sheet.url, jobs: {} });
    expect(queueFor(queue.doc())).toBe(sheet.url);
    // (where only the queue can be read, it is a task queue)
    expect(TaskQueueDatatype.getTitle(queue.doc())).toBe('Task Queue');
    const asked = await ask(repo, url, { importUrl: 'data:text/javascript,export default () => 1', key: 'one' });
    expect(queue.doc()!.jobs.one.taskUrl).toBe(asked.taskUrl);
    const create = vi.spyOn(repo, 'create');
    for (const bad of ['', 'https://example.invalid/sheet', `${sheet.url}#heads`, 'automerge:nope', 7, null, undefined]) {
      await expect(makeQueueFor(repo, bad as never), String(bad)).rejects.toThrow(/not a document's automerge: url/);
    }
    expect(create).not.toHaveBeenCalled();
    create.mockRestore();
  });

  it('queueFor: the document a queue is for, or null where it names none or something that is no document\'s url', () => {
    const doc = generateAutomergeUrl();
    expect(queueFor({ title: 'q', jobs: {}, for: doc })).toBe(doc);
    for (const queue of [{ title: 'q', jobs: {} }, { jobs: {}, for: 'a sheet' }, { jobs: {}, for: 7 }, { jobs: {}, for: `${doc}#heads` }, null, undefined, 'automerge:x']) {
      expect(queueFor(queue), JSON.stringify(queue)).toBeNull();
    }
  });

  it('markQueueFor: writes `for` on a queue that names no document, keeps one that does, and refuses a url that is no document\'s, writing nothing', async () => {
    const { repo } = page('an own queue');
    const first = repo.create<any>({ title: 'A sheet' });
    const second = repo.create<any>({ title: 'Another sheet' });
    // an old queue, made before queues could say it
    const old = repo.create<any>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: 'Work on a sheet', jobs: {} });
    await markQueueFor(repo, old.url, first.url);
    expect(queueFor(old.doc())).toBe(first.url);
    expect(old.doc()['@patchwork']).toEqual({ type: QUEUE_DATATYPE_ID, draftContent: false });
    await markQueueFor(repo, old.url, second.url);
    expect(queueFor(old.doc())).toBe(first.url);
    // one made with `for` keeps it
    const made = await repo.find<any>((await makeQueue(repo, 'Made', { for: first.url })) as AutomergeUrl);
    const madeHeads = A.getHeads(made.doc());
    await markQueueFor(repo, made.url, second.url);
    expect(queueFor(made.doc())).toBe(first.url);
    expect(A.getHeads(made.doc())).toEqual(madeHeads);
    // one that names its document but not yet that it is not draft content is told that alone
    const named = repo.create<any>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: 'Named', jobs: {}, for: first.url });
    await markQueueFor(repo, named.url, second.url);
    expect(named.doc()).toEqual({ '@patchwork': { type: QUEUE_DATATYPE_ID, draftContent: false }, title: 'Named', jobs: {}, for: first.url });
    // one that names something that is no document's url names none, and is written over
    const odd = repo.create<any>({ title: 'Odd', jobs: {}, for: 'a sheet' });
    await markQueueFor(repo, odd.url, second.url);
    expect(odd.doc().for).toBe(second.url);
    // refused before the queue is looked for
    const plain = repo.create<any>({ title: 'Plain', jobs: {} });
    const heads = A.getHeads(plain.doc());
    for (const bad of ['', 'https://example.invalid/sheet', `${first.url}#heads`, 7, undefined]) {
      await expect(markQueueFor(repo, plain.url, bad as never), String(bad)).rejects.toThrow(/not a document's automerge: url/);
    }
    expect(A.getHeads(plain.doc())).toEqual(heads);
    expect('for' in plain.doc()).toBe(false);
  });

  const REFUSED: [Setup, string][] = [
    ['no account', 'Task queues can only be kept from a Patchwork page with your account open.'],
    ['no storage', 'Task queues can only be kept from a Patchwork page with your account open.'],
  ];
  for (const [setup, sentence] of REFUSED) {
    it(`with ${setup}: no queue can be had, so it rejects at once with ownQueue's sentence; nothing is called, written or made`, async () => {
      const { repo } = page(setup);
      await settle();
      const before = everything(repo);
      g.__work = vi.fn();
      const started = Date.now();
      const { settled, views } = doing(repo);
      await until(() => 'error' in settled);
      expect(settled.error?.message).toBe(sentence);
      expect(Date.now()).toBe(started);
      expect(views).toEqual([]);
      expect(g.__work).not.toHaveBeenCalled();
      expect(everything(repo)).toEqual(before);
    });
  }

  it('with no own queue: asking makes it (one pointer, its mark and its url key) and lists the task in it, at once', async () => {
    const { repo } = page('no own queue');
    g.__work = vi.fn();
    const started = Date.now();
    const work = doing(repo);
    await until(() => !!ownIn(repo) && !!entryOf(ownIn(repo)!, 'k'));
    const own = ownIn(repo)!;
    const storage = Object.values(repo.handles).find((handle) => handle.url === storageUrlOf(g.accountDocHandle.doc()))!;
    expect(storage.doc()).toEqual({ '@patchwork': { type: 'patchwork:tool-storage' }, own: own.url, [own.url]: true });
    expect(Object.keys(own.doc()!.jobs)).toEqual(['k']);
    expect(Date.now()).toBe(started);
    expect(work.settled).toEqual({});
    expect(g.__work).not.toHaveBeenCalled();
  });

  it('asking puts the page in its pool: one pool view appended, inside the tool-storage provider, by the first of two asks at once; none when one is there', async () => {
    const appended: any[] = [];
    const provider = { append: (view: unknown) => appended.push(view) };
    const views: any[] = [];
    g.document = {
      body: { append: () => appended.push('body') },
      querySelector: (selector: string) =>
        selector === 'patchwork-view[component="task-pool-next"]' ? (views.find((view) => view.connected) ?? null) : selector.includes('patchwork-tool-storage-provider') ? provider : null,
      createElement: (tag: string) => {
        const view = { tag, attributes: {} as Record<string, string>, style: {} as Record<string, string>, connected: true, setAttribute(name: string, value: string) { this.attributes[name] = value; } };
        views.push(view);
        return view;
      },
    };
    try {
      const { repo, queue } = page('an own queue');
      g.__work = vi.fn();
      doing(repo, { key: 'one' });
      doing(repo, { key: 'two' });
      await until(() => !!entryOf(queue!, 'one') && !!entryOf(queue!, 'two'));
      expect(appended).toHaveLength(1);
      expect(appended[0]).toMatchObject({ tag: 'patchwork-view', attributes: { component: 'task-pool-next' }, style: { display: 'contents' } });
      doing(repo, { key: 'three' });
      await until(() => !!entryOf(queue!, 'three'));
      expect(appended).toHaveLength(1);
      // a view no longer connected does not count
      appended[0].connected = false;
      expect(joinPool()).toBe(true);
      expect(appended).toHaveLength(2);
    } finally {
      delete g.document;
    }
  });

  it("own named, its document not here: asking waits for it; once own's document is here, own is asked", async () => {
    const { repo } = page('no own queue');
    const elsewhere = newRepo();
    const away = elsewhere.create<Queue>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: OWN_QUEUE_TITLE, jobs: {} } as any);
    const storage = Object.values(repo.handles).find((handle) => handle.url === storageUrlOf(g.accountDocHandle.doc()))! as DocHandle<any>;
    storage.change((doc: any) => {
      doc.own = away.url;
      doc[away.url] = true;
    });
    g.__work = vi.fn();
    const first = doing(repo, { key: 'first' });
    await vi.advanceTimersByTimeAsync(2 * HERE_MS);
    expect(first.settled).toEqual({});
    const awayHere = replicate(repo, away);
    await until(() => !!entryOf(awayHere, 'first'), 8_000);
    expect(entryOf(awayHere, 'first')).toBeDefined();
    expect(first.settled).toEqual({});
    expect(g.__work).not.toHaveBeenCalled();
  });

  it('nothing is listened for: with no pool heard serving own, the task is listed at once, and waits there', async () => {
    const { repo, queue } = page('an own queue');
    g.__work = vi.fn();
    const started = Date.now();
    const { views } = doing(repo);
    await until(() => !!entryOf(queue!, 'k') && views.length > 0);
    expect(Date.now()).toBe(started);
    await vi.advanceTimersByTimeAsync(LAPSE_MS);
    expect(entryOf(queue!, 'k')).toBeDefined();
    expect(views.at(-1)?.state).toBe('waiting');
    expect(g.__work).not.toHaveBeenCalled();
  });

  it("aborted while it still looks for the queue (the list of the person's queues not here yet): rejects at once, and asks and calls nothing, then or later", async () => {
    const repo = newRepo();
    const account = repo.create<any>({ toolStorage: { [TASKS_STORAGE_ID]: generateAutomergeUrl() } });
    g.accountDocHandle = account;
    g.__work = vi.fn();
    const controller = new AbortController();
    const { settled } = doing(repo, {}, controller.signal);
    await settle();
    await vi.advanceTimersByTimeAsync(BEAT_MS);
    expect(settled).toEqual({});
    const stoppedAt = Date.now();
    controller.abort();
    await until(() => 'error' in settled);
    expect(settled.error?.message).toBe('The task was cancelled');
    expect(Date.now()).toBe(stoppedAt);
    await until(() => false, 60_000);
    expect(Object.values(repo.handles).filter((handle: any) => handle.doc()?.jobs || handle.doc()?.runs)).toEqual([]);
    expect(g.__work).not.toHaveBeenCalled();
  });

  it("the list of the person's queues never comes: it rejects, once ownQueue gives up, with ownQueue's sentence, having asked and called nothing", async () => {
    const repo = newRepo();
    g.accountDocHandle = repo.create<any>({ toolStorage: { [TASKS_STORAGE_ID]: generateAutomergeUrl() } });
    g.__work = vi.fn();
    const { settled } = doing(repo);
    for (let i = 0; i < 40 && !('error' in settled); i++) await until(() => 'error' in settled, 5_000);
    expect(settled.error?.message).toBe('The list of your task queues could not be found, so nothing was changed.');
    expect(g.__work).not.toHaveBeenCalled();
  });

  it('a signal aborted before it is called, with an own queue: rejects, and asks nothing', async () => {
    const { repo, queue } = page('an own queue');
    g.__work = vi.fn();
    const controller = new AbortController();
    controller.abort();
    const { settled } = doing(repo, {}, controller.signal);
    await until(() => 'error' in settled);
    expect(settled.error?.message).toBe('The task was cancelled');
    expect(queue!.doc()!.jobs).toEqual({});
    expect(g.__work).not.toHaveBeenCalled();
  });

  /** An own queue, and work asked of it. */
  async function asked(signal?: AbortSignal) {
    const { repo, queue } = page('an own queue');
    g.__work = vi.fn();
    const doingIt = doing(repo, {}, signal);
    await until(() => !!entryOf(queue!, 'k'));
    return { repo, queue: queue!, ...doingIt };
  }

  it('with an own queue: lists a task under the key with the import url and input, and calls nothing here', async () => {
    const { repo, queue, views } = await asked();
    const task = await repo.find<Task>(entryOf(queue, 'k').taskUrl as AutomergeUrl);
    expect(task.doc()).toEqual({ '@patchwork': { type: TASK_DATATYPE_ID, draftContent: false }, importUrl: WORK, input: { n: 1 }, key: 'k', runs: [] });
    expect(g.__work).not.toHaveBeenCalled();
    await settle();
    expect(views.at(-1)).toMatchObject({ state: 'waiting', taskUrl: task.url });
  });

  it("asked: the result of the task's ending run resolves it", async () => {
    const { repo, queue, settled, views } = await asked();
    const task = await repo.find<Task>(entryOf(queue, 'k').taskUrl as AutomergeUrl);
    take(task, 'r');
    beat(task, 'r', { progress: 'half', logs: [line('going')] });
    await settle();
    expect(views.at(-1)).toMatchObject({ state: 'running', progress: 'half' });
    complete(task, 'r', 'succeeded', { result: { n: 2 } });
    await until(() => 'value' in settled);
    expect(settled).toEqual({ value: { n: 2 } });
    expect(views.at(-1)?.state).toBe('succeeded');
  });

  it("asked: the task's failing run rejects it with its error", async () => {
    const { repo, queue, settled } = await asked();
    const task = await repo.find<Task>(entryOf(queue, 'k').taskUrl as AutomergeUrl);
    take(task, 'r');
    complete(task, 'r', 'failed', { logs: [line('boom')] });
    await until(() => 'error' in settled);
    expect(settled.error?.message).toBe('boom');
  });

  it('asked: aborting the signal appends a stop to the task and rejects', async () => {
    const controller = new AbortController();
    const { repo, queue, settled } = await asked(controller.signal);
    const task = await repo.find<Task>(entryOf(queue, 'k').taskUrl as AutomergeUrl);
    controller.abort();
    await until(() => 'error' in settled);
    expect(settled.error?.message).toBe('The task was cancelled');
    expect(task.doc()!.runs).toEqual([expect.objectContaining({ status: 'cancelled' })]);
    expect(entryOf(queue, 'k')).toBeUndefined();
  });

  it('code in a package kept in automerge travels: it is asked of the own queue with its package and no need added', async () => {
    const { repo, queue } = await asked();
    doing(repo, { importUrl: codeIn(PKG), key: 'packaged' });
    await until(() => !!entryOf(queue, 'packaged'));
    expect(entryOf(queue, 'packaged').needs).toEqual([]);
    expect(g.__work).not.toHaveBeenCalled();
  });

  describe('code that cannot travel', () => {
    const storage = (items: Record<string, string>) => ({
      items,
      getItem: (key: string) => items[key] ?? null,
      setItem: (key: string, value: string) => void (items[key] = String(value)),
    });
    const dir = mkdtempSync(join(tmpdir(), 'task-client-'));
    const URLS = ['http://localhost:5173/src/task.js', pathToFileURL(join(dir, 'task.mjs')).href];

    for (const importUrl of URLS) {
      it(`at ${importUrl.split(':')[0]}: is asked of the own queue with the need pool:<this browser's pool id>, near it, and is not called here`, async () => {
        g.localStorage = storage({ [POOL_ID_KEY]: 'this-browser' });
        const { repo, queue } = page('an own queue');
        g.__work = vi.fn();
        doing(repo, { importUrl, key: 'dev', needs: ['unix'] });
        await until(() => !!entryOf(queue!, 'dev'));
        const task = await repo.find<Task>(entryOf(queue!, 'dev').taskUrl as AutomergeUrl);
        expect(task.doc()).toMatchObject({ importUrl, needs: ['unix', 'pool:this-browser'] });
        expect(entryOf(queue!, 'dev')).toMatchObject({ needs: ['unix', 'pool:this-browser'], near: 'this-browser' });
        expect(g.__work).not.toHaveBeenCalled();
      });
    }

    it("where no pool has started here yet: the page makes the pool's id under the key the pool's host keeps it under, and asks with it", async () => {
      const items: Record<string, string> = {};
      g.localStorage = storage(items);
      const { repo, queue } = page('an own queue');
      doing(repo, { importUrl: URLS[0], key: 'dev' });
      await until(() => !!entryOf(queue!, 'dev'));
      expect(items[POOL_ID_KEY]).toMatch(/^[0-9a-f-]{36}$/);
      expect(entryOf(queue!, 'dev')).toMatchObject({ needs: [`pool:${items[POOL_ID_KEY]}`], near: items[POOL_ID_KEY] });
    });

    it('the need is not written twice when the tool gave it', async () => {
      g.localStorage = storage({ [POOL_ID_KEY]: 'this-browser' });
      const { repo, queue } = page('an own queue');
      doing(repo, { importUrl: URLS[0], key: 'dev', needs: ['pool:this-browser'] });
      await until(() => !!entryOf(queue!, 'dev'));
      expect(entryOf(queue!, 'dev').needs).toEqual(['pool:this-browser']);
    });

    it("where this browser cannot keep a pool id (no localStorage, or one that refuses): rejects with a sentence saying why, and writes nothing", async () => {
      // With no localStorage it rejects before looking for the queue. One that
      // refuses is found out only as the id is made, once the queue is had (so
      // where there was no own queue, own is made first, as any asking makes it).
      const cases = [
        [undefined, 'no own queue'],
        [{ getItem: () => null, setItem: () => { throw new Error('blocked'); } }, 'an own queue'],
      ] as const;
      for (const [local, setup] of cases) {
        g.localStorage = local;
        const { repo } = page(setup);
        await settle();
        const before = everything(repo);
        const work = doing(repo, { importUrl: URLS[0], key: 'dev' });
        await until(() => 'error' in work.settled);
        expect(work.settled.error?.message).toBe("This work's code is only on this machine (http url), and this browser keeps no id for its pool, so no pool can be asked to run it.");
        expect(everything(repo)).toEqual(before);
      }
    });
  });

  it('with needs: they are written on the task and its entry as asked, and the task waits for a pool that has them', async () => {
    for (const needs of [['unix'], ['node', 'unix'], ['pool:P'], ['browser']]) {
      const { repo, queue } = page('an own queue');
      g.__work = vi.fn();
      const work = doing(repo, { needs });
      await until(() => !!entryOf(queue!, 'k') && work.views.length > 0);
      const task = await repo.find<Task>(entryOf(queue!, 'k').taskUrl as AutomergeUrl);
      expect(task.doc()!.needs).toEqual(needs);
      expect(entryOf(queue!, 'k').needs).toEqual(needs);
      expect(work.views.at(-1)?.state).toBe('waiting');
      expect(g.__work).not.toHaveBeenCalled();
    }
  });

  it('needs that are not a list of labels, a key that cannot be one, and an atOnce below 1, are refused before anything is written', async () => {
    const { repo } = page('no own queue');
    await settle();
    const before = everything(repo);
    for (const request of [{ needs: 'unix' }, { needs: [''] }, { needs: [7] }, { key: '__proto__' }, { atOnce: 0 }]) {
      const work = doing(repo, request as never);
      await until(() => 'error' in work.settled);
      expect(work.settled.error, JSON.stringify(request)).toBeInstanceOf(Error);
    }
    expect(everything(repo)).toEqual(before);
  });

  describe('near', () => {
    const storage = (items: Record<string, string>) => ({ getItem: (key: string) => items[key] ?? null });

    it("is this browser's pool id, read from where the pool's host keeps it, when the page can read one", async () => {
      g.localStorage = storage({ [POOL_ID_KEY]: 'this-browser' });
      const { queue } = await asked();
      expect(entryOf(queue, 'k').near).toBe('this-browser');
    });

    it('is left out where the page has no pool id, or cannot read localStorage', async () => {
      g.localStorage = storage({});
      const first = await asked();
      expect('near' in entryOf(first.queue, 'k')).toBe(false);
      // the Repo reads localStorage too; only the pool's key is refused, as blocked site data would refuse the page's own read
      g.localStorage = {
        getItem: (key: string) => {
          if (key === POOL_ID_KEY) {
            throw new Error('blocked');
          }
          return null;
        },
      };
      const second = await asked();
      expect('near' in entryOf(second.queue, 'k')).toBe(false);
    });

    it('is the one the tool gave, when it gave one', async () => {
      g.localStorage = storage({ [POOL_ID_KEY]: 'this-browser' });
      const { repo, queue } = page('an own queue');
      g.__work = vi.fn();
      doing(repo, { near: 'that-machine' });
      await until(() => !!entryOf(queue!, 'k'));
      expect(entryOf(queue!, 'k').near).toBe('that-machine');
    });
  });

  it('asked: asking twice under one key while its task is wanted is one task, and both resolve with its result', async () => {
    const { repo, queue, settled } = await asked();
    const again = doing(repo);
    await settle();
    const tasks = Object.values(repo.handles).filter((h: any) => h.doc()?.key === 'k');
    expect(tasks).toHaveLength(1);
    const task = tasks[0] as DocHandle<Task>;
    expect(entryOf(queue, 'k').taskUrl).toBe(task.url);
    take(task, 'r');
    complete(task, 'r', 'succeeded', { result: 'once' });
    await until(() => 'value' in settled && 'value' in again.settled);
    expect([settled.value, again.settled.value]).toEqual(['once', 'once']);
  });
});

// A page's view of the person's own work

/** A page whose person has got as far as `setup` towards a queue of their own. */
type Setup = 'no account' | 'no storage' | 'storage without own' | 'an own queue';
function person(setup: Setup) {
  const g = globalThis as any;
  const repo = newRepo();
  let account: DocHandle<any> | undefined;
  let storage: DocHandle<any> | undefined;
  let queue: DocHandle<Queue> | undefined;
  if (setup !== 'no account') {
    account = repo.create<any>({});
    g.accountDocHandle = account;
    if (setup !== 'no storage') {
      storage = repo.create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
      account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage!.url }));
      if (setup === 'an own queue') {
        queue = repo.create<Queue>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: OWN_QUEUE_TITLE, jobs: {} } as any);
        storage.change((doc: any) => {
          doc.own = queue!.url;
          doc[queue!.url] = true;
        });
      }
    }
  }
  return { repo, account, storage, queue };
}

/** What ownQueue and the frame's tool-storage provider write the first time, done by hand on an account with no storage yet. */
function makeOwnQueue(repo: Repo, account: DocHandle<any>) {
  const storage = repo.create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
  account.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
  const queue = repo.create<Queue>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: OWN_QUEUE_TITLE, jobs: {} } as any);
  storage.change((doc: any) => {
    doc.own = queue.url;
    doc[queue.url] = true;
  });
  return { storage, queue };
}

/** A watchWork that keeps every view it is given. */
function followWork(repo: Repo, key = 'k') {
  const views: TaskView[] = [];
  const stop = watchWork(repo, key, (view) => views.push(view));
  return {
    views,
    stop,
    get last() {
      return views.at(-1)!;
    },
    states: () => views.map((view) => view.state),
  };
}

const MISSING: TaskView = { key: 'k', state: 'missing', taskUrl: null, importUrl: null, title: null, input: undefined, progress: null, logs: [], result: undefined, error: null, runs: [] };

describe('watchWork', () => {
  afterEach(() => {
    delete (globalThis as any).accountDocHandle;
  });

  for (const setup of ['no account', 'no storage', 'storage without own'] as const) {
    it(`with ${setup}: reports missing, once, without the clock moving`, async () => {
      const { repo } = person(setup);
      const started = Date.now();
      const work = followWork(repo);
      await settle();
      expect(work.views).toEqual([MISSING]);
      expect(Date.now()).toBe(started);
      await vi.advanceTimersByTimeAsync(LAPSE_MS * 3);
      expect(work.views).toHaveLength(1);
      work.stop();
    });
  }

  it("is watch's own view of the key on the own queue: missing when the key names nothing there", async () => {
    const { repo, queue } = person('an own queue');
    const work = followWork(repo);
    const watched = follow(repo, queue!.url, 'k');
    await settle();
    expect(work.views).toEqual([MISSING]);
    expect(work.last).toStrictEqual(watched.last);
    work.stop();
    watched.stop();
  });

  it('with a waiting task under the key: waiting, with its task', async () => {
    const { repo, queue } = person('an own queue');
    const task = listed(repo, queue!, 'k');
    const work = followWork(repo);
    await settle();
    expect(work.last).toMatchObject({ state: 'waiting', taskUrl: task.url, importUrl: CODE });
    work.stop();
  });

  it("with a running task, heard: running, with its pool's progress, and stalled when its beats stop for the lapse", async () => {
    const { repo, queue } = person('an own queue');
    const task = listed(repo, queue!, 'k', [opened('r')]);
    const work = followWork(repo);
    await settle();
    beat(task, 'r', { progress: 'half' });
    await settle();
    expect(work.last).toMatchObject({ state: 'running', progress: 'half', taskUrl: task.url });
    await vi.advanceTimersByTimeAsync(LAPSE_MS + 1);
    expect(work.last.state).toBe('stalled');
    work.stop();
  });

  it('with a task that has ended: its ending and result', async () => {
    const { repo, queue } = person('an own queue');
    const task = listed(repo, queue!, 'k', [closed('r', 'succeeded')]);
    const work = followWork(repo);
    await settle();
    expect(work.last).toMatchObject({ state: 'succeeded', result: 'done', taskUrl: task.url });
    work.stop();
  });

  it('the person makes their queue while it is watched (storage and all): it reports the work then asked of it', async () => {
    const { repo, account } = person('no storage');
    const work = followWork(repo);
    await settle();
    expect(work.states()).toEqual(['missing']);
    const { queue } = makeOwnQueue(repo, account!);
    await settle();
    expect(work.states()).toEqual(['missing']);
    const { taskUrl } = await ask(repo, queue.url, { importUrl: CODE, key: 'k' });
    await settle();
    expect(work.last).toMatchObject({ state: 'waiting', taskUrl });
    work.stop();
  });

  it('own moving to another queue: what the first said is withdrawn at once, the second is followed, and nothing of the first is heard or held after', async () => {
    const { repo, storage, queue: first } = person('an own queue');
    const firstTask = listed(repo, first!, 'k', [opened('r1')]);
    const second = repo.create<Queue>({ title: 'q2', jobs: {} });
    const secondTask = listed(repo, second, 'k', [opened('r2')]);
    await settle();
    const held = () => [first!.listenerCount('change'), firstTask.listenerCount('change'), firstTask.listenerCount('ephemeral-message')];
    const before = held();
    const work = followWork(repo);
    await settle();
    beat(firstTask, 'r1', { progress: 'first' });
    await settle();
    expect(work.last).toMatchObject({ state: 'running', taskUrl: firstTask.url, progress: 'first' });
    expect(held()).toEqual(before.map((n) => n + 1));

    storage!.change((doc: any) => (doc.own = second.url));
    expect(work.last).toEqual(MISSING);
    await settle();
    beat(secondTask, 'r2', { progress: 'second' });
    await settle();
    expect(work.last).toMatchObject({ state: 'running', taskUrl: secondTask.url, progress: 'second' });
    expect(held()).toEqual(before);

    const seen = work.views.length;
    beat(firstTask, 'r1', { progress: 'stale' });
    complete(firstTask, 'r1', 'failed');
    first!.change((doc) => delistTask(doc, 'k', firstTask.url));
    await settle();
    expect(work.views.length).toBe(seen);
    work.stop();
  });

  it("the queue's document never arriving: missing at the lapse, once; it goes on looking, and reports the work when the document comes", async () => {
    const { repo, storage } = person('storage without own');
    // the queue and its task exist on another machine only
    const elsewhere = newRepo();
    const queue = elsewhere.create<Queue>({ title: 'q', jobs: {} });
    const task = listed(elsewhere, queue, 'k');
    storage!.change((doc: any) => (doc.own = queue.url));
    await settle();
    const work = followWork(repo);
    await settle();
    await vi.advanceTimersByTimeAsync(LAPSE_MS - 1);
    expect(work.views).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(work.views).toEqual([MISSING]);
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 3);
    expect(work.views).toEqual([MISSING]);
    replicate(repo, task);
    replicate(repo, queue);
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(work.last).toMatchObject({ state: 'waiting', taskUrl: task.url });
    expect(work.states().filter((state) => state === 'missing')).toHaveLength(1);
    expect(work.states()[0]).toBe('missing');
    work.stop();
  });

  it('a storage document that cannot be had is the same: missing at the lapse, once, and followed when it comes', async () => {
    const { repo, account } = person('no storage');
    const elsewhere = newRepo();
    const storage = elsewhere.create<any>({});
    const queue = elsewhere.create<Queue>({ title: 'q', jobs: {} });
    const task = listed(elsewhere, queue, 'k');
    storage.change((doc: any) => (doc.own = queue.url));
    account!.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
    const work = followWork(repo);
    await settle();
    await vi.advanceTimersByTimeAsync(LAPSE_MS - 1);
    expect(work.views).toEqual([]);
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    expect(work.views).toEqual([MISSING]);
    for (const handle of [storage, queue, task] as DocHandle<any>[]) replicate(repo, handle);
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(work.states()[0]).toBe('missing');
    expect(new Set(work.states().slice(1))).toEqual(new Set(['waiting']));
    work.stop();
  });

  it('stop() leaves no timer and no listener: on the account, the storage, the queue, the task, or the local channel', async () => {
    const { repo, account, storage, queue } = person('an own queue');
    const task = listed(repo, queue!, 'k', [opened('r')]);
    await settle();
    const timers = vi.getTimerCount();
    const count = () => [account!.listenerCount('change'), storage!.listenerCount('change'), queue!.listenerCount('change'), task.listenerCount('change'), task.listenerCount('ephemeral-message')];
    const before = count();
    const work = followWork(repo);
    await settle();
    expect(count()).toEqual(before.map((n) => n + 1));
    expect(vi.getTimerCount()).toBeGreaterThan(timers);
    work.stop();
    expect(count()).toEqual(before);
    expect(vi.getTimerCount()).toBe(timers);
    const seen = work.views.length;
    const local = new BroadcastChannel(LOCAL_MESSAGES_CHANNEL);
    local.postMessage({ channel: task.url, message: { type: 'task progress', run: 'r', progress: 'after', from: 'neighbour', seq: 1 } });
    beat(task, 'r');
    complete(task, 'r', 'succeeded');
    storage!.change((doc: any) => delete doc.own);
    await delivered(() => false);
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 3);
    expect(work.views.length).toBe(seen);
    local.close();
  });

  it('stop() while it is still looking (a queue that has not come, its lapse and its retry pending) leaves no timer either, and reports nothing after', async () => {
    const { repo, storage } = person('storage without own');
    storage!.change((doc: any) => (doc.own = generateAutomergeUrl()));
    await settle();
    const timers = vi.getTimerCount();
    const work = followWork(repo);
    await settle();
    expect(vi.getTimerCount()).toBeGreaterThan(timers);
    work.stop();
    expect(vi.getTimerCount()).toBe(timers);
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    expect(work.views).toEqual([]);
  });

  it('own set later on a storage it already has: missing at once, then the work under the key on the queue it names', async () => {
    const { repo, storage } = person('storage without own');
    const queue = repo.create<Queue>({ title: 'q', jobs: {} });
    const task = listed(repo, queue, 'k');
    const work = followWork(repo);
    await settle();
    expect(work.views).toEqual([MISSING]);
    storage!.change((doc: any) => (doc.own = queue.url));
    await settle();
    // watch says the same view again once it has the task's document as well as the queue's
    expect([...new Set(work.states())]).toEqual(['missing', 'waiting']);
    expect(work.last.taskUrl).toBe(task.url);
    work.stop();
  });

  it('own taken out of the storage: missing at once, the queue is let go, and its work is heard no more', async () => {
    const { repo, storage, queue } = person('an own queue');
    const task = listed(repo, queue!, 'k', [opened('r')]);
    await settle();
    const held = () => [queue!.listenerCount('change'), task.listenerCount('change'), task.listenerCount('ephemeral-message')];
    const before = held();
    const work = followWork(repo);
    await settle();
    expect(work.last).toMatchObject({ state: 'running', taskUrl: task.url });
    storage!.change((doc: any) => delete doc.own);
    expect(work.last).toEqual(MISSING);
    expect(held()).toEqual(before);
    const seen = work.views.length;
    beat(task, 'r', { progress: 'after' });
    complete(task, 'r', 'succeeded');
    await settle();
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    expect(work.views).toHaveLength(seen);
    work.stop();
  });

  it("the account's storage pointer moving to another storage: what the first said is withdrawn at once, the other's queue is followed, and nothing is held on the first", async () => {
    const { repo, account, storage: first, queue: firstQueue } = person('an own queue');
    const firstTask = listed(repo, firstQueue!, 'k');
    const second = repo.create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
    const secondQueue = repo.create<Queue>({ title: 'q2', jobs: {} });
    const secondTask = listed(repo, secondQueue, 'k', [opened('r2')]);
    second.change((doc: any) => (doc.own = secondQueue.url));
    await settle();
    const held = () => [first!.listenerCount('change'), firstQueue!.listenerCount('change'), firstTask.listenerCount('change')];
    const before = held();
    const work = followWork(repo);
    await settle();
    expect(work.last).toMatchObject({ state: 'waiting', taskUrl: firstTask.url });
    account!.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: second.url }));
    expect(work.last).toEqual(MISSING);
    expect(held()).toEqual(before);
    await settle();
    beat(secondTask, 'r2', { progress: 'second' });
    await settle();
    expect(work.last).toMatchObject({ state: 'running', taskUrl: secondTask.url, progress: 'second' });
    const seen = work.views.length;
    first!.change((doc: any) => (doc.own = generateAutomergeUrl()));
    firstQueue!.change((doc) => delistTask(doc, 'k', firstTask.url));
    await settle();
    expect(work.views).toHaveLength(seen);
    work.stop();
  });

  it("own moving before the first queue's document has come: the queue it names now is followed, and the first arriving later is not heard, nor is a lapse reported", async () => {
    const { repo, storage } = person('storage without own');
    const elsewhere = newRepo();
    const away = elsewhere.create<Queue>({ title: 'away', jobs: {} });
    const awayTask = listed(elsewhere, away, 'k', [closed('r', 'failed')]);
    storage!.change((doc: any) => (doc.own = away.url));
    const here = repo.create<Queue>({ title: 'here', jobs: {} });
    const hereTask = listed(repo, here, 'k');
    await settle();
    const work = followWork(repo);
    await settle();
    expect(work.views).toEqual([]);
    storage!.change((doc: any) => (doc.own = here.url));
    await settle();
    expect(work.views.length).toBeGreaterThan(0);
    for (const view of work.views) expect(view).toMatchObject({ state: 'waiting', taskUrl: hereTask.url });
    const seen = work.views.length;
    replicate(repo, awayTask);
    replicate(repo, away);
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    await settle();
    expect(work.views).toHaveLength(seen);
    work.stop();
  });

  it('stop() before the storage document has come: no timer, nothing reported, and its coming later changes nothing', async () => {
    const { repo, account } = person('no storage');
    const elsewhere = newRepo();
    const storage = elsewhere.create<any>({});
    account!.change((doc: any) => (doc.toolStorage = { [TASKS_STORAGE_ID]: storage.url }));
    await settle();
    const timers = vi.getTimerCount();
    const accountHeld = account!.listenerCount('change');
    const work = followWork(repo);
    await settle();
    work.stop();
    expect(vi.getTimerCount()).toBe(timers);
    expect(account!.listenerCount('change')).toBe(accountHeld);
    const control = replicate(repo, elsewhere.create<any>({}));
    const arrived = replicate(repo, storage);
    await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
    await settle();
    expect(work.views).toEqual([]);
    expect(arrived.listenerCount('change')).toBe(control.listenerCount('change'));
  });
});

describe('stopWork', () => {
  afterEach(() => {
    delete (globalThis as any).accountDocHandle;
  });

  for (const setup of ['no account', 'no storage', 'storage without own'] as const) {
    it(`with ${setup}: false, and writes nothing`, async () => {
      const { repo } = person(setup);
      await settle();
      const before = Object.values(repo.handles).map((h: any) => [h.url, A.getHeads(h.doc())]);
      expect(await stopWork(repo, 'k')).toBe(false);
      expect(Object.values(repo.handles).map((h: any) => [h.url, A.getHeads(h.doc())])).toEqual(before);
    });
  }

  it('with nothing under the key on the own queue: false', async () => {
    const { repo } = person('an own queue');
    expect(await stopWork(repo, 'k')).toBe(false);
  });

  it('a waiting task: true; a stop is its only record, and its entry is gone', async () => {
    const { repo, queue } = person('an own queue');
    const task = listed(repo, queue!, 'k');
    expect(await stopWork(repo, 'k')).toBe(true);
    expect(task.doc()!.runs).toEqual([expect.objectContaining({ status: 'cancelled' })]);
    expect(entryOf(queue!, 'k')).toBeUndefined();
  });

  it('a running task: true; the stop follows its open run, and its entry is gone', async () => {
    const { repo, queue } = person('an own queue');
    const task = listed(repo, queue!, 'k', [opened('r')]);
    expect(await stopWork(repo, 'k')).toBe(true);
    expect(task.doc()!.runs).toEqual([opened('r'), expect.objectContaining({ status: 'cancelled' })]);
    expect(entryOf(queue!, 'k')).toBeUndefined();
  });

  it('a task that has ended: false, and its runs are as they were', async () => {
    const { repo, queue } = person('an own queue');
    const task = listed(repo, queue!, 'k', [closed('r', 'succeeded')]);
    expect(await stopWork(repo, 'k')).toBe(false);
    expect(task.doc()!.runs).toEqual([closed('r', 'succeeded')]);
  });
});

// Whole Repos
//
// From here on an asking is followed through whole: on either Repo a page may
// hand the client (the task system's, and the site's, which is another build
// of automerge-repo), with a browser's storage that is slow to answer, with
// real Pools serving the queue, and on devices that part and meet again. No
// Repo has a network unless its test gives it one.

await initSiteSubduction();

const REPOS = {
  "the task system's Repo": (options: object = {}) => new Repo({ network: [], ...options } as any),
  "the site's Repo": (options: object = {}) => new SiteRepo({ network: [], ...options } as any) as unknown as Repo,
} as const;

/** What a page has of its browser: where the site puts the account, `document`, `localStorage`. */
const browser = globalThis as any;
const leavePage = () => {
  delete browser.accountDocHandle;
  delete browser.document;
  delete browser.localStorage;
  delete browser.__imported;
};

// Code whose import in this process is counted: a data: url and a file: url that each add one to globalThis.__imported when imported.
const COUNTED = 'data:text/javascript,globalThis.__imported=(globalThis.__imported??0)+1;export default()=>1';
const COUNTED_FILE = pathToFileURL(join(mkdtempSync(join(tmpdir(), 'task-client-')), 'counted.mjs')).href;
writeFileSync(new URL(COUNTED_FILE), 'globalThis.__imported=(globalThis.__imported??0)+1;export default()=>1;\n');
const LOCALHOST = 'http://localhost:5173/src/task.js';

const PAGE_ONLY = 'Task queues can only be kept from a Patchwork page with your account open.';
const NOT_FOUND = 'The list of your task queues could not be found, so nothing was changed.';
const NOWHERE = 'This page has nowhere to keep your task queues, so nothing was changed.';
const CANCELLED = 'The task was cancelled';
const noPoolId = (importUrl: string) =>
  `This work's code is only on this machine (${importUrl.split(':')[0]} url), and this browser keeps no id for its pool, so no pool can be asked to run it.`;

/** A localStorage that counts its writes. */
const localStorageOf = (items: Record<string, string>) => ({
  items,
  writes: 0,
  getItem(key: string) {
    return items[key] ?? null;
  },
  setItem(key: string, value: string) {
    this.writes++;
    items[key] = String(value);
  },
});

/** Lets the Repo's work, and what comes on the real event loop, go on, without moving the clock. */
async function turns(n = 5) {
  for (let i = 0; i < n; i++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Fake time, in steps of `step`, until `done` or `limit` ms have passed; the time it took (Infinity if never). */
async function timeUntil(done: () => boolean, limit: number, step = 100) {
  const started = Date.now();
  await turns();
  while (!done() && Date.now() - started < limit) {
    await vi.advanceTimersByTimeAsync(step);
    await turns(3);
  }
  return done() ? Date.now() - started : Infinity;
}

/** What a promise settled to, once it has. */
function settling<T>(promise: Promise<T>) {
  const settled: { value?: T; error?: Error } = {};
  promise.then(
    (value) => (settled.value = value),
    (error) => (settled.error = error),
  );
  return { settled, done: () => 'value' in settled || 'error' in settled };
}

type Account = 'none' | 'own here' | 'no own yet' | 'storage not here';

/** Makes `repo` a page's: its person's account open on it, as far towards a queue of their own as `account` says. */
function accountOn(repo: Repo, account: Account) {
  let own: DocHandle<Queue> | undefined;
  let storage: DocHandle<any> | undefined;
  if (account === 'storage not here') {
    browser.accountDocHandle = repo.create<any>({ toolStorage: { [TASKS_STORAGE_ID]: generateAutomergeUrl() } });
  } else if (account !== 'none') {
    storage = repo.create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
    browser.accountDocHandle = repo.create<any>({ toolStorage: { [TASKS_STORAGE_ID]: storage.url } });
    if (account === 'own here') {
      own = repo.create<Queue>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: OWN_QUEUE_TITLE, jobs: {} } as any);
      const url = own.url;
      storage.change((doc: any) => {
        doc.own = url;
        doc[url] = true;
      });
    }
  }
  return { own, storage };
}

const handleIn = <T,>(repo: Repo, url: string) => Object.values(repo.handles).find((handle) => handle.url === url) as DocHandle<T> | undefined;

/** Every document this Repo has with anything in it, and its heads (a handle a find made for a document not here has none). */
const written = (repo: Repo) =>
  JSON.stringify(
    Object.values(repo.handles)
      .map((h: any) => [h.url, h.doc() ? A.getHeads(h.doc()) : []])
      .filter(([, heads]) => heads.length > 0),
  );

/** What the queue the storage names as own lists, as this Repo has it. */
function askedOfOwn(repo: Repo, storage: DocHandle<any> | undefined) {
  const queue = storage?.doc() ? ownQueueOf(storage.doc()) : null;
  const jobs = (queue ? handleIn<Queue>(repo, queue)?.doc()?.jobs : undefined) ?? {};
  return Object.entries(jobs).map(([key, entry]) => ({ queue, key, entry: entry as any }));
}

/** Every task this Repo has that no record has ended. */
const wantedIn = (repo: Repo) => Object.values(repo.handles).filter((h: any) => h.doc()?.runs && isWanted(h.doc()));

/** Every document any of `repos` has, in every one of them, merged both ways: the Repos have met. */
function meet(repos: Repo[]) {
  const ids = new Set(repos.flatMap((repo) => Object.values(repo.handles).filter((handle) => handle.isReady()).map((handle) => handle.documentId)));
  for (const id of ids) {
    const handles = repos.map((repo) => repo.handles[id] as DocHandle<any> | undefined);
    const source = handles.find((handle) => handle?.isReady())!;
    const all = repos.map((repo, i) => (handles[i]?.isReady() ? handles[i]! : replicate(repo, source)));
    for (const to of all) for (const from of all) if (to !== from) to.merge(from);
  }
}

describe('doWork runs no code in the page', () => {
  afterEach(leavePage);

  it('task-client.js has no dynamic import at all', () => {
    const source = readFileSync(new URL('./task-client.js', import.meta.url), 'utf8');
    // comments out (JSDoc's import('./task-rules.js') types are not imports)
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code.match(/\bimport\s*\(/g) ?? []).toEqual([]);
  });

  const CODES = { 'data: (travels)': COUNTED, 'a package file (travels)': codeIn(PKG), 'file: (cannot travel)': COUNTED_FILE, 'http://localhost (cannot travel)': LOCALHOST } as const;
  const ACCOUNTS: Account[] = ['none', 'own here', 'no own yet', 'storage not here'];
  const POOL_IDS = ['kept', 'none yet', 'no localStorage'] as const;
  const NEEDS = [[], ['node'], ['pool:somebody-else']];
  let cases = 0;
  for (const [repoName, makeRepo] of Object.entries(REPOS))
    for (const [codeName, importUrl] of Object.entries(CODES))
      for (const account of ACCOUNTS)
        for (const poolId of POOL_IDS)
          for (const needs of NEEDS)
            for (const heard of [false, true]) {
              cases++;
              it(`${repoName}, ${codeName}, account ${account}, pool id ${poolId}, needs ${JSON.stringify(needs)}, a pool ${heard ? '' : 'not '}heard`, async () => {
                const repo = makeRepo();
                const local = poolId === 'no localStorage' ? undefined : localStorageOf(poolId === 'kept' ? { [POOL_ID_KEY]: 'this-browser' } : {});
                browser.localStorage = local;
                const { own, storage } = accountOn(repo, account);
                if (heard && own) {
                  // a pool says it serves own and has all the work could need: the work is asked of the queue all the same
                  for (let i = 0; i < 3; i++) send(own, { type: 'serving', pool: 'p', name: 'p', slots: 4, busy: 0, has: ['browser', 'node', 'unix', 'pool:somebody-else'] } as any);
                }
                const before = written(repo);
                const views: TaskView[] = [];
                const work = settling(doWork(repo, { importUrl, input: 1, key: 'k', needs }, { onProgress: (view) => views.push(view) }));
                const stays = codeName.includes('cannot');
                const refusedForId = stays && poolId === 'no localStorage';
                const refused = refusedForId || account === 'none' || account === 'storage not here';
                await timeUntil(() => work.done() || (!refused && askedOfOwn(repo, storage).length > 0), refused ? 40_000 : 3_000, refused ? 1_000 : 100);
                await vi.advanceTimersByTimeAsync(LAPSE_MS * 2);
                await turns();
                expect(browser.__imported ?? 0, 'imported in the page').toBe(0);
                if (refused) {
                  expect(work.settled.error?.message).toBe(refusedForId ? noPoolId(importUrl) : account === 'none' ? PAGE_ONLY : NOT_FOUND);
                  expect(views).toEqual([]);
                  expect(written(repo), 'no document changed').toBe(before);
                  return;
                }
                expect(work.done(), 'still waiting for a pool').toBe(false);
                const asked = askedOfOwn(repo, storage);
                expect(asked).toHaveLength(1);
                const { entry, queue } = asked[0];
                if (own) expect(queue).toBe(own.url);
                const id = local?.items[POOL_ID_KEY] ?? null;
                if (stays) {
                  expect(id).toBeTruthy();
                  expect(entry.needs).toEqual([...needs, `pool:${id}`]);
                  expect(entry.near).toBe(id);
                } else {
                  expect(entry.needs).toEqual(needs);
                  expect(entry.near ?? null).toBe(poolId === 'kept' ? 'this-browser' : null);
                  expect(local?.writes ?? 0, 'no pool id made for code that travels').toBe(0);
                }
                expect(handleIn<Task>(repo, entry.taskUrl)!.doc()!.importUrl).toBe(importUrl);
                expect(views.at(-1)?.state).toBe('waiting');
              });
            }
  it(`in every combination: ${cases} of them`, () => {
    expect(cases).toBe(2 * 4 * 4 * 3 * 3 * 2);
  });
});

describe('doWork, refused or stopped before anything is asked', () => {
  afterEach(leavePage);

  it('code that cannot travel, no pool id yet: every refusal of the queue leaves localStorage unwritten', async () => {
    for (const account of ['none', 'storage not here'] as const) {
      delete browser.accountDocHandle;
      const repo = newRepo();
      const local = localStorageOf({});
      browser.localStorage = local;
      accountOn(repo, account);
      const work = settling(doWork(repo, { importUrl: LOCALHOST, key: 'k' }));
      // in steps, letting the Repo's work on the real event loop go on between them: the site's Repo answers a find there
      expect(await timeUntil(work.done, 60_000, 1_000), account).toBeLessThan(Infinity);
      expect(work.settled.error?.message, account).toBe(account === 'none' ? PAGE_ONLY : NOT_FOUND);
      expect(local.writes, account).toBe(0);
      expect(local.items[POOL_ID_KEY], account).toBeUndefined();
    }
  });

  for (const [what, importUrl] of [
    ['code that travels', COUNTED],
    ['code that cannot travel', LOCALHOST],
  ]) {
    it(`aborted while the queue is looked for (the list of queues not here yet), ${what}: nothing is asked and no pool id is made, even once the list arrives and own is made`, async () => {
      const repo = newRepo();
      const storageAway = newRepo().create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
      browser.accountDocHandle = repo.create<any>({ toolStorage: { [TASKS_STORAGE_ID]: storageAway.url } });
      const local = localStorageOf({});
      browser.localStorage = local;
      const controller = new AbortController();
      const work = settling(doWork(repo, { importUrl, key: 'k' }, { signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(2_000);
      controller.abort();
      await timeUntil(work.done, 1_000);
      expect(work.settled.error?.message).toBe(CANCELLED);
      // the list of queues comes now: ownQueue goes on and makes own, but nothing is asked
      const storage = replicate(repo, storageAway);
      await vi.advanceTimersByTimeAsync(40_000);
      await turns();
      expect(local.writes).toBe(0);
      expect(askedOfOwn(repo, storage)).toEqual([]);
      expect(wantedIn(repo)).toEqual([]);
    });
  }

  it('aborted in the same turn as the call, with own here: nothing is listed', async () => {
    const repo = newRepo();
    const { storage } = accountOn(repo, 'own here');
    const controller = new AbortController();
    const work = settling(doWork(repo, { importUrl: COUNTED, key: 'k' }, { signal: controller.signal }));
    controller.abort();
    await timeUntil(work.done, 1_000);
    await vi.advanceTimersByTimeAsync(LAPSE_MS);
    await turns();
    expect(work.settled.error?.message).toBe(CANCELLED);
    expect(askedOfOwn(repo, storage)).toEqual([]);
    expect(wantedIn(repo)).toEqual([]);
  });

  /** A page with a body and no tool-storage provider; what is appended to it. */
  function pageWithNoProvider() {
    const appended: unknown[] = [];
    browser.document = { body: { append: (view: unknown) => appended.push(view) }, querySelector: () => null, createElement: () => ({ setAttribute() {}, style: {} }) };
    return appended;
  }

  for (const [name, makeRepo] of Object.entries(REPOS)) {
    it(`${name}: the account names a storage document not here: doWork rejects with ownQueue's sentence once it gives up, and nothing is run, written or appended`, async () => {
      const repo = makeRepo();
      accountOn(repo, 'storage not here');
      const account: DocHandle<any> = browser.accountDocHandle;
      const appended = pageWithNoProvider();
      const heads = A.getHeads(account.doc());
      const work = settling(doWork(repo, { importUrl: COUNTED, key: 'k' }));
      expect(await timeUntil(work.done, 600_000, 500)).toBeLessThan(Infinity);
      expect(work.settled.error?.message).toBe(NOT_FOUND);
      expect(browser.__imported ?? 0).toBe(0);
      expect(appended).toEqual([]);
      expect(A.getHeads(account.doc())).toEqual(heads);
    });

    it(`${name}: the storage document here, own's document not: doWork waits for it, makes no queue of its own, writes nothing, and rejects once it gives up`, async () => {
      const repo = makeRepo();
      const away = newRepo().create<Queue>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: OWN_QUEUE_TITLE, jobs: {} } as any);
      const storage = repo.create<any>({ own: away.url, [away.url]: true });
      browser.accountDocHandle = repo.create<any>({ toolStorage: { [TASKS_STORAGE_ID]: storage.url } });
      const heads = A.getHeads(storage.doc());
      const work = settling(doWork(repo, { importUrl: COUNTED, key: 'k' }));
      expect(await timeUntil(work.done, 600_000, 500)).toBeLessThan(Infinity);
      expect(work.settled.error).toBeDefined();
      expect(browser.__imported ?? 0).toBe(0);
      expect(A.getHeads(storage.doc())).toEqual(heads);
      expect(Object.values(repo.handles).filter((handle) => (handle.doc() as any)?.title === OWN_QUEUE_TITLE)).toEqual([]);
    });
  }

  it('an account that names no storage, in a page with no tool-storage provider: doWork rejects at once with the sentence that says so, whatever the work needs, and nothing is run, written or appended; watchWork says missing at once; stopWork is false', async () => {
    const repo = newRepo();
    const account = repo.create<any>({});
    browser.accountDocHandle = account;
    const appended = pageWithNoProvider();
    const heads = A.getHeads(account.doc());
    for (const needs of [undefined, ['node']]) {
      const work = settling(doWork(repo, { importUrl: COUNTED, key: 'k', needs }));
      expect(await timeUntil(work.done, 60_000)).toBeLessThanOrEqual(100);
      expect(work.settled.error?.message).toBe(NOWHERE);
    }
    expect(browser.__imported ?? 0).toBe(0);
    expect(appended).toEqual([]);
    expect(A.getHeads(account.doc())).toEqual(heads);
    const work = followWork(repo);
    await turns();
    expect(work.states()).toEqual(['missing']);
    work.stop();
    expect((await outcome(stopWork(repo, 'k'))).value).toBe(false);
  });

  it('the account names a storage document not here: stopWork is false within HERE_MS, and watchWork says missing within LAPSE_MS', async () => {
    const repo = newRepo();
    accountOn(repo, 'storage not here');
    const stopping = settling(stopWork(repo, 'k'));
    expect(await timeUntil(stopping.done, 60_000)).toBeLessThanOrEqual(HERE_MS + 100);
    expect(stopping.settled.value).toBe(false);
    const work = followWork(repo);
    expect(await timeUntil(() => work.views.length > 0, 60_000)).toBeLessThanOrEqual(LAPSE_MS + 100);
    expect(work.states()).toEqual(['missing']);
    work.stop();
  });
});

describe('doWork waits on no pool and no network: the task is listed without the clock moving', () => {
  afterEach(leavePage);

  /** A network adapter with one peer that never answers anything. */
  class Silent extends NetworkAdapter {
    ready = true;
    isReady() {
      return true;
    }
    whenReady() {
      return Promise.resolve();
    }
    connect(peerId: any) {
      this.peerId = peerId;
      setTimeout(() => this.emit('peer-candidate', { peerId: 'silent-peer' as any, peerMetadata: {} }), 0);
    }
    send() {}
    disconnect() {}
  }

  const CASES: [string, () => Repo][] = [
    ['a Repo whose only peer never answers', () => REPOS["the task system's Repo"]({ network: [new Silent()] })],
    ["the site's Repo", () => REPOS["the site's Repo"]()],
  ];
  for (const [name, makeRepo] of CASES) {
    for (const account of ['own here', 'no own yet'] as const) {
      it(`${name}, account ${account}`, async () => {
        const repo = makeRepo();
        browser.localStorage = localStorageOf({ [POOL_ID_KEY]: 'this-browser' });
        const { storage } = accountOn(repo, account);
        const started = Date.now();
        const controller = new AbortController();
        const work = doWork(repo, { importUrl: COUNTED, key: 'k' }, { signal: controller.signal });
        for (let i = 0; i < 400 && askedOfOwn(repo, storage).length === 0; i++) await turns(1);
        expect(askedOfOwn(repo, storage)).toHaveLength(1);
        expect(Date.now()).toBe(started);
        controller.abort();
        expect((await outcome(work)).error?.message).toBe(CANCELLED);
        expect(askedOfOwn(repo, storage)).toEqual([]); // the abort took it off again
      });
    }
  }
});

describe('two askings at once on one page', () => {
  afterEach(leavePage);

  it('of code that cannot travel, own here and no pool id yet: the id is made once, and both are asked under it', async () => {
    const repo = newRepo();
    const { own } = accountOn(repo, 'own here');
    const local = localStorageOf({});
    browser.localStorage = local;
    doWork(repo, { importUrl: LOCALHOST, key: 'k1' }).catch(() => {});
    doWork(repo, { importUrl: LOCALHOST, key: 'k2' }).catch(() => {});
    await vi.advanceTimersByTimeAsync(3_000);
    await turns();
    expect(local.writes).toBe(1);
    const id = local.items[POOL_ID_KEY];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Object.keys(own!.doc()!.jobs).sort()).toEqual(['k1', 'k2']);
    for (const key of ['k1', 'k2']) expect(entryOf(own!, key)).toMatchObject({ needs: [`pool:${id}`], near: id });
  });

  it('by two copies of the client (two builds of the package), on a page with no own yet: one pointer, both asked of it, and one pool view appended', async () => {
    // @ts-expect-error a second instance of the module, as another build of the package is
    const other = (await import('./task-client.js?copy=3')) as typeof import('./task-client.js');
    const appended: any[] = [];
    const views: any[] = [];
    const provider = new EventTarget() as any;
    provider.append = (view: unknown) => appended.push(view);
    browser.document = {
      body: { append: () => appended.push('body') },
      querySelector: (selector: string) =>
        selector === 'patchwork-view[component="task-pool-next"]' ? (views.find((view) => view.connected) ?? null) : selector.includes('patchwork-tool-storage-provider') ? provider : null,
      createElement: (tag: string) => {
        const view = { tag, attributes: {} as Record<string, string>, style: {} as Record<string, string>, connected: true, setAttribute(name: string, value: string) { this.attributes[name] = value; } };
        views.push(view);
        return view;
      },
    };
    const repo = newRepo();
    const account = repo.create<any>({});
    browser.accountDocHandle = account;
    toolStorageProvider(provider, repo, account);
    void doWork(repo, { importUrl: COUNTED, key: 'one' });
    void other.doWork(repo, { importUrl: COUNTED, key: 'two' });
    const storage = () => handleIn<any>(repo, storageUrlOf(account.doc()) ?? '');
    const keys = () => askedOfOwn(repo, storage()).map(({ key }) => key).sort();
    await timeUntil(() => keys().length === 2, 60_000);
    expect(keys()).toEqual(['one', 'two']);
    expect(browser.__imported ?? 0).toBe(0);
    expect(appended).toHaveLength(1);
    expect(A.getConflicts(storage()!.doc(), 'own')).toBeUndefined();
  });
});

describe('doWork, with real pools serving own', () => {
  afterEach(leavePage);

  /**
   * An executor that keeps what it is handed, and whose workers say what a
   * run worker would: done, with the job's input, a moment after it starts
   * (unless `finish` is false), and an abort obeyed as code that watches its
   * signal obeys it.
   */
  class Recording implements Executor {
    jobs: Job[] = [];
    aborts: string[] = [];
    constructor(readonly finish = true) {}
    start(events: WorkerEvents): RunWorker {
      return {
        run: (job) => {
          this.jobs.push(job);
          if (this.finish) setTimeout(() => events.done({ ran: job.input }), 10);
        },
        abort: (reason) => {
          this.aborts.push(reason);
          setTimeout(() => events.threw(`AbortError: ${reason}`), 10);
        },
        settle: () => {},
        terminate: () => events.exit(),
      };
    }
  }

  /** Ears for the pools of one test, in this process: what one says, every other hears. */
  function loopback() {
    const listeners = new Map<string, Set<(m: any) => void>>();
    return (): Ears => {
      const mine = new Set<(m: any) => void>();
      return {
        send: (handle, message) => {
          for (const listener of listeners.get(handle.url) ?? []) if (!mine.has(listener)) listener(structuredClone(message));
        },
        listen: (handle, onMessage) => {
          mine.add(onMessage);
          if (!listeners.has(handle.url)) listeners.set(handle.url, new Set());
          listeners.get(handle.url)!.add(onMessage);
          return () => listeners.get(handle.url)!.delete(onMessage);
        },
      };
    };
  }

  /** A pool on the page's Repo, serving `queue`. */
  const poolOn = (repo: Repo, id: string, queue: DocHandle<Queue>, ears: Ears, executor = new Recording()) => ({
    executor,
    pool: new Pool({ repo: repo as unknown as Docs, id, name: id, slots: 1, has: ['browser'], executor, queues: [queue.url], ears }),
  });

  for (const importUrl of [LOCALHOST, COUNTED_FILE]) {
    it(`code that cannot travel (${importUrl.split(':')[0]}): another machine's pool on the same queue never takes it, alone or beside this browser's, which runs it`, async () => {
      const repo = newRepo();
      browser.localStorage = localStorageOf({});
      const own = accountOn(repo, 'own here').own!;
      const ears = loopback();
      const other = poolOn(repo, 'another-machine', own, ears());
      await vi.advanceTimersByTimeAsync(LISTEN_MS);
      const work = settling(doWork(repo, { importUrl, input: 'dev', key: 'dev' }));
      await timeUntil(() => !!entryAt(own.doc(), 'dev'), 2_000);
      const id = browser.localStorage.items[POOL_ID_KEY];
      expect(id).toBeTruthy();
      // alone for three lapses: never taken
      await vi.advanceTimersByTimeAsync(3 * LAPSE_MS);
      await turns();
      expect(other.executor.jobs).toEqual([]);
      expect(work.done()).toBe(false);
      // this browser's pool starts, under the id its host reads: the one the page made
      expect(browserPoolId()).toBe(id);
      const mine = poolOn(repo, browserPoolId(), own, ears());
      expect(await timeUntil(work.done, 20_000)).toBeLessThan(Infinity);
      expect(work.settled).toEqual({ value: { ran: 'dev' } });
      expect(mine.executor.jobs.map((job) => job.importUrl)).toEqual([importUrl]);
      expect(other.executor.jobs).toEqual([]);
      expect(browser.__imported ?? 0).toBe(0);
      await other.pool.stop();
      await mine.pool.stop();
    });
  }

  it("code that travels, near this browser: this browser's pool takes it, though another heard first", async () => {
    const repo = newRepo();
    browser.localStorage = localStorageOf({ [POOL_ID_KEY]: 'this-browser' });
    const own = accountOn(repo, 'own here').own!;
    const ears = loopback();
    const other = poolOn(repo, 'another-machine', own, ears());
    const mine = poolOn(repo, 'this-browser', own, ears());
    await vi.advanceTimersByTimeAsync(LISTEN_MS);
    const work = settling(doWork(repo, { importUrl: COUNTED, input: 'x', key: 'x' }));
    expect(await timeUntil(work.done, 20_000)).toBeLessThan(Infinity);
    expect(work.settled).toEqual({ value: { ran: 'x' } });
    expect(mine.executor.jobs).toHaveLength(1);
    expect(other.executor.jobs).toHaveLength(0);
    await other.pool.stop();
    await mine.pool.stop();
  });

  it('aborted while a pool runs it: the pool is told, and nothing is listed or run again', async () => {
    const repo = newRepo();
    const { own, storage } = accountOn(repo, 'own here');
    const { executor, pool } = poolOn(repo, 'this-browser', own!, loopback()(), new Recording(false));
    await vi.advanceTimersByTimeAsync(LISTEN_MS);
    const controller = new AbortController();
    const work = settling(doWork(repo, { importUrl: COUNTED, key: 'k' }, { signal: controller.signal }));
    await timeUntil(() => executor.jobs.length > 0, 10_000);
    expect(executor.jobs).toHaveLength(1);
    controller.abort();
    await timeUntil(work.done, 3_000);
    expect(work.settled.error?.message).toBe(CANCELLED);
    await vi.advanceTimersByTimeAsync(3 * LAPSE_MS);
    await turns();
    expect(executor.aborts).toEqual(['cancelled']);
    expect(askedOfOwn(repo, storage)).toEqual([]);
    expect(wantedIn(repo)).toEqual([]);
    expect(executor.jobs).toHaveLength(1);
    await pool.stop();
  });

  it("the same key asked from two pages at once, before either has the other's change: once they meet, it is one task and one run, and both get its result", async () => {
    const a = newRepo();
    const { own, storage } = accountOn(a, 'own here');
    const accountA: DocHandle<any> = browser.accountDocHandle;
    const b = newRepo();
    const ownB = replicate(b, own!);
    replicate(b, storage!);
    const accountB = replicate(b, accountA);
    const results: unknown[] = [];
    doWork(a, { importUrl: COUNTED, input: 'A', key: 'same' }).then((value) => results.push(value));
    await timeUntil(() => !!entryAt(own!.doc(), 'same'), 2_000);
    browser.accountDocHandle = accountB;
    doWork(b, { importUrl: COUNTED, input: 'B', key: 'same' }).then((value) => results.push(value));
    await timeUntil(() => !!entryAt(ownB.doc(), 'same'), 2_000);
    // the two pages meet: every document each made goes to the other
    meet([a, b]);
    await turns();
    expect(entryAt(own!.doc(), 'same')?.taskUrl).toBe(entryAt(ownB.doc(), 'same')?.taskUrl);
    const { executor, pool } = poolOn(a, 'this-browser', own!, loopback()());
    for (let i = 0; i < 40 && results.length < 2; i++) {
      await vi.advanceTimersByTimeAsync(500);
      await turns(2);
      meet([a, b]);
    }
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual(results[1]);
    const runs = Object.values(a.handles).flatMap((h: any) => (h.doc()?.key === 'same' ? recordsOf(h.doc()).filter((r: any) => r.pool) : []));
    expect(executor.jobs).toHaveLength(1);
    expect(runs).toHaveLength(1);
    await pool.stop();
  });
});

describe('devices that never met, each with no network, then meeting in every order (one storage document made before they parted)', () => {
  afterEach(leavePage);

  /**
   * As many devices of one person as there are `actors`, which parted with
   * one account and one storage document (naming no own yet) and have not met
   * since: each has a Repo with a replica of both under an actor of the
   * test's choosing, and its frame's tool-storage provider.
   */
  function devices(actors: readonly string[]) {
    const repos = actors.map(() => newRepo());
    const storage = repos[0].create<any>({ '@patchwork': { type: 'patchwork:tool-storage' } });
    const account = repos[0].create<any>({ toolStorage: { [TASKS_STORAGE_ID]: storage.url } });
    const storages = repos.map((repo, i) => (i === 0 ? storage : replicate(repo, storage)));
    const accounts = repos.map((repo, i) => (i === 0 ? account : replicate(repo, account)));
    actors.forEach((actor, i) => {
      asActor(storages[i], actor);
      asActor(accounts[i], actor);
    });
    const elements = repos.map((repo, i) => {
      const element = new EventTarget();
      toolStorageProvider(element, repo, accounts[i]);
      return element;
    });
    /** Acts as device `i`: its account is the page's. */
    const on = (i: number) => {
      browser.accountDocHandle = accounts[i];
      return { repo: repos[i], element: elements[i] };
    };
    return { repos, storages, on };
  }

  /** Device `i`, alone: gets own with the clock still, has a tool's work asked of own by doWork and stops it, asks two tasks of own (one under a key every device uses, which its pool takes), and runs a third to its end. The queue it made. */
  async function alone(d: ReturnType<typeof devices>, i: number) {
    const { repo, element } = d.on(i);
    const started = Date.now();
    const own = (await outcome(ownQueue(repo, element))).value as AutomergeUrl;
    expect(Date.now(), 'own is had with the clock still').toBe(started);
    expect(ownQueueOf(d.storages[i].doc())).toBe(own);
    const queue = handleIn<Queue>(repo, own)!;
    // a tool's work, with no pool heard: asked of own at once, never run in the page; then stopped from the page
    const stop = new AbortController();
    const work = doWork(repo, { importUrl: COUNTED, key: `page${i}` }, { signal: stop.signal });
    expect(await timeUntil(() => !!entryAt(queue.doc(), `page${i}`), 60_000), 'asked of own at once').toBeLessThanOrEqual(100);
    stop.abort();
    expect((await outcome(work)).error?.message).toBe(CANCELLED);
    expect(browser.__imported ?? 0).toBe(0);
    for (const key of [`k${i}`, 'shared', `solo${i}`]) {
      await outcome(ask(repo, own, { importUrl: CODE, key, input: i }));
    }
    // this device's pool takes its shared task while apart; it cannot hear the others'
    take(handleIn<Task>(repo, entryOf(queue, 'shared').taskUrl)!, `run-${i}`, `pool-${i}`);
    // and runs one to its end, alone
    const solo = handleIn<Task>(repo, entryOf(queue, `solo${i}`).taskUrl)!;
    take(solo, `solo-run-${i}`, `pool-${i}`);
    complete(solo, `solo-run-${i}`, 'succeeded', { result: i });
    return own;
  }

  for (const n of [2, 3]) {
    it(`${n} devices: each makes own at once, has a tool's work asked of it and stopped, and runs a task alone; met, they agree on own, every queue made stays served, and asked again each gives own and makes nothing`, async () => {
      const owns = new Set<number>();
      for (const actors of permutations(ACTORS.slice(0, n))) {
        const d = devices(actors);
        const made: string[] = [];
        for (let i = 0; i < n; i++) made.push(await alone(d, i));
        expect(new Set(made).size).toBe(n);
        meet(d.repos);
        const own = ownQueueOf(d.storages[0].doc())!;
        expect(made).toContain(own);
        for (const storage of d.storages) {
          expect(ownQueueOf(storage.doc())).toBe(own);
          for (const url of made) expect(servedOf(storage.doc())[url], `${url} served`).toBe(true);
        }
        owns.add(made.indexOf(own));
        // asked again, each device's ownQueue gives own and makes nothing
        for (let i = 0; i < n; i++) {
          const { repo, element } = d.on(i);
          const handles = Object.keys(repo.handles).length;
          expect((await outcome(ownQueue(repo, element))).value).toBe(own);
          expect(Object.keys(repo.handles).length).toBe(handles);
        }
        await vi.advanceTimersByTimeAsync(0);
      }
      // the actor orders reach every device's queue being own
      expect([...owns].sort()).toEqual([...Array(n).keys()]);
    }, 120_000);
  }
});

describe("own's document in this browser's storage, slow to load", () => {
  afterEach(leavePage);

  /** What a browser's storage holds, shared by the Repos a test opens on it. */
  type Kept = Map<string, Uint8Array>;

  /** A storage adapter on `kept` whose reads take `readMs` (Infinity: never answer). */
  function storageOn(kept: Kept, readMs: number): StorageAdapterInterface {
    const name = (key: string[]) => key.join('\u0000');
    const read = <T,>(value: () => T) =>
      readMs === Infinity ? new Promise<T>(() => {}) : new Promise<T>((resolve) => setTimeout(() => resolve(value()), readMs));
    return {
      load: (key) => read(() => kept.get(name(key))),
      loadRange: (prefix) =>
        read(() =>
          [...kept.entries()]
            .filter(([key]) => key.startsWith(name(prefix)))
            .map(([key, data]) => ({ key: key.split('\u0000'), data })),
        ),
      save: async (key, data) => void kept.set(name(key), data),
      saveBatch: async (entries) => entries.forEach(([key, data]) => kept.set(name(key), data)),
      remove: async (key) => void kept.delete(name(key)),
      removeRange: async (prefix) => [...kept.keys()].filter((key) => key.startsWith(name(prefix))).forEach((key) => kept.delete(key)),
    };
  }

  /**
   * A browser that made own in an earlier session (kept in its storage, or not,
   * as `keepOwn` says), opened again on storage each of whose reads takes
   * `readMs` (a document takes a few, one after another). The account and the
   * storage document naming own are made in the new session, so only own's
   * document has to be read. The earlier session runs on the real clock; the
   * new one on the fake clock.
   */
  async function reopened(makeRepo: (options: object) => Repo, readMs: number, keepOwn = true) {
    vi.useRealTimers();
    const kept: Kept = new Map();
    const before = makeRepo({ storage: storageOn(kept, 0) });
    const own = before.create<any>({ '@patchwork': { type: QUEUE_DATATYPE_ID }, title: OWN_QUEUE_TITLE, jobs: {} });
    if (keepOwn) {
      await before.flush([own.documentId]);
    }
    await before.shutdown?.();
    if (!keepOwn) {
      kept.clear();
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const repo = makeRepo({ storage: storageOn(kept, readMs) });
    const storage = repo.create<any>({ own: own.url, [own.url]: true });
    browser.accountDocHandle = repo.create<any>({ toolStorage: { [TASKS_STORAGE_ID]: storage.url } });
    return { repo, own, storage };
  }

  for (const [name, makeRepo] of Object.entries(REPOS)) {
    for (const readMs of [HERE_MS / 2, 3 * HERE_MS, 10 * HERE_MS]) {
      it(`${name}: each read taking ${readMs} ms: ownQueue gives own once it is read, and writes nothing`, async () => {
        const { repo, own, storage } = await reopened(makeRepo, readMs);
        const heads = A.getHeads(storage.doc());
        const asked = settling(ownQueue(repo));
        await timeUntil(asked.done, 120_000);
        expect(asked.settled.value).toBe(own.url);
        expect(A.getHeads(storage.doc())).toEqual(heads);
      });
    }

    for (const [what, keepOwn, readMs] of [
      ["not in this browser's storage", false, 0],
      ['storage that never answers', true, Infinity],
    ] as const) {
      it(`${name}: ${what}: ownQueue waits for own's document, and makes and writes nothing meanwhile`, async () => {
        const { repo, storage } = await reopened(makeRepo, readMs, keepOwn);
        const heads = A.getHeads(storage.doc());
        const asked = settling(ownQueue(repo));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(asked.done()).toBe(false);
        expect(A.getHeads(storage.doc())).toEqual(heads);
      });
    }
  }
});
