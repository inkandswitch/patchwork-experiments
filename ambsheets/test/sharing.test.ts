// Sharing a sheet's work through the Tasks package, as far as the tool's side of it goes
// (src/ui/sharing.ts): which queue it makes, what it tells the queue, and what it asks
// with. The Tasks package is a stand-in here, found where Patchwork's plugin registry would
// have it.

import { describe, expect, test, vi } from 'vitest';

// (Solid's browser build: the tests otherwise get its server build, whose effects never run)
// @ts-expect-error (the build file has no types of its own: they are solid-js's)
vi.mock('solid-js', async () => await import('../node_modules/solid-js/dist/solid.js'));

const registry = vi.hoisted(() => ({ module: null as unknown }));
vi.mock('@inkandswitch/patchwork-plugins', () => ({
  getRegistry: () => ({ loadWhenReady: async () => ({ module: registry.module }) }),
}));

import { createRoot, createSignal } from 'solid-js';
import type { AmbsheetDoc, AmbsheetHandle } from '../src/datatype';
import { cellsOf, samplePiece } from '../src/model/pieces';
import { createSharing } from '../src/ui/sharing';
import { sheet } from './sheet';

const SHEET = 'automerge:2hu3cc4AL4ueLLp4pvP5Nr9tgvP5';
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A Tasks client that records what it is asked: an old one (as before titles and `for`), or a new one. */
function tasks(newer: boolean, pool: string | null = 'pool-here') {
  const made: unknown[][] = [];
  const marked: string[][] = [];
  const asked: { request: any; options: any; resolve(value: unknown): void }[] = [];
  const client: Record<string, unknown> = {
    CANCELLED: 'The task was cancelled',
    NOT_WAITED_FOR: 'The task is no longer waited for; it goes on',
    doWork: (_repo: unknown, request: any, options: any) =>
      new Promise((resolve) => asked.push({ request, options, resolve })),
    findWhenThere: async () => ({ doc: () => undefined }),
    makeQueue: async (...args: unknown[]) => (made.push(args.slice(1)), 'automerge:queue'),
    lend: () => () => {},
    served: (_repo: unknown, _url: string, onChange: (pools: unknown[]) => void) => (onChange([{ pool: 'pool-here', slots: 4 }]), () => {}),
    inSamePackage: () => null,
  };
  if (newer) {
    client.markQueueFor = async (...args: string[]) => void marked.push(args.slice(1));
    client.poolIdHere = () => pool;
  }
  registry.module = client;
  return { made, marked, asked };
}

/** A sheet's handle, with `taskQueue` in its document if it has one already; and its sharing, once the Tasks package is found. */
async function share(taskQueue?: string) {
  const [doc, setDoc] = createSignal<AmbsheetDoc>({ title: 'Budget', taskQueue } as unknown as AmbsheetDoc);
  const handle: AmbsheetHandle = {
    url: SHEET,
    doc,
    change: (fn) => {
      const next = structuredClone(doc()) as AmbsheetDoc;
      fn(next);
      setDoc(() => next);
    },
    on: () => {},
    off: () => {},
  };
  let dispose = () => {};
  const sharing = createRoot((done) => ((dispose = done), createSharing(handle, 'the repo', doc)));
  for (let i = 0; i < 5 && !sharing.available(); i++) await tick();
  return { sharing, doc, dispose };
}

describe('sharing through the Tasks package', () => {
  test("the queue made for a sheet says it is for the sheet, and keeps a title to be named by where the sheet can't be read", async () => {
    const { made, marked } = tasks(true);
    const { sharing, doc, dispose } = await share();
    await sharing.turnOn();
    expect(made).toEqual([['Work on “Budget”', { for: SHEET }]]);
    expect(doc().taskQueue).toBe('automerge:queue');
    await tick();
    // (a queue made with `for` is told again, which changes nothing: see markQueueFor)
    expect(marked).toEqual([['automerge:queue', SHEET]]);
    dispose();
  });

  test('a queue made before queues could say so is told, once, which sheet it is for, when sharing is on', async () => {
    const { marked } = tasks(true);
    const { sharing, dispose } = await share('automerge:old');
    await tick();
    expect(marked).toEqual([]); // (not until this page shares)
    await sharing.turnOn();
    sharing.turnOff();
    await sharing.turnOn();
    await tick();
    expect(marked).toEqual([['automerge:old', SHEET]]);
    dispose();
  });

  test('an older Tasks package, without the newer names, shares as it did', async () => {
    const { made, asked } = tasks(false);
    const { sharing, dispose } = await share();
    expect(sharing.available()).toBe(true);
    await sharing.turnOn();
    expect(sharing.on()).toBe(true);
    expect(made).toEqual([['Work on “Budget”', { for: SHEET }]]); // (which it leaves out)
    // and what comes back is credited to the others, as it was
    const asking = sharing.env.ask(samplePiece(cellsOf([['=normal(10, 2)']]), 0.5, 0, 100), 0);
    asked[0].options.onProgress({ state: 'succeeded', runs: [{ pool: 'pool-here', status: 'succeeded' }] });
    asked[0].resolve({ n: 100, matching: 3 });
    expect((await asking.found)?.by).toBe('others');
    dispose();
  });

  test("what this browser's own pool did is not credited to others; what another pool did is", async () => {
    const { asked } = tasks(true, 'pool-here');
    const { sharing, dispose } = await share();
    await sharing.turnOn();
    const piece = samplePiece(cellsOf([['=normal(10, 2)']]), 0.5, 0, 100);
    const [mine, theirs] = [sharing.env.ask(piece, 0), sharing.env.ask(piece, 1)];
    expect(asked[0].request.title).toBe('Draw 100 scenarios at random (lot 1)');
    asked[0].options.onProgress({ state: 'succeeded', runs: [{ pool: 'pool-here', status: 'succeeded' }] });
    asked[0].resolve({ n: 100, matching: 3 });
    asked[1].options.onProgress({ state: 'succeeded', runs: [{ pool: 'pool-there', status: 'succeeded' }] });
    asked[1].resolve({ n: 100, matching: 5 });
    expect((await mine.found)?.by).toBeUndefined();
    expect((await theirs.found)?.by).toBe('others');
    dispose();
  });
});
