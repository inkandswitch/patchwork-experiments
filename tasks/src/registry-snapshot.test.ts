// The pool's registry as it crosses between realms (registry-snapshot.ts),
// on core's real PluginRegistry: a snapshot makes an empty registry agree;
// a second, with one plugin gone, one changed (its package at new heads) and
// one new, makes it agree again; load() gives the module, through the load
// the realm gives, at the heads the snapshot names; a plugin whose load fails
// fails alone; two mirrors do not share what they hold; and the sending side
// sends the snapshot now, once per change, and for a registry type made
// later, and nothing when only a load happened. Then every sequence of three
// snapshots over three plugins; what work already running sees when a package
// updates; and `Latest`, which both executors keep their registry in. Every
// url is made up here.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeHeads, generateAutomergeUrl, parseAutomergeUrl, stringifyAutomergeUrl } from '@automerge/automerge-repo/slim';
import { PluginRegistry } from '@inkandswitch/patchwork-plugins';
import { followRegistries, Latest, mirror, snapshotOf, type Description, type Snapshot } from './registry-snapshot';

/** A made-up package, and its url at heads number `n`. */
const aPackage = () => {
  const { documentId } = parseAutomergeUrl(generateAutomergeUrl());
  return (n: number) => stringifyAutomergeUrl({ documentId, heads: encodeHeads([n.toString(16).padStart(64, '0')]) });
};

/** Registries of a realm of the test's own, as the registry module keeps them. */
const realm = () => {
  const registries = new Map<string, PluginRegistry<any>>();
  const getRegistry = (type: string) => {
    if (!registries.has(type)) {
      registries.set(type, new PluginRegistry());
    }
    return registries.get(type)!;
  };
  const ids = () => Object.fromEntries([...registries].map(([type, registry]) => [type, registry.all().map((p) => `${p.id} ${p.importUrl}`).sort()]));
  return { getRegistry, getAllRegistries: () => new Map(registries), ids };
};

const plugin = (type: string, id: string, importUrl: string, more: Record<string, unknown> = {}): Description => ({ type, id, name: id, importUrl, ...more });

