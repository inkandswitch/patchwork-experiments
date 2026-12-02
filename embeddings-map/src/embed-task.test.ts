import { describe, expect, it, vi } from 'vitest';
import type { Repo } from '@automerge/automerge-repo';
import type { LeafDoc } from './tool';

// The model is a stand-in: this is about what the task hands it and says.
const model = vi.hoisted(() => ({
  embedDocLoaded: vi.fn(),
  embedLoaded: vi.fn(),
  getActiveDevice: vi.fn(() => 'webgpu'),
}));
vi.mock('./embeddings', () => model);

const { default: embedTask } = await import('./embed-task');

const repo = {} as Repo;
const leaf: LeafDoc = { doc: { url: 'automerge:madeUpDocB', name: 'B', type: 'essay' } as LeafDoc['doc'], path: [] };

describe('the embedding task', () => {
  it("reads a doc through the worker's own Repo, and says only the phase and detail of its progress", async () => {
    const embedding = { vector: [0.5], textHash: 'h', device: 'webgpu' };
    model.embedDocLoaded.mockImplementation(async (_repo, _leaf, _rule, onProgress) => {
      onProgress({ phase: 'loading-model', current: 0, total: 0, detail: 'Downloading model... 10%' });
      return embedding;
    });
    const progress = vi.fn();
    const out = await embedTask({ kind: 'doc', leaf, rule: '$.content' }, { repo, progress });
    expect(out).toEqual({ kind: 'doc', embedding });
    expect(model.embedDocLoaded.mock.calls[0].slice(0, 3)).toEqual([repo, leaf, '$.content']);
    expect(progress).toHaveBeenCalledWith({ phase: 'loading-model', detail: 'Downloading model... 10%' });
  });

  it('embeds texts in order and says where the model ran', async () => {
    model.embedLoaded.mockResolvedValue([[1], [2]]);
    const out = await embedTask({ kind: 'texts', texts: ['a', 'b'], purpose: 'clustering' }, { repo, progress: vi.fn() });
    expect(out).toEqual({ kind: 'texts', vectors: [[1], [2]], device: 'webgpu' });
    expect(model.embedLoaded.mock.calls[0].slice(0, 2)).toEqual([['a', 'b'], 'clustering']);
  });
});
