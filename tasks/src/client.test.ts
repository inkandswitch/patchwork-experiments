// @vitest-environment node
//
// The task system as a library (client.js, TASKS_LIBRARY in ids.ts): it gives
// every name the three files give, each the very same value; the package's
// entry for it is plain data and a load(); and in a pool, whose registry is
// made to agree with what is installed as a run worker's is (`mirror`, with
// the pool's own library as `own`), the lookup gives the pool's own build with
// nothing installed, an installed one once there is one, and its own again
// once that one is removed; and a Node run thread's registry, as it is made
// (pluginMirror in node/webworker-lib.node.ts), has the pool's own with nothing
// installed. Then the pool's registry over longer sequences of snapshots, a
// Node run thread's with a package on disk that registers the library, and a
// browser run worker's as it is made (pluginMirror in webworker-lib.ts, its
// import map stood in for). Every url is made up here.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeHeads, generateAutomergeUrl, parseAutomergeUrl, stringifyAutomergeUrl } from '@automerge/automerge-repo/slim';
import * as registryModule from '@inkandswitch/patchwork-plugins';
import { getRegistry as threadRegistry, PluginRegistry } from '@inkandswitch/patchwork-plugins';
import * as client from './client.js';
import * as asking from './task-client.js';
import * as rules from './task-rules.js';
import * as advice from './task-advice.js';
import * as messages from './messages.js';
import * as runs from './task-runs.js';
import * as progress from './progress.js';
import { POOL_COMPONENT_ID, QUEUE_DATATYPE_ID, TASKS_LIBRARY, TASKS_STORAGE_ID } from './ids';
import { plugins } from './index';
import { mirror, type Description } from './registry-snapshot';
import { pluginMirror } from './node/webworker-lib.node';
import { pluginMirror as browserPluginMirror } from './webworker-lib';

// A package's entry on disk is imported plainly here: the hooks a run thread imports carried code through are task-imports.test.ts's.
vi.mock('./node/task-imports', async (original) => ({
  ...(await original<typeof import('./node/task-imports')>()),
  importTask: (url: string) => import(/* @vite-ignore */ url),
}));

describe('the task client as a library', () => {
  it('gives every name the six files export, each the same value, and poolIdHere', () => {
    const given: Record<string, unknown> = { ...rules, ...advice, ...asking, ...messages, ...runs, ...progress };
    expect(Object.keys(client).sort()).toEqual([...Object.keys(given), 'poolIdHere'].sort());
    for (const [name, value] of Object.entries(given)) {
      expect((client as Record<string, unknown>)[name], name).toBe(value);
    }
  });

  it("is in the package's entry as plain data and a load() that gives that module", async () => {
    const entry = plugins.find((plugin) => plugin.type === 'patchwork:library' && plugin.id === 'tasks-next');
    expect(entry).toBe(TASKS_LIBRARY);
    const { load, ...data } = entry as typeof TASKS_LIBRARY;
    expect(JSON.parse(JSON.stringify(data))).toEqual(data);
    expect(Object.keys(data).sort()).toEqual(['id', 'name', 'type']);
    expect(await load()).toBe(client);
  });

  it('in a pool: its own build with nothing installed, an installed one once there is one, its own again once that one is gone', async () => {
    const { documentId } = parseAutomergeUrl(generateAutomergeUrl());
    const installed = stringifyAutomergeUrl({ documentId, heads: encodeHeads(['1'.padStart(64, '0')]) });
    const registries = new Map<string, PluginRegistry<any>>();
    const getRegistry = (type: string) => registries.get(type) ?? registries.set(type, new PluginRegistry()).get(type)!;
    const agree = mirror(getRegistry, async (importUrl) => ({ from: importUrl }), [TASKS_LIBRARY]);
    const lookup = async () => {
      const plugin = await getRegistry('patchwork:library').loadWhenReady('tasks-next');
      return { importUrl: plugin.importUrl, ownBuild: plugin.module === client, from: plugin.module.from };
    };

    agree([]);
    expect(await lookup()).toEqual({ importUrl: undefined, ownBuild: true, from: undefined });

    const installedOne = { type: 'patchwork:library', id: 'tasks-next', name: 'Tasks client (experimental)', importUrl: installed };
    agree([installedOne]);
    expect(await lookup()).toEqual({ importUrl: installed, ownBuild: false, from: installed });

    agree([]);
    expect(await lookup()).toEqual({ importUrl: undefined, ownBuild: true, from: undefined });

    // installed from the first snapshot on: the pool's own is never registered
    registries.clear();
    const fresh = mirror(getRegistry, async (importUrl) => ({ from: importUrl }), [TASKS_LIBRARY]);
    fresh([installedOne]);
    expect(await lookup()).toEqual({ importUrl: installed, ownBuild: false, from: installed });
  });

  it("in a Node run thread's registry as it is made, with nothing installed: the pool's own build", async () => {
    const agree = await pluginMirror([TASKS_LIBRARY]);
    agree({ snapshot: [] });
    const plugin = await threadRegistry('patchwork:library').loadWhenReady('tasks-next');
    expect(plugin.module).toBe(client);
    expect(plugin.importUrl).toBeUndefined();
  });

  it("the ids the package's own plugins use are the library's", () => {
    expect([POOL_COMPONENT_ID, QUEUE_DATATYPE_ID, TASKS_STORAGE_ID]).toEqual([client.POOL_COMPONENT_ID, client.QUEUE_DATATYPE_ID, client.TASKS_STORAGE_ID]);
  });
});

