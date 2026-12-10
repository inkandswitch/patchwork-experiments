// When pieces of an evaluation get asked for, and what is done with what comes back.

import { describe, expect, test } from 'vitest';
import { cellsOf, pack, pieceName, samplePiece, workOut, type Piece } from '../src/model/pieces';
import type { Found } from '../src/model/remote';
import { MIN_PIECE_MS, SharedWork, WAIT_MS, asker, type Asked, type PieceTasks } from '../src/model/share';
import { sheet } from './sheet';

const CELLS = cellsOf(sheet({ A1: '=normal(10, 2)', A2: '=A1 * 2' }));
const SIZE = 1_000;
const found = (n = SIZE): Found => ({ n, rows: {} });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Shared work with a clock that is set by hand, and pieces that come back when told to. */
function setup(slots = 4) {
  const asked: { piece: Piece; k?: number; dropped: 'stale' | 'unwanted' | null; give(found: Found | null): void; fail(): void }[] = [];
  const added: Found[] = [];
  const clock = { now: 0, slots };
  const work = new SharedWork(
    {
      now: () => clock.now,
      slots: () => clock.slots,
      ask(piece, k): Asked {
        let give!: (found: Found | null) => void;
        let fail!: () => void;
        const entry = { piece, k, dropped: null as 'stale' | 'unwanted' | null, give: (f: Found | null) => give(f), fail: () => fail() };
        asked.push(entry);
        return {
          found: new Promise((resolve, reject) => ([give, fail] = [resolve, () => reject(new Error('it threw'))])),
          drop: (stale) => (entry.dropped = stale ? 'stale' : 'unwanted'),
        };
      },
    },
    (f) => added.push(f),
  );
  const begin = (stale = true) => work.begin(SIZE, (k) => samplePiece(CELLS, 0.5, k, SIZE), stale);
  /** The work as it stands at `at` ms, having drawn `own` scenarios here. */
  const at = (ms: number, own: number, helped = 0, target = 100_000) => {
    clock.now = ms;
    work.seen({ n: own + helped, helped, target, done: own + helped >= target });
  };
  return { work, asked, added, clock, begin, at };
}

