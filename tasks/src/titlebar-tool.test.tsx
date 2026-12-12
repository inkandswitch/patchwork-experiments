// The badge is a view of the pool: mounting it starts no pool. Its square
// says what this browser runs, what is to do in the served queues, and what the
// pool is doing, with the reason, for every state of the page's pool host;
// pressed, it opens a popover whose lines open the queues. Mounted, it asks
// for the person's own queue, which makes it if there is none; until then it
// says truly whether it is finding the queues or making one.

import { describe, expect, it, vi } from 'vitest';
import * as Automerge from '@automerge/automerge';
import type { AutomergeUrl } from '@automerge/automerge-repo/slim';
import type { BrowserWork, PoolHostState, PoolHostStatus } from './browser/pool-host';
import { poolWords } from './pool-words';

const QUEUE = 'automerge:2XzPUSj52GAd1wnWv1vR5JXH94VZ';
const STORAGE = 'automerge:3WewSgnLmFK4FjUXUCzPa939hyNe';
const ACCOUNT = 'automerge:tuasnaJMthhBUKLv9unCJSvTFrC';

const docs: Record<string, unknown> = {
  [ACCOUNT]: { toolStorage: { 'tasks-next': STORAGE } },
  [STORAGE]: { [QUEUE]: true, own: QUEUE },
  [QUEUE]: {
    title: 'My tasks',
    jobs: {
      a: { taskUrl: 'automerge:task1', askedAt: 1 },
      b: { taskUrl: 'automerge:task2', askedAt: 2 },
    },
  },
};

vi.mock('./helpers', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAccountDocUrl: () => ACCOUNT,
}));
vi.mock('@automerge/automerge-repo-solid-primitives', () => ({
  useDocSignal: (url: () => string | null) => [
    () => {
      if (url() === QUEUE && notFound) throw new Error('unavailable');
      return url() ? docs[url()!] : undefined;
    },
  ],
}));

let notFound = false;
let making: { resolve: (url: string) => void; reject: (error: Error) => void } | null = null;
const asked: unknown[][] = [];
vi.mock('./task-client.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // nobody is heard serving anything here
  served: () => () => {},
  ownQueue: (...args: unknown[]) => {
    asked.push(args);
    return new Promise<string>((resolve, reject) => (making = { resolve, reject }));
  },
}));

let started = 0;
let status: PoolHostStatus = { state: 'not started', busy: 0, slots: 2, id: null, name: null };
const listeners = new Set<(status: PoolHostStatus) => void>();
const setStatus = (next: Partial<PoolHostStatus>) => {
  status = { ...status, ...next };
  for (const listener of listeners) listener(status);
};
vi.mock('./browser/pool-host', () => ({
  NOT_STARTED: { state: 'not started', busy: 0, slots: 2, id: null, name: null },
  startPoolHost: () => {
    started += 1;
    return () => {};
  },
  watchPoolHost: (listener: (status: PoolHostStatus) => void) => {
    listeners.add(listener);
    listener(status);
    return () => listeners.delete(listener);
  },
}));

const { TaskTray } = await import('./titlebar-tool');

const TASK = 'automerge:4Kk3cQh2r8x5ZpYp7wQe6tFvUJmB';
docs[TASK] = { title: 'Render frame 12', importUrl: 'https://example.com/render.js' };
const RUN = {
  queue: QUEUE as AutomergeUrl,
  task: TASK as AutomergeUrl,
  run: 'run-1',
  key: 'a',
  since: Date.now() - 12_000,
};
const work = (runs = [RUN], more: Partial<BrowserWork> = {}): BrowserWork => ({
  name: 'Chrome on this Mac',
  slots: 2,
  runs,
  done: [],
  paused: false,
  serving: [QUEUE],
  ...more,
});