describe('mirror', () => {
  const lib = aPackage();
  const tools = aPackage();
  const later = aPackage();
  /** What each load was asked, and what it gives: the module of that package at those heads. */
  const loads: string[] = [];
  const load = async (importUrl: string, type: string, id: string) => {
    loads.push(`${type} ${id} ${importUrl}`);
    if (id === 'broken') {
      throw new Error('this one will not load');
    }
    return { from: importUrl, id };
  };

  const first: Snapshot = [
    plugin('patchwork:library', 'maths', lib(1)),
    plugin('patchwork:library', 'words', lib(1)),
    plugin('agent:tool', 'say', tools(1), { risk: 'read' }),
    plugin('agent:tool', 'broken', tools(1)),
  ];

  it('makes an empty registry agree with a snapshot, and a second snapshot with one gone, one changed and one new', async () => {
    const here = realm();
    const agree = mirror(here.getRegistry, load);
    agree(first);
    expect(here.ids()).toEqual({
      'patchwork:library': [`maths ${lib(1)}`, `words ${lib(1)}`],
      'agent:tool': [`broken ${tools(1)}`, `say ${tools(1)}`],
    });
    expect(await here.getRegistry('patchwork:library').load('maths')).toMatchObject({ id: 'maths', module: { from: lib(1), id: 'maths' } });

    // words gone, maths at new heads, a new package's plugin of a new type
    agree([
      plugin('patchwork:library', 'maths', lib(2)),
      plugin('agent:tool', 'say', tools(1), { risk: 'read' }),
      plugin('agent:tool', 'broken', tools(1)),
      plugin('scene:source', 'shape', later(1)),
    ]);
    expect(here.ids()).toEqual({
      'patchwork:library': [`maths ${lib(2)}`],
      'agent:tool': [`broken ${tools(1)}`, `say ${tools(1)}`],
      'scene:source': [`shape ${later(1)}`],
    });
    // the changed one loads anew, from its new heads
    expect(await here.getRegistry('patchwork:library').load('maths')).toMatchObject({ module: { from: lib(2) } });
    expect(await here.getRegistry('scene:source').load('shape')).toMatchObject({ module: { from: later(1), id: 'shape' } });
    expect(loads.filter((l) => l.startsWith('patchwork:library maths'))).toEqual([
      `patchwork:library maths ${lib(1)}`,
      `patchwork:library maths ${lib(2)}`,
    ]);
  });

  it('leaves what did not change as it was: loaded, and not registered again', async () => {
    const here = realm();
    const agree = mirror(here.getRegistry, load);
    agree(first);
    await here.getRegistry('agent:tool').load('say');
    const registered = vi.fn();
    here.getRegistry('agent:tool').on('registered', registered);
    agree(first.map((p) => ({ ...p })));
    expect(registered).not.toHaveBeenCalled();
    expect(here.getRegistry('agent:tool').get('say')).toHaveProperty('module');
  });

  it('a plugin whose load fails fails alone', async () => {
    const here = realm();
    mirror(here.getRegistry, load)(first);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(here.getRegistry('agent:tool').load('broken')).rejects.toThrow('this one will not load');
    expect(await here.getRegistry('agent:tool').load('say')).toMatchObject({ risk: 'read', module: { id: 'say' } });
    expect(here.getRegistry('agent:tool').has('broken')).toBe(true);
  });

  it('two mirrors do not share what they hold', () => {
    const one = realm();
    const two = realm();
    const agreeOne = mirror(one.getRegistry, load);
    const agreeTwo = mirror(two.getRegistry, load);
    agreeOne(first);
    agreeTwo([plugin('patchwork:library', 'maths', lib(3))]);
    expect(one.ids()['patchwork:library']).toEqual([`maths ${lib(1)}`, `words ${lib(1)}`]);
    expect(two.ids()).toEqual({ 'patchwork:library': [`maths ${lib(3)}`] });
    // the second forgets maths; the first still has it, and its other plugins
    agreeTwo([]);
    expect(two.ids()).toEqual({ 'patchwork:library': [] });
    expect(one.ids()['patchwork:library']).toEqual([`maths ${lib(1)}`, `words ${lib(1)}`]);
    expect(one.ids()['agent:tool']).toHaveLength(2);
  });
});

