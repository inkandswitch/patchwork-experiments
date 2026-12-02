import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repo } from '@automerge/automerge-repo';
import type { LeafDoc } from './tool';

// The model and the registry are stand-ins: these tests are about how work is asked.
const registry = { has: vi.fn(), load: vi.fn() };
vi.mock('@inkandswitch/patchwork-plugins', () => ({ getRegistry: () => registry }));
const inPage = { embedDoc: vi.fn(), embedTexts: vi.fn() };
vi.mock('./embeddings', async () => {
  const hashString = (s: string) => `h${s.length}`;
  return { hashString, inPageEmbedder: () => inPage };
});

const { taskEmbedder, embedderFor, TASKS_LIBRARY } = await import('./task-embedder');

const repo = {} as Repo;
const leaf: LeafDoc = { doc: { url: 'automerge:madeUpDocA', name: 'A', type: 'essay' } as LeafDoc['doc'], path: ['notes'] };
const IMPORT = '/automerge%3AmadeUpPackage/dist/embed-task.js';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function client(doWork = vi.fn()) {
  return { doWork, inSamePackage: vi.fn(() => IMPORT) };
}

beforeEach(() => vi.clearAllMocks());

describe('taskEmbedder', () => {
  it('asks for a doc under a key naming the doc and its text, of a browser pool', async () => {
    const embedding = { vector: [1, 0], textHash: 'abc', device: 'webgpu' };
    const tasks = client(vi.fn().mockResolvedValue({ kind: 'doc', embedding }));
    const got = await taskEmbedder(repo, tasks).embedDoc(leaf, '$.content', 'abc');
    expect(got).toEqual(embedding);
    expect(tasks.doWork).toHaveBeenCalledTimes(1);
    const [r, request] = tasks.doWork.mock.calls[0];
    expect(r).toBe(repo);
    expect(request).toEqual({
      importUrl: IMPORT,
      input: { kind: 'doc', leaf, rule: '$.content' },
      key: 'embeddings-map:doc:automerge:madeUpDocA:abc',
      needs: ['browser'],
    });
  });

  it('passes an unavailable doc on as null', async () => {
    const tasks = client(vi.fn().mockResolvedValue({ kind: 'doc', embedding: null }));
    expect(await taskEmbedder(repo, tasks).embedDoc(leaf, undefined, 'abc')).toBeNull();
  });

  it('keys texts by their content and purpose', async () => {
    const tasks = client(vi.fn().mockResolvedValue({ kind: 'texts', vectors: [[1]], device: 'wasm' }));
    const e = taskEmbedder(repo, tasks);
    await e.embedTexts(['a b'], 'search');
    await e.embedTexts(['a b'], 'clustering');
    await e.embedTexts(['a', 'b'], 'search');
    const keys = tasks.doWork.mock.calls.map(([, req]) => req.key);
    expect(new Set(keys).size).toBe(3);
    expect(tasks.doWork.mock.calls[0][1].input).toEqual({ kind: 'texts', texts: ['a b'], purpose: 'search' });
  });

  it('has one task out at a time, and a failed one does not hold up the next', async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const doWork = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const e = taskEmbedder(repo, client(doWork));
    const a = e.embedTexts(['x'], 'search');
    const b = e.embedTexts(['y'], 'search');
    await Promise.resolve();
    await Promise.resolve();
    expect(doWork).toHaveBeenCalledTimes(1);
    first.reject(new Error('The task was cancelled'));
    await expect(a).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(doWork).toHaveBeenCalledTimes(2));
    second.resolve({ kind: 'texts', vectors: [[2]], device: 'wasm' });
    expect(await b).toEqual([[2]]);
  });

  it("passes the model's download progress to the page", async () => {
    const doWork = vi.fn(async (_r, _req, { onProgress }) => {
      onProgress({ progress: { phase: 'loading-model', detail: 'Downloading model... 40%' } });
      onProgress({ state: 'running' }); // a change with no progress says nothing
      return { kind: 'doc', embedding: null };
    });
    const seen = vi.fn();
    await taskEmbedder(repo, client(doWork)).embedDoc(leaf, undefined, 'abc', seen);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith({ phase: 'loading-model', detail: 'Downloading model... 40%', current: 0, total: 0 });
  });
});

describe('embedderFor', () => {
  it('embeds in the page where Tasks is not installed', async () => {
    registry.has.mockReturnValue(false);
    expect(await embedderFor(repo)).toBe(inPage);
    expect(registry.load).not.toHaveBeenCalled();
  });

  it('asks the Tasks library where it is installed', async () => {
    const tasks = client(vi.fn().mockResolvedValue({ kind: 'texts', vectors: [[3]], device: 'wasm' }));
    registry.has.mockImplementation((id: string) => id === TASKS_LIBRARY);
    registry.load.mockResolvedValue({ module: tasks });
    const e = await embedderFor(repo);
    expect(await e.embedTexts(['q'], 'search')).toEqual([[3]]);
    expect(tasks.doWork).toHaveBeenCalledTimes(1);
    expect(inPage.embedTexts).not.toHaveBeenCalled();
  });

  it('embeds in the page when the library fails to load', async () => {
    registry.has.mockReturnValue(true);
    registry.load.mockRejectedValue(new Error('gone'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await embedderFor(repo)).toBe(inPage);
  });
});