describe('asking for pieces', () => {
  test('nothing is asked for at first, and nothing ever for work that goes quickly here', () => {
    const { asked, begin, at } = setup();
    begin();
    at(0, 0);
    at(WAIT_MS - 1, 10);
    expect(asked.length).toBe(0);
    // a piece of 1,000 takes this machine a tenth of the least that is worth asking for
    const quick = (SIZE / MIN_PIECE_MS) * 10;
    at(WAIT_MS, quick * WAIT_MS);
    at(WAIT_MS * 3, quick * WAIT_MS * 3, 0, 1e9);
    expect(asked.length).toBe(0);
  });

  test('slow work is asked for in pieces: as many at once as can be worked on, each a different piece', () => {
    const { asked, begin, at } = setup(3);
    begin();
    at(0, 0);
    at(WAIT_MS, 500); // (a piece would take two seconds here)
    expect(asked.map(({ piece }) => piece)).toEqual([0, 1, 2].map((k) => samplePiece(CELLS, 0.5, k, SIZE)));
    // (each is asked for as which of the work's pieces it is: that is said to whoever does it)
    expect(asked.map(({ k }) => k)).toEqual([0, 1, 2]);
    at(WAIT_MS + 100, 550);
    expect(asked.length).toBe(3);
  });

  test('work that has produced nothing in all that time is asked for too', () => {
    const { asked, begin, at } = setup(2);
    begin();
    at(0, 0);
    at(WAIT_MS, 0, 0, 5_000);
    expect(asked.length).toBe(2);
  });

  test('nothing is asked for while nobody is there to do it', () => {
    const { asked, begin, at, clock } = setup(0);
    begin();
    at(0, 0);
    at(WAIT_MS, 500);
    expect(asked.length).toBe(0);
    clock.slots = 1;
    at(WAIT_MS + 50, 520);
    expect(asked.length).toBe(1);
  });

  test('what comes back is added, and the next piece is asked for; the last bit is left to be done here', async () => {
    const { asked, added, begin, at } = setup(2);
    begin();
    at(0, 0);
    at(WAIT_MS, 500, 0, 4_200);
    expect(asked.length).toBe(2);
    asked[0].give(found());
    await tick();
    expect(added.length).toBe(1);
    // 4,200 wanted; 600 drawn here, 1,000 added, 1,000 being worked on: 1,600 unclaimed
    at(WAIT_MS + 200, 600, 1_000, 4_200);
    expect(asked.length).toBe(3);
    asked[1].give(found());
    await tick();
    // 700 + 2,000 here, 1,000 out: 500 unclaimed, which is less than a piece
    at(WAIT_MS + 400, 700, 2_000, 4_200);
    expect(asked.length).toBe(3);
    expect(asked.map(({ piece }) => piece)).toEqual([0, 1, 2].map((k) => samplePiece(CELLS, 0.5, k, SIZE)));
  });

  test('whoever did a piece is asked for the next as soon as it is back, without waiting to hear how the work here stands', async () => {
    const { asked, added, begin, at } = setup(2);
    begin();
    at(0, 0);
    at(WAIT_MS, 500, 0, 10_000);
    expect(asked.length).toBe(2);
    asked[0].give(found());
    await tick();
    expect(added.length).toBe(1);
    expect(asked.length).toBe(3);
    // ...but not for more than is left: 2,600 wanted; 500 here, 1,000 added, 1,000 out
    const few = setup(2);
    few.begin();
    few.at(0, 0);
    few.at(WAIT_MS, 500, 0, 2_600);
    expect(few.asked.length).toBe(2);
    few.asked[0].give(found());
    await tick();
    expect(few.asked.length).toBe(2);
  });

  test('work that is long for certain is asked for the first time it is seen', () => {
    const { work, asked, at } = setup(3);
    work.begin(SIZE, (k) => samplePiece(CELLS, 0.5, k, SIZE), true, true);
    at(0, 0);
    expect(asked.length).toBe(3);
  });

  test('when the work is done, what is still out is dropped; more of the same work carries on from the next piece', async () => {
    const { asked, added, begin, at } = setup(2);
    begin();
    at(0, 0);
    at(WAIT_MS, 500, 0, 3_000);
    at(WAIT_MS + 500, 3_000, 0, 3_000);
    expect(asked.map(({ dropped }) => dropped)).toEqual(['unwanted', 'unwanted']);
    asked[0].give(found());
    await tick();
    expect(added.length).toBe(0);
    // (more samples are asked of the same run)
    at(WAIT_MS + 600, 3_000, 0, 9_000);
    at(WAIT_MS * 2 + 600, 3_400, 0, 9_000);
    expect(asked.length).toBe(4);
    expect(asked[2].piece).toEqual(samplePiece(CELLS, 0.5, 2, SIZE));
  });

  test('when the sheet changes, what was asked for the old one is stopped and never added, and the new one is asked for at once', async () => {
    const { asked, added, begin, at } = setup(2);
    begin();
    at(0, 0);
    at(WAIT_MS, 500);
    begin(true);
    expect(asked.map(({ dropped }) => dropped)).toEqual(['stale', 'stale']);
    asked[0].give(found());
    await tick();
    expect(added.length).toBe(0);
    // (the sheet before was slow enough to share, so there is no waiting to find that out again)
    at(WAIT_MS + 10, 0);
    expect(asked.length).toBe(4);
    expect(asked[2].piece).toEqual(samplePiece(CELLS, 0.5, 0, SIZE));
    expect(asked[2].dropped).toBeNull();

    // a sheet that turns out quick after all is not asked for again the next time
    at(WAIT_MS + 20, 100_000);
    expect(asked.slice(2).map(({ dropped }) => dropped)).toEqual(['unwanted', 'unwanted']);
    begin(true);
    at(WAIT_MS + 30, 0);
    expect(asked.length).toBe(4);
  });

  test('when only this page wants something else of the same sheet, what was asked for is dropped, not stopped', () => {
    const { asked, begin, at } = setup(2);
    begin();
    at(0, 0);
    at(WAIT_MS, 500);
    begin(false);
    expect(asked.map(({ dropped }) => dropped)).toEqual(['unwanted', 'unwanted']);
  });

  test('a piece that comes to nothing is forgotten; one that goes wrong, or finds nothing, ends the asking', async () => {
    const { asked, added, begin, at } = setup(1);
    begin();
    at(0, 0);
    at(WAIT_MS, 500);
    asked[0].give(null); // (someone took it back)
    await tick();
    at(WAIT_MS + 100, 550);
    expect(asked.length).toBe(2);
    asked[1].fail();
    await tick();
    at(WAIT_MS + 200, 600);
    expect(asked.length).toBe(2);
    expect(added.length).toBe(0);

    begin(); // (the work changes: asking starts again)
    at(WAIT_MS + 300, 0);
    expect(asked.length).toBe(3);
    asked[2].give(found(0));
    await tick();
    at(WAIT_MS * 2 + 400, 550);
    expect(asked.length).toBe(3);
  });

  test('work that has only so many pieces is asked for no more than those, and what each found is added as that piece', async () => {
    // (the blocks of a count: there are three, and the count here starts at the other end)
    const asked: { piece: Piece; give(found: Found): void }[] = [];
    const added: [Found, number][] = [];
    const clock = { now: 0 };
    const work = new SharedWork(
      {
        now: () => clock.now,
        slots: () => 8,
        ask(piece): Asked {
          let give!: (found: Found) => void;
          asked.push({ piece, give: (f) => give(f) });
          return { found: new Promise((resolve) => (give = resolve)), drop() {} };
        },
      },
      (f, k) => added.push([f, k]),
    );
    const blocks: Piece[] = [0, 1, 2].map((k) => ({ kind: 'count', cells: CELLS, filters: {}, pattern: [[k, k + 1]] }));
    work.begin(SIZE, (k) => blocks[2 - k] ?? null, false);
    work.seen({ n: 0, helped: 0, target: 100 * SIZE, done: false });
    clock.now = WAIT_MS;
    work.seen({ n: 100, helped: 0, target: 100 * SIZE, done: false });
    expect(asked.map(({ piece }) => piece)).toEqual([blocks[2], blocks[1], blocks[0]]);
    asked[1].give({ n: SIZE, rows: {}, matching: 7 });
    await tick();
    expect(added).toEqual([[{ n: SIZE, rows: {}, matching: 7 }, 1]]);
    clock.now = WAIT_MS * 2;
    work.seen({ n: SIZE + 200, helped: SIZE, target: 100 * SIZE, done: false });
    expect(asked.length).toBe(3);
  });
});