describe('poolIdHere', () => {
  const g = globalThis as any;
  afterEach(() => {
    delete g.localStorage;
  });
  const storage = (items: Record<string, string>) => ({ getItem: (key: string) => items[key] ?? null, setItem: vi.fn(), removeItem: vi.fn() });

  // The pool host's own fallback id (pool-id.ts), made where localStorage cannot be used, is module state: each case has a fresh module.
  async function fresh() {
    vi.resetModules();
    return {
      client: (await import('./client.js')) as typeof client,
      poolId: await import('./browser/pool-id'),
    };
  }

  it("is this browser's pool id, as the pool host keeps it, and writes nothing", async () => {
    const { client } = await fresh();
    g.localStorage = storage({ [client.POOL_ID_KEY]: 'this-browser' });
    expect(client.poolIdHere()).toBe('this-browser');
    expect(g.localStorage.setItem).not.toHaveBeenCalled();
  });

  it('is the id the pool host made where it could not keep one, in the same page', async () => {
    const { client, poolId } = await fresh();
    expect(client.poolIdHere()).toBeNull();
    const made = poolId.browserPoolId(); // no localStorage: the host makes one for this page alone
    expect(client.poolIdHere()).toBe(made);
  });

  it('is null, and never throws, where there is none: no pool yet, no localStorage (Node, a worker), one that refuses, or an empty id', async () => {
    const { client } = await fresh();
    expect(client.poolIdHere()).toBeNull();
    g.localStorage = storage({});
    expect(client.poolIdHere()).toBeNull();
    g.localStorage = storage({ [client.POOL_ID_KEY]: '' });
    expect(client.poolIdHere()).toBeNull();
    g.localStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(client.poolIdHere()).toBeNull();
    g.localStorage = 'not a storage';
    expect(client.poolIdHere()).toBeNull();
  });
});

const PACKAGE = parseAutomergeUrl(generateAutomergeUrl()).documentId;
/** A made-up package, at heads `n`. */
const urlAt = (n: number) => stringifyAutomergeUrl({ documentId: PACKAGE, heads: encodeHeads([n.toString(16).padStart(64, '0')]) });
/** The task client as an installed package registers it, and some other plugin. */
const library = (importUrl: string): Description => ({ type: 'patchwork:library', id: 'tasks-next', name: 'Tasks client', importUrl });
const other = (id: string, importUrl: string): Description => ({ type: 'patchwork:tool', id, name: id, importUrl });