describe('the sending side', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a snapshot includes HTTP and Automerge packages and omits registrations with no source', async () => {
    const pkg = aPackage();
    const page = realm();
    page.getRegistry('patchwork:library').register({ id: 'maths', type: 'patchwork:library', name: 'Maths', load: async () => ({}) }, pkg(1));
    page.getRegistry('patchwork:tool').register({ id: 'here', type: 'patchwork:tool', name: 'Here', load: async () => ({}) }, 'https://example.invalid/here/');
    page.getRegistry('patchwork:tool').register({ id: 'view', type: 'patchwork:tool', name: 'View', icon: 'eye', render: () => {}, load: async () => ({}) }, pkg(1));
    page.getRegistry('patchwork:tool').register({ id: 'local', type: 'patchwork:tool', name: 'Local', load: async () => ({}) }, undefined as any);
    await page.getRegistry('patchwork:library').load('maths');
    const snapshot = snapshotOf(page);
    expect(snapshot).toEqual([
      { id: 'maths', type: 'patchwork:library', name: 'Maths', importUrl: pkg(1) },
      { id: 'here', type: 'patchwork:tool', name: 'Here', importUrl: 'https://example.invalid/here/' },
      { id: 'view', type: 'patchwork:tool', name: 'View', icon: 'eye', importUrl: pkg(1) },
    ]);
    expect(structuredClone(snapshot)).toEqual(snapshot);
  });

  it('sends now, once after each change, for a registry type made later, and not for a load', async () => {
    vi.useFakeTimers();
    const pkg = aPackage();
    const page = realm();
    page.getRegistry('patchwork:library').register({ id: 'a', type: 'patchwork:library', name: 'A', load: async () => 1 }, pkg(1));
    const sent: string[][] = [];
    const stop = followRegistries(page, (snapshot) => sent.push(snapshot.map((p) => `${p.type} ${p.id}`)), 1_000);
    expect(sent).toEqual([['patchwork:library a']]);

    // two plugins registered at once are one change
    page.getRegistry('patchwork:library').register({ id: 'b', type: 'patchwork:library', name: 'B', load: async () => 2 }, pkg(1));
    page.getRegistry('patchwork:library').register({ id: 'c', type: 'patchwork:library', name: 'C', load: async () => 3 }, pkg(1));
    await Promise.resolve();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(['patchwork:library a', 'patchwork:library b', 'patchwork:library c']);

    // a load changes nothing that crosses
    await page.getRegistry('patchwork:library').load('a');
    await Promise.resolve();
    expect(sent).toHaveLength(2);

    // a registry type no one had: seen at the next look, and heard from then on
    page.getRegistry('scene:source').register({ id: 's', type: 'scene:source', name: 'S', load: async () => 4 }, pkg(2));
    await Promise.resolve();
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(1_000);
    expect(sent.at(-1)).toContain('scene:source s');
    page.getRegistry('scene:source').remove('s');
    await Promise.resolve();
    expect(sent.at(-1)).not.toContain('scene:source s');

    stop();
    page.getRegistry('patchwork:library').remove('a');
    await Promise.resolve();
    vi.advanceTimersByTime(5_000);
    expect(sent.at(-1)).toContain('patchwork:library a');
  });

  it('with the look it has unless told: new registry types and later additions from HTTP packages reach the worker', async () => {
    vi.useFakeTimers();
    const pkg = aPackage();
    const page = realm();
    const sent: string[][] = [];
    const stop = followRegistries(page, (snapshot) => sent.push(snapshot.map((p) => `${p.type} ${p.id}`)));
    expect(sent).toEqual([[]]);
    page.getRegistry('later:kind').register({ id: 'x', type: 'later:kind', name: 'X' } as any, pkg(1));
    page.getRegistry('web:kind').register({ id: 'w', type: 'web:kind', name: 'W' } as any, 'https://example.invalid/pkg/');
    vi.advanceTimersByTime(250);
    expect(sent).toEqual([[], ['later:kind x', 'web:kind w']]);
    page.getRegistry('web:kind').register({ id: 'w2', type: 'web:kind', name: 'W2' } as any, 'https://example.invalid/pkg/');
    await Promise.resolve();
    expect(sent.at(-1)).toEqual(['later:kind x', 'web:kind w', 'web:kind w2']);
    stop();
  });
});