describe('asking the Tasks package', () => {
  /** A Tasks client that records what it is asked, and answers when told to. */
  function tasks() {
    const calls: { request: any; options: any; resolve(value: unknown): void; reject(error: Error): void }[] = [];
    const docs = new Map<string, { found?: Uint8Array }>();
    const client: PieceTasks = {
      CANCELLED: 'The task was cancelled',
      NOT_WAITED_FOR: 'The task is no longer waited for; it goes on',
      doWork: (_repo, request, options) =>
        new Promise((resolve, reject) => calls.push({ request, options, resolve, reject })),
      findWhenThere: async (_repo, url) => ({ doc: () => docs.get(url) }),
    };
    return { client, calls, docs };
  }
  const CODE = '/automerge%3Apkg%23heads/dist/piece-task.js';
  const piece = samplePiece(CELLS, 0.5, 0, 200);

  test('a piece is asked of the queue as a task named for the piece, and what it found is read from its document', async () => {
    const { client, calls, docs } = tasks();
    const asked = asker(client, 'the repo', 'automerge:queue', CODE)(piece, 2);
    expect(calls[0].request).toEqual({
      importUrl: CODE,
      input: piece,
      key: pieceName(piece, CODE),
      title: 'Draw 200 scenarios at random (lot 3)',
    });
    expect(calls[0].options.queue).toBe('automerge:queue');
    docs.set('automerge:found', { found: await pack(workOut(piece)) });
    calls[0].resolve({ n: 200, found: 'automerge:found' });
    expect(await asked.found).toEqual({ ...workOut(piece), by: 'others' });
  });

  test("what this browser's own pool did is this machine's work, and what another pool did is the others'", async () => {
    const { client, calls, docs } = tasks();
    const ask = asker(client, 'the repo', 'automerge:queue', CODE, () => 'pool-here');
    const done = (by: string) => ({ state: 'succeeded', runs: [{ pool: 'pool-gone', status: 'lost' }, { pool: by, status: 'succeeded' }] });
    docs.set('automerge:found', { found: await pack(workOut(piece)) });

    const mine = ask(piece);
    calls[0].options.onProgress(done('pool-here'));
    calls[0].resolve({ n: 200, found: 'automerge:found' });
    expect(await mine.found).toEqual(workOut(piece));

    const theirs = ask(piece);
    calls[1].options.onProgress(done('pool-there'));
    calls[1].resolve({ n: 200, found: 'automerge:found' });
    expect((await theirs.found)?.by).toBe('others');

    // (where it can't be told who did it, or which pool is this browser's, it is the others')
    const unheard = ask(piece);
    calls[2].resolve({ n: 200, found: 'automerge:found' });
    expect((await unheard.found)?.by).toBe('others');
    const nobody = asker(client, 'the repo', 'automerge:queue', CODE, () => null)(piece);
    calls[3].options.onProgress(done('pool-here'));
    calls[3].resolve({ n: 200, matching: 4 });
    expect(await nobody.found).toEqual({ n: 200, rows: {}, matching: 4, by: 'others' });
  });

  test('dropped before anyone has started on it, a piece is taken back; once it is being worked on, it is only no longer waited for, unless it is stale', async () => {
    const { client, calls } = tasks();
    const ask = asker(client, 'the repo', 'automerge:queue', CODE);
    const waiting = ask(piece);
    waiting.drop(false);
    expect([calls[0].options.signal.aborted, calls[0].options.until.aborted]).toEqual([true, false]);
    calls[0].reject(new Error(client.CANCELLED));
    expect(await waiting.found).toBeNull();

    const running = ask(piece);
    calls[1].options.onProgress({ state: 'running' });
    running.drop(false);
    expect([calls[1].options.signal.aborted, calls[1].options.until.aborted]).toEqual([false, true]);
    calls[1].reject(new Error(client.NOT_WAITED_FOR));
    expect(await running.found).toBeNull();

    // a stale piece is stopped even while it is being worked on
    const stale = ask(piece);
    calls[2].options.onProgress({ state: 'running' });
    stale.drop(true);
    expect([calls[2].options.signal.aborted, calls[2].options.until.aborted]).toEqual([true, false]);
  });

  test('a piece whose task failed, or whose scenarios are not where it said, goes wrong', async () => {
    const { client, calls, docs } = tasks();
    const ask = asker(client, 'the repo', 'automerge:queue', CODE);
    const failed = ask(piece);
    calls[0].reject(new Error('compileSheet is not a function'));
    await expect(failed.found).rejects.toThrow('compileSheet');

    const empty = ask(piece);
    docs.set('automerge:empty', {});
    calls[1].resolve({ n: 200, found: 'automerge:empty' });
    await expect(empty.found).rejects.toThrow('has none in it');

    const odd = ask(piece);
    calls[2].resolve(null);
    await expect(odd.found).rejects.toThrow('without its scenarios');
  });

  test('a count comes back as the task’s result, with no document to read', async () => {
    const { client, calls } = tasks();
    const count: Piece = { kind: 'count', cells: CELLS, filters: {}, pattern: ['*'] };
    const asked = asker(client, 'the repo', 'automerge:queue', CODE)(count);
    expect(calls[0].request.key).toBe(pieceName(count, CODE));
    calls[0].resolve({ n: 250_000, matching: 12 });
    expect(await asked.found).toEqual({ n: 250_000, rows: {}, matching: 12, by: 'others' });
  });
});