describe('the badge', () => {
  const square = (element: HTMLElement) =>
    element.querySelector<HTMLButtonElement>('.task-titlebar--tasks');

  it('asks again every 2 s for a queue whose document cannot be found yet', () => {
    vi.useFakeTimers();
    notFound = true;
    const element = document.createElement('div');
    const dispose = TaskTray(element, {} as any);
    expect(square(element)).toBeNull();
    notFound = false;
    vi.advanceTimersByTime(2000);
    expect(square(element)!.querySelector('.task-titlebar-words')!.textContent).toBe(
      'Tasks: nothing running here · 2 to do',
    );
    dispose();
    vi.useRealTimers();
  });

  it('starts nothing, and says for each pool state what this browser does and why', () => {
    const element = document.createElement('div');
    const dispose = TaskTray(element, {} as any);
    const badge = () => square(element)!;
    const line = () => badge().querySelector('.task-titlebar-words')!.textContent;
    const count = () => badge().querySelector('.task-titlebar-count')?.textContent ?? null;
    const mark = () =>
      badge().querySelector<HTMLElement>('.task-titlebar-mark')?.dataset.mark ?? null;

    expect(started).toBe(0);
    expect(badge().tagName).toBe('BUTTON');
    expect(badge().dataset.poolState).toBe('not started');
    expect(line()).toBe('Tasks: nothing running here · 2 to do');
    expect(count()).toBeNull();
    expect(mark()).toBeNull();
    expect(badge().title).toBe(
      "Tasks: nothing running here · 2 to do. This page has no part in this browser's pool: nothing on it has started it (a frame's background components do, and so does asking for work).",
    );

    // another tab runs the pool, and says what it runs: the square shows it all the same
    setStatus({ state: 'waiting', work: work() });
    expect(line()).toBe('Tasks: 1 running here · 2 to do');
    expect(count()).toBe('1');
    expect(mark()).toBe('running');
    expect(badge().title).toMatch(/Another tab of this browser runs its pool/);

    setStatus({ state: 'running', id: 'pool-1', name: 'Chrome on this Mac', busy: 1 });
    expect(badge().title).toMatch(
      /This tab runs this browser's pool \(Chrome on this Mac\): 1 of 2 slots busy/,
    );

    setStatus({ busy: 0, work: work([]) });
    expect(line()).toBe('Tasks: nothing running here · 2 to do');
    expect(mark()).toBeNull();

    setStatus({ state: 'handing over' });
    expect(badge().title).toMatch(
      /A newer version of tasks in another tab wants this browser's pool/,
    );

    setStatus({ state: 'stood down', work: undefined });
    expect(badge().title).toBe(
      "Tasks: nothing running here · 2 to do. A newer version of tasks in another tab wants this browser's pool, so this tab stands aside. If that tab goes, this one takes the pool again; reloaded, it has the newer version too.",
    );

    setStatus({ state: 'reading' });
    expect(badge().title).toMatch(/has not yet read which task queues this browser serves/);

    setStatus({ state: 'serves nothing' });
    expect(badge().title).toMatch(
      /This browser serves none of your task queues, so this page runs no pool: your own queue is made when a page first needs it, and served unless you leave it\./,
    );

    setStatus({ state: 'winding down' });
    expect(badge().title).toMatch(
      /stopped serving its last task queue: this tab's pool finishes what it is running/,
    );

    setStatus({ state: 'out of sight' });
    expect(badge().title).toBe(
      "Tasks: can't see what runs here · 2 to do. This view is in a frame walled off from the page around it, so it cannot see this browser's pool from here.",
    );

    setStatus({ state: 'letting go' });
    expect(badge().title).toMatch(/This page let go of this browser's pool/);

    setStatus({
      state: 'unavailable',
      problem: 'this browser cannot keep its tabs to one pool (it has no Web Locks)',
    });
    expect(badge().title).toMatch(
      /not running: this browser cannot keep its tabs to one pool \(it has no Web Locks\)\.$/,
    );
    expect(mark()).toBe('attention');

    const retryAt = new Date(2026, 10, 25, 14, 0, 0).getTime();
    setStatus({ state: 'unavailable', problem: 'its worker could not be started', retryAt });
    expect(badge().title).toContain(
      `not running: its worker could not be started. It tries again at ${new Date(retryAt).toLocaleTimeString()}.`,
    );

    setStatus({
      state: 'running',
      busy: 0,
      outdated: true,
      retryAt: undefined,
      problem: undefined,
      work: work([]),
    });
    expect(mark()).toBe('attention');
    setStatus({ outdated: false, state: 'not started', work: undefined });

    expect(started).toBe(0);
    dispose();
    expect(listeners.size).toBe(0);
  });
});

describe('the popover', () => {
  const open = (element: HTMLElement) => {
    element.querySelector<HTMLButtonElement>('.task-titlebar--tasks')!.click();
    return document.querySelector<HTMLElement>('.tq-popover');
  };

  it('pressed, the square opens a popover of what this computer runs and every queue it serves, and gives it the focus; pressed again, it closes', async () => {
    setStatus({ state: 'running', work: work() });
    const element = document.createElement('div');
    document.body.append(element);
    const dispose = TaskTray(element, {} as any);
    const button = element.querySelector<HTMLButtonElement>('.task-titlebar--tasks')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');

    const popover = open(element)!;
    expect(popover.getAttribute('role')).toBe('dialog');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await Promise.resolve();
    expect(document.activeElement).toBe(popover);
    expect(popover.querySelector('.tq-overview-lede')!.textContent).toBe(
      'Working on 1 task for “My tasks”.',
    );
    const rows = [...popover.querySelectorAll('.tq-overview-row')].map((row) => row.textContent);
    // (the lede names the one queue it works for: the row does not say it again)
    expect(rows[0]).toMatch(/^Render frame 1212 s$/);
    expect(rows[1]).toMatch(
      /^My tasksyours2 to do, 1 of them running here · served by this browser/,
    );

    button.click();
    expect(document.querySelector('.tq-popover')).toBeNull();
    dispose();
    element.remove();
    setStatus({ state: 'not started', work: undefined });
  });

  it("keeps each row across the pool's statuses, each a fresh copy, so what a row has heard (a run's progress) stays", () => {
    setStatus({ state: 'running', work: work() });
    const element = document.createElement('div');
    document.body.append(element);
    const dispose = TaskTray(element, {} as any);
    const popover = open(element)!;
    const rowsNow = () => [...popover.querySelectorAll('.tq-overview-row')];
    const before = rowsNow();
    setStatus({ state: 'running', work: structuredClone(work()) });
    const after = rowsNow();
    expect(after.length).toBe(before.length);
    after.forEach((row, i) => expect(row, `row ${i}`).toBe(before[i]));
    dispose();
    element.remove();
    setStatus({ state: 'not started', work: undefined });
  });

  it("a queue's line opens that queue's page and closes the popover; so does Escape, and a press elsewhere", () => {
    const element = document.createElement('div');
    document.body.append(element);
    const opened: unknown[] = [];
    element.addEventListener('patchwork:open-document', (event) =>
      opened.push((event as CustomEvent).detail),
    );
    const dispose = TaskTray(element, {} as any);

    open(element)!.querySelector<HTMLButtonElement>('.tq-overview-row')!.click();
    expect(opened).toEqual([{ url: QUEUE, toolId: 'task-queue-next-browser' }]);
    expect(document.querySelector('.tq-popover')).toBeNull();

    open(element);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('.tq-popover')).toBeNull();
    expect(document.activeElement).toBe(element.querySelector('.task-titlebar--tasks'));

    open(element);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(document.querySelector('.tq-popover')).toBeNull();
    dispose();
    element.remove();
  });

  it('shows what it finished lately, so that a burst of short tasks can be seen once it is over', () => {
    const ended = Date.now() - 12_000;
    setStatus({
      state: 'running',
      work: work([], { done: [{ ...RUN, since: ended - 800, ended, status: 'succeeded' }] }),
    });
    const element = document.createElement('div');
    document.body.append(element);
    const dispose = TaskTray(element, {} as any);
    const popover = open(element)!;
    const finished = popover.querySelector('[aria-label="Just finished"]')!;
    expect(finished.textContent).toMatch(/Render frame 12took 0\.8 s · My tasks1[12] s ago/);
    expect(finished.querySelector<HTMLElement>('.tq-overview-mark')!.dataset.mark).toBe('ok');
    dispose();
    element.remove();
    setStatus({ state: 'not started', work: undefined });
  });

  it("counts what a lent queue has to do, and names it as the document it works for is named now", async () => {
    const LENT = 'automerge:2BqWW8BBkZ6cxLaWqjzy1WpaubBH';
    const SHEET = 'automerge:pZnhRiBbnexSWKH4m4Z2vLHy1dG';
    docs[LENT] = {
      title: 'Work on “Untitled Ambsheet”',
      for: SHEET,
      jobs: { x: { taskUrl: 'automerge:t3', askedAt: 3 }, y: { taskUrl: 'automerge:t4', askedAt: 4 } },
    };
    docs[SHEET] = { title: 'Poker hands' };
    const changes = new Set<() => void>();
    const repo = {
      find: async (url: string) => ({ doc: () => docs[url], on: (_: string, f: () => void) => changes.add(f), off: (_: string, f: () => void) => changes.delete(f) }),
    };
    setStatus({ state: 'running', work: work([], { serving: [QUEUE, LENT] }) });
    const element = document.createElement('div');
    document.body.append(element);
    const dispose = TaskTray(element, repo as any);
    expect(element.querySelector('.task-titlebar-words')!.textContent).toBe('Tasks: nothing running here · 4 to do');
    const popover = open(element)!;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const rows = () => [...popover.querySelectorAll('[aria-label="Queues"] .tq-overview-row')].map((row) => row.textContent);
    expect(rows()[1]).toMatch(/^Poker handslent while open2 to do · served by this browser/);
    // renamed: the line follows
    docs[SHEET] = { title: 'Royal flush odds' };
    for (const change of changes) change();
    expect(rows()[1]).toMatch(/^Royal flush oddslent while open/);
    dispose();
    element.remove();
    delete docs[LENT];
    delete docs[SHEET];
    setStatus({ state: 'not started', work: undefined });
  });

  it('says of a queue with nothing to do whether it has done anything yet, not a bare 0', async () => {
    const LENT = 'automerge:2BqWW8BBkZ6cxLaWqjzy1WpaubBH';
    const SHEET = 'automerge:pZnhRiBbnexSWKH4m4Z2vLHy1dG';
    const mine = docs[QUEUE];
    // a queue that ran a task and lists none now; one a page lends and never asked anything of
    let done = Automerge.from<any>({ title: 'My tasks', jobs: { a: { taskUrl: 'automerge:task1', askedAt: 1 } } });
    done = Automerge.change(done, (q: any) => delete q.jobs.a);
    docs[QUEUE] = done;
    docs[LENT] = { title: 'Work on “Untitled Ambsheet”', for: SHEET, jobs: {} };
    docs[SHEET] = { title: 'Poker hands' };
    const repo = { find: async (url: string) => ({ doc: () => docs[url], on: () => {}, off: () => {} }) };
    setStatus({ state: 'running', work: work([], { serving: [QUEUE, LENT] }) });
    const element = document.createElement('div');
    document.body.append(element);
    const dispose = TaskTray(element, repo as any);
    try {
      expect(element.querySelector('.task-titlebar-words')!.textContent).toBe(
        'Tasks: nothing running here · nothing waiting',
      );
      const popover = open(element)!;
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      const rows = [...popover.querySelectorAll('[aria-label="Queues"] .tq-overview-row')].map((row) => row.textContent);
      expect(rows[0]).toMatch(/^My tasksyoursnothing waiting · served by this browser.*done /);
      expect(rows[1]).toMatch(/^Poker handslent while opennothing asked yet · served by this browser/);
      expect(rows.join()).not.toMatch(/\b0 to do/);
    } finally {
      dispose();
      element.remove();
      docs[QUEUE] = mine;
      delete docs[LENT];
      delete docs[SHEET];
      setStatus({ state: 'not started', work: undefined });
    }
  });

  it('says nothing of what is to do until every queue served here has been read', async () => {
    const UNREAD = 'automerge:3HgAzfqQjXbYQ6x5kKyGz1aR2tbd';
    setStatus({ state: 'running', work: work([{ ...RUN, queue: UNREAD as AutomergeUrl }], { serving: [QUEUE, UNREAD] }) });
    const element = document.createElement('div');
    document.body.append(element);
    const dispose = TaskTray(element, {} as any);
    try {
      expect(element.querySelector('.task-titlebar-words')!.textContent).toBe('Tasks: 1 running here');
      const popover = open(element)!;
      await new Promise((resolve) => setTimeout(resolve, 0));
      const rows = [...popover.querySelectorAll('[aria-label="Queues"] .tq-overview-row')].map((row) => row.textContent);
      const unread = rows.find((row) => /1 running here/.test(row!));
      expect(unread).toBeDefined();
      expect(unread).not.toMatch(/to do/);
    } finally {
      dispose();
      element.remove();
      setStatus({ state: 'not started', work: undefined });
    }
  });

  it('with no pool running in this browser, says so and why', () => {
    const element = document.createElement('div');
    document.body.append(element);
    const dispose = TaskTray(element, {} as any);
    const popover = open(element)!;
    expect(popover.querySelector('.tq-overview-lede')!.textContent).toBe(
      'This browser isn’t running tasks just now.',
    );
    expect(popover.textContent).toMatch(/This page has no part in this browser's pool/);
    dispose();
    element.remove();
  });
});

describe('own, from the badge', () => {
  const element = () => document.createElement('div');
  const words = (where: HTMLElement) =>
    where.querySelector('.task-titlebar-words')?.textContent ?? null;

  it('asks for own once on mount, with the Repo and element it was given; with the queues read and none its own, says it is making one until that resolves', async () => {
    const served = docs[STORAGE];
    docs[STORAGE] = {};
    try {
      asked.length = 0;
      const where = element();
      const repo = { site: true } as any;
      const dispose = TaskTray(where, repo);
      expect(asked).toEqual([[repo, where]]);
      expect(words(where)).toBe('Making your queue…');
      expect(where.querySelector('[role="status"]')?.getAttribute('aria-busy')).toBe('true');
      expect(where.querySelector('button')).toBeNull();
      // made: the storage serves it, and the badge shows it
      docs[STORAGE] = served;
      making!.resolve(QUEUE);
      await Promise.resolve();
      expect(where.textContent).not.toMatch(
        /Making your queue|Finding your task queues|No task queues|Make my queue/,
      );
      dispose();
    } finally {
      docs[STORAGE] = served;
    }
  });

  it('says it is finding the queues, not making one, while the list of them has not been read', async () => {
    const served = docs[STORAGE];
    delete docs[STORAGE];
    try {
      const where = element();
      const dispose = TaskTray(where, {} as any);
      expect(words(where)).toBe('Finding your task queues…');
      expect(where.textContent).not.toMatch(/Making/);
      dispose();
    } finally {
      docs[STORAGE] = served;
    }
  });

  it('says it is finding the queues, not making one, while the account names no list of them', async () => {
    const account = docs[ACCOUNT];
    docs[ACCOUNT] = {};
    try {
      const where = element();
      const dispose = TaskTray(where, {} as any);
      expect(words(where)).toBe('Finding your task queues…');
      dispose();
    } finally {
      docs[ACCOUNT] = account;
    }
  });

  it('where the page has nowhere to keep the queues, says so and offers nothing to press', async () => {
    const served = docs[STORAGE];
    docs[STORAGE] = {};
    try {
      const where = element();
      const dispose = TaskTray(where, {} as any);
      making!.reject(
        new Error('This page has nowhere to keep your task queues, so nothing was changed.'),
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(where.querySelector('[role="alert"] .task-titlebar-words')?.textContent).toBe(
        'This page has nowhere to keep your task queues, so nothing was changed.',
      );
      expect(where.querySelector<HTMLElement>('[role="alert"]')?.title).toBe(
        'This page has nowhere to keep your task queues, so nothing was changed.',
      );
      expect(where.textContent).not.toMatch(/Making your queue|Finding your task queues/);
      expect(where.querySelector('button')).toBeNull();
      dispose();
    } finally {
      docs[STORAGE] = served;
    }
  });

  it('a left own is still the square, and the popover lists it as not served, to open and join again', () => {
    const served = docs[STORAGE];
    docs[STORAGE] = { own: QUEUE };
    try {
      const where = element();
      document.body.append(where);
      const dispose = TaskTray(where, {} as any);
      where.querySelector<HTMLButtonElement>('.task-titlebar--tasks')!.click();
      expect(document.querySelector('.tq-overview-row')!.textContent).toMatch(
        /^My tasksyoursnot served/,
      );
      dispose();
      where.remove();
    } finally {
      docs[STORAGE] = served;
    }
  });
});

describe('the words for the pool', () => {
  // Every state, so that a state added without words of its own fails here.
  const states: Record<PoolHostState, true> = {
    'not started': true,
    'out of sight': true,
    reading: true,
    'serves nothing': true,
    waiting: true,
    starting: true,
    running: true,
    'letting go': true,
    'winding down': true,
    'handing over': true,
    'stood down': true,
    unavailable: true,
  };

  it('say something for every state, and the reason differs between any two states not the same to a person', () => {
    const said = (Object.keys(states) as PoolHostState[]).map((state) => ({
      state,
      ...poolWords({ state, busy: 0, slots: 2, id: null, name: 'Chrome on macOS (abcd)' }),
    }));
    for (const words of said) {
      expect(words.short, words.state).toBeTruthy();
      expect(words.long, words.state).toMatch(/\.$/);
    }
    // 'starting' and 'running' are one to a person: this tab runs the pool.
    const reasons = new Set(
      said.filter((words) => words.state !== 'starting').map((words) => words.long),
    );
    expect(reasons.size).toBe(said.length - 1);
  });

  it('claim nothing about who serves the queues where the page cannot know it', () => {
    for (const state of ['stood down', 'out of sight', 'reading'] as PoolHostState[]) {
      const { short, long } = poolWords({ state, busy: 0, slots: 2, id: null, name: null });
      expect(`${short} ${long}`, state).not.toMatch(
        /serves the queues|served by|runs its pool|nothing on it has started/,
      );
    }
  });
});
