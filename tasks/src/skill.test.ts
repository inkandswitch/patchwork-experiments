// @vitest-environment node
//
// The package's skill for agents: its entry is plain data and a load(), and
// what load() gives is the documentation, naming every client function it
// tells an agent to call, each one the client really exports.

import { describe, expect, it } from 'vitest';
import * as client from './client.js';
import { plugins } from './index';

describe('the running-tasks skill', () => {
  const entry = plugins.find((plugin) => plugin.type === 'patchwork:skill' && plugin.id === 'running-tasks') as any;

  it('is registered with plain data beside its load()', () => {
    expect(entry).toBeDefined();
    const { load, ...data } = entry;
    expect(typeof load).toBe('function');
    expect(structuredClone(data)).toEqual(data);
    expect(entry.description.length).toBeLessThanOrEqual(400); // the agent cuts it there
  });

  it('loads its documentation, and every tasks.* it names is the client’s', async () => {
    const { documentation } = await entry.load();
    expect(documentation).toMatch(/^---\nname: running-tasks\n/);
    const named = new Set([...documentation.matchAll(/\btasks\.(\w+)\(/g)].map((m) => m[1]));
    expect([...named].sort()).toEqual(['doWork', 'inSamePackage', 'lend', 'makeQueue', 'makeQueueFor', 'markQueueFor', 'poolHere', 'progressParts', 'stopWork', 'watchWork']);
    for (const name of named) expect(typeof (client as Record<string, unknown>)[name], name).toBe('function');
  });
});