describe("a pool's registry, with its own library", () => {
  /** A realm's registries, and every registration of `tasks-next`, in order, by where it came from. */
  function realm() {
    const registries = new Map<string, PluginRegistry<any>>();
    const getRegistry = (type: string) => registries.get(type) ?? registries.set(type, new PluginRegistry()).get(type)!;
    const registered: string[] = [];
    // 'registered' is the registry's own event, not in its typings
    (getRegistry('patchwork:library') as any).on('registered', (plugin: any) => plugin.id === 'tasks-next' && registered.push(plugin.importUrl ?? 'own'));
    const agree = mirror(getRegistry, async (importUrl) => ({ from: importUrl }), [TASKS_LIBRARY]);
    const lookup = async () => {
      const plugin = await getRegistry('patchwork:library').loadWhenReady('tasks-next');
      return plugin.module === client ? 'own' : plugin.module.from;
    };
    return { getRegistry, registered, agree, lookup };
  }

  it('a lookup made before the first snapshot resolves to the pool’s own when it comes', async () => {
    const { agree, lookup } = realm();
    const asked = lookup();
    let settled = false;
    void asked.then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    agree([]);
    expect(await asked).toBe('own');
  });

  it('snapshots that change only other plugins leave the pool’s own registered once, and loaded', async () => {
    const { agree, lookup, registered, getRegistry } = realm();
    agree([]);
    expect(await lookup()).toBe('own');
    agree([other('a', urlAt(1))]);
    agree([other('a', urlAt(2)), other('b', urlAt(3))]);
    agree([]);
    expect(registered).toEqual(['own']);
    expect(getRegistry('patchwork:library').get('tasks-next')?.module).toBe(client);
  });

  it('an installed one updated to new heads replaces the earlier installed one, with nothing of the pool’s own between', async () => {
    const { agree, lookup, registered } = realm();
    const [one, two] = [urlAt(1), urlAt(2)];
    agree([library(one)]);
    expect(await lookup()).toBe(one);
    agree([library(two)]);
    expect(await lookup()).toBe(two);
    agree([library(two), other('x', urlAt(4))]);
    agree([other('x', urlAt(4))]);
    expect(await lookup()).toBe('own');
    expect(registered).toEqual([one, two, 'own']);
  });

  it('the same id under another type does not stand in for the library', async () => {
    const { agree, lookup } = realm();
    agree([other('tasks-next', urlAt(5))]);
    expect(await lookup()).toBe('own');
  });
});

describe("a Node run thread's registry, with a package on disk that registers tasks-next", () => {
  const dir = mkdtempSync(join(tmpdir(), 'tasks-client-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('gives the installed one while it is installed, and the pool’s own before and after', async () => {
    const installed = urlAt(7);
    mkdirSync(join(dir, 'dist'), { recursive: true });
    const entry = join(dir, 'dist', 'index.js');
    writeFileSync(entry, `export const plugins = [{ type: 'patchwork:library', id: 'tasks-next', name: 'Tasks client', load: async () => ({ from: 'disk' }) }];\n`);
    const agree = await pluginMirror([TASKS_LIBRARY]);
    const lookup = async () => (await threadRegistry('patchwork:library').loadWhenReady('tasks-next')).module;

    agree({ snapshot: [] });
    expect(await lookup()).toBe(client);

    agree({ snapshot: [library(installed)], packages: { [installed]: entry } });
    expect(await lookup()).toEqual({ from: 'disk' });
    expect(threadRegistry('patchwork:library').get('tasks-next')?.importUrl).toBe(installed);

    agree({ snapshot: [] });
    expect(await lookup()).toBe(client);
  });
});

describe("a browser run worker's registry, as it is made (pluginMirror in webworker-lib.ts)", () => {
  /** The page's modules through the import map, stood in for: the registry module, and the filesystem module as `filesystem` gives it. */
  const importMapWith = (filesystem: () => Promise<unknown>) =>
    vi.stubGlobal('self', {
      importShim: (name: string) =>
        name === '@inkandswitch/patchwork-plugins' ? Promise.resolve(registryModule) : name === '@inkandswitch/patchwork-filesystem' ? filesystem() : Promise.reject(new Error(`no ${name}`)),
    });
  const forget = () => void threadRegistry('patchwork:library').remove('tasks-next');
  beforeEach(forget);
  afterEach(() => {
    vi.unstubAllGlobals();
    forget();
  });

  it("with nothing installed, gives the pool's own build", async () => {
    importMapWith(async () => ({ importPluginFromFolderDocUrl: async () => ({ from: 'installed' }) }));
    const agree = await browserPluginMirror([TASKS_LIBRARY]);
    agree({ snapshot: [] });
    expect((await threadRegistry('patchwork:library').loadWhenReady('tasks-next')).module).toBe(client);
  });

  it("where the filesystem module cannot be had (it is needed only to load an installed package), still gives the pool's own build", async () => {
    importMapWith(() => Promise.reject(new Error('offline, not kept')));
    const agree = await browserPluginMirror([TASKS_LIBRARY]);
    agree({ snapshot: [] });
    expect((await threadRegistry('patchwork:library').loadWhenReady('tasks-next')).module).toBe(client);
  });
});
