// @vitest-environment node
//
// task_run, the agent's way to ask for work: its plugin entry is plain data
// and a load(); it refuses an ask it cannot make, writing nothing; it sends
// code as a data: URL that imports to the very module; and it reports a
// task that ended, failed, or is still going, by what doWork said.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const doWork = vi.fn();
vi.mock('./task-client.js', async (original) => ({ ...(await original<object>()), doWork: (...args: unknown[]) => doWork(...args) }));

const { execute, dataUrlOf } = await import('./agent-tool.js');
const { plugins } = await import('./index');

const ctx = { repo: { made: 'up' }, signal: new AbortController().signal };
const CODE = 'export default async (input) => input.a + input.b';

beforeEach(() => {
  doWork.mockReset();
});

describe('task_run', () => {
  it('is registered as a host agent tool with plain data beside its load()', () => {
    const entry = plugins.find((p) => p.type === 'agent:tool' && p.id === 'task_run') as any;
    const { load, ...data } = entry;
    expect(typeof load).toBe('function');
    expect(structuredClone(data)).toEqual(data);
    expect(data.where).toBe('host');
  });

  it('refuses neither or both of code and importUrl, and code with no default export, asking nothing', async () => {
    await expect(execute({}, ctx)).rejects.toThrow(/exactly one/);
    await expect(execute({ code: CODE, importUrl: 'x' }, ctx)).rejects.toThrow(/exactly one/);
    await expect(execute({ code: 'const x = 1' }, ctx)).rejects.toThrow(/export default/);
    expect(doWork).not.toHaveBeenCalled();
  });

  it('sends code as a data: URL that imports to the same module, even with non-ASCII text', async () => {
    const code = 'export default async () => "héllo ✓ #?%"';
    const module = await import(/* @vite-ignore */ dataUrlOf(code));
    expect(await module.default()).toBe('héllo ✓ #?%');
  });

  it('asks with the code, input, key and needs, and returns the result', async () => {
    doWork.mockImplementation(async (_repo, _ask, { onProgress }) => {
      onProgress({ state: 'succeeded', taskUrl: 'automerge:made-up', logs: [{ message: 'adding' }] });
      return 5;
    });
    const out = await execute({ code: CODE, input: { a: 2, b: 3 }, key: 'sum', needs: ['browser'] }, ctx);
    const [repo, ask] = doWork.mock.calls[0];
    expect(repo).toBe(ctx.repo);
    expect(ask).toEqual({ importUrl: dataUrlOf(CODE), input: { a: 2, b: 3 }, key: 'sum', needs: ['browser'] });
    expect(out.facts).toEqual({ key: 'sum', taskUrl: 'automerge:made-up', state: 'succeeded' });
    expect(out.text).toContain('Result:\n5');
    expect(out.text).toContain('adding');
  });

  it('gives a key of its own when none is given, and says what the task threw', async () => {
    doWork.mockRejectedValue(new Error('no gpu'));
    const out = await execute({ code: CODE }, ctx);
    expect(doWork.mock.calls[0][1].key).toMatch(/^agent-task:/);
    expect(out.facts.state).toBe('failed');
    expect(out.text).toContain('Error: no gpu');
  });

  it('returns with the task still going once waitMs passes, without stopping it, and stops following it', async () => {
    let signal: AbortSignal | undefined;
    let until: AbortSignal | undefined;
    doWork.mockImplementation((_repo, _ask, options) => {
      signal = options.signal;
      until = options.until;
      options.onProgress({ state: 'waiting', taskUrl: 'automerge:made-up', logs: [] });
      return new Promise(() => {});
    });
    const out = await execute({ code: CODE, key: 'slow', waitMs: 1_000 }, ctx);
    expect(out.facts.state).toBe('waiting');
    expect(out.text).toContain('Call task_run again with key "slow"');
    expect(signal?.aborted).toBe(false);
    expect(until?.aborted).toBe(true);
  });
});