describe('a mirror, after any sequence of snapshots', () => {
  const pkgA = aPackage();
  const pkgB = aPackage();
  // Three plugins: two in one package, and one of another package with the first one's id in another type, which a page's registries allow.
  const slots = [
    (v: number) => plugin('patchwork:library', 'shared', pkgA(v), { name: `lib v${v}` }),
    (v: number) => plugin('patchwork:library', 'other', pkgA(v), { name: `other v${v}` }),
    (v: number) => plugin('agent:tool', 'shared', pkgB(v), { name: `tool v${v}` }),
  ];
  // Each plugin absent (0), at its package's first heads (1), or at its second (2).
  const snapshots: Snapshot[] = [];
  for (let n = 0; n < 27; n++) {
    const states = [n % 3, Math.floor(n / 3) % 3, Math.floor(n / 9)];
    snapshots.push(states.flatMap((v, i) => (v === 0 ? [] : [slots[i](v)])));
  }
  const load = async (importUrl: string, type: string, id: string) => ({ importUrl, type, id });
  /** What a realm's registries hold, and what a snapshot names, as `<type> <id> <importUrl> <name>`, sorted. */
  const held = (registries: Map<string, PluginRegistry<any>>) =>
    [...registries].flatMap(([type, registry]) => registry.all().map((p) => `${type} ${p.id} ${p.importUrl} ${p.name}`)).sort();
  const named = (snapshot: Snapshot) => snapshot.map((p) => `${p.type} ${p.id} ${p.importUrl} ${p.name}`).sort();

  it('holds exactly the latest snapshot at every step, 27³ sequences each ending in a repeat, and loads what it names', async () => {
    let steps = 0;
    let loads = 0;
    const wrong: string[] = [];
    for (const a of snapshots) {
      for (const b of snapshots) {
        for (const c of snapshots) {
          const here = realm();
          const agree = mirror(here.getRegistry, load);
          for (const snapshot of [a, b, c, c]) {
            // each crosses as a structured clone would, and is handed whole
            agree(structuredClone(snapshot));
            steps++;
            if (JSON.stringify(held(here.getAllRegistries())) !== JSON.stringify(named(snapshot))) {
              wrong.push(`${JSON.stringify([a, b, c].map(named))}: ${JSON.stringify(held(here.getAllRegistries()))}`);
            }
          }
          for (const p of c) {
            const loaded = await here.getRegistry(p.type).load(p.id);
            loads++;
            if (loaded?.module?.importUrl !== p.importUrl || loaded?.module?.type !== p.type) {
              wrong.push(`load ${p.type} ${p.id}: ${JSON.stringify(loaded?.module)}`);
            }
          }
        }
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(steps).toBe(27 ** 3 * 4);
    expect(loads).toBeGreaterThan(27 ** 3);
    // nearly twenty thousand sequences: seconds on a busy machine
  }, 60_000);
});

describe('work already running when a package updates', () => {
  it('keeps a module it has; a load in flight resolves to nothing; loadWhenReady gives the new version', async () => {
    const pkg = aPackage();
    const here = realm();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const agree = mirror(here.getRegistry, async (importUrl) => {
      if (importUrl === pkg(1)) {
        await gate;
      }
      return { version: importUrl === pkg(1) ? 1 : 2 };
    });
    const v1: Snapshot = [plugin('patchwork:library', 'lib', pkg(1))];
    const v2: Snapshot = [plugin('patchwork:library', 'lib', pkg(2))];
    agree(v1);
    const registry = here.getRegistry('patchwork:library');
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    // In flight when the update arrives: core's registry drops a load whose plugin was registered again meanwhile,
    const inFlight = registry.load('lib');
    agree(v2);
    release();
    expect(await inFlight).toBeUndefined();
    // so code written `const { module } = await load(id)` throws there
    await expect(
      (async () => {
        const { module } = (await inFlight) as any;
        return module;
      })(),
    ).rejects.toThrow(TypeError);

    // a module already in hand stays what it was
    const there = realm();
    const agreeThere = mirror(there.getRegistry, async (importUrl) => ({ version: importUrl === pkg(1) ? 1 : 2 }));
    agreeThere(v1);
    const { module: inHand } = (await there.getRegistry('patchwork:library').load('lib'))!;
    agreeThere(v2);
    expect(inHand).toEqual({ version: 1 });
    expect((await there.getRegistry('patchwork:library').loadWhenReady('lib')).module).toEqual({ version: 2 });
  });
});

describe('Latest', () => {
  it('tells a follower only what is set after it follows, and nothing after it stops', () => {
    const latest = new Latest<number>(0);
    latest.set(1);
    const a: number[] = [];
    const stopA = latest.follow((v) => a.push(v));
    expect(latest.value).toBe(1);
    latest.set(2);
    stopA();
    latest.set(3);
    expect(a).toEqual([2]);
    expect(latest.value).toBe(3);
  });

  it('a follower that stops while it is told does not keep the others from being told', () => {
    const latest = new Latest<string>('');
    const said: string[] = [];
    const stop = latest.follow((v) => {
      said.push(`a ${v}`);
      stop();
    });
    latest.follow((v) => said.push(`b ${v}`));
    latest.set('x');
    latest.set('y');
    expect(said).toEqual(['a x', 'b x', 'b y']);
  });
});
