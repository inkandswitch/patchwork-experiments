import { describe, expect, it } from 'vitest';
import * as Automerge from '@automerge/automerge';
import type { AutomergeUrl } from '@automerge/automerge-repo/slim';
import { queuesOf, sayWhoWeAre, setServing, type PoolSettings } from './pool-settings';

const A = 'automerge:1111111111111111aaaa' as AutomergeUrl;
const B = 'automerge:2222222222222222bbbb' as AutomergeUrl;
const self = { id: 'p1', where: 'Cloudflare', has: ['cloudflare', 'isolate', 'pool:p1'], slots: 4, version: 'v1' };

describe('pool settings', () => {
  it('serves only the keys that are document urls with a true value', () => {
    expect(queuesOf(undefined)).toEqual([]);
    expect(queuesOf({})).toEqual([]);
    expect(queuesOf({ queues: { [A]: true, 'not a url': true, [B]: false } })).toEqual([A]);
  });

  it('adds and removes one queue without touching another', () => {
    const doc: PoolSettings = { queues: {} };
    setServing(doc, A, true);
    setServing(doc, B, true);
    setServing(doc, A, false);
    setServing(doc, A, false);
    expect(queuesOf(doc)).toEqual([B]);
  });

  it('two people adding different queues at once both stay', () => {
    const start = Automerge.from<PoolSettings & Record<string, unknown>>({ queues: {} });
    const one = Automerge.change(Automerge.clone(start), (d) => setServing(d, A, true));
    const two = Automerge.change(Automerge.clone(start), (d) => setServing(d, B, true));
    expect(queuesOf(Automerge.merge(one, two)).sort()).toEqual([A, B].sort());
  });

  it('a pool that says the same again changes nothing', () => {
    let doc = Automerge.change(Automerge.from<PoolSettings & Record<string, unknown>>({ queues: {} }), (d) => sayWhoWeAre(d, self));
    const heads = Automerge.getHeads(doc);
    doc = Automerge.change(doc, (d) => sayWhoWeAre(d, { ...self, has: [...self.has] }));
    expect(Automerge.getHeads(doc)).toEqual(heads);
    doc = Automerge.change(doc, (d) => sayWhoWeAre(d, { ...self, version: 'v2' }));
    expect(doc.pool).toEqual({ ...self, version: 'v2' });
  });
});
