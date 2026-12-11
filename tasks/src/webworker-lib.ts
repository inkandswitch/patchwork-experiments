import type { Repo } from '@automerge/automerge-repo/slim';
import { CannotLoadHere, onOrigin } from './import-url';
import { mirror } from './registry-snapshot';
import type { PluginsHere } from './run-worker';

// This file is what a run worker (run-worker.ts) needs from wherever it is
// running: a Repo, and a way to load a task's code. This one is a browser's.
// A Node process brings its own in this file's place (see src/node), and the
// run worker itself is the same code in both.

/** Where, in Node, a run thread finds code. */
export interface PlaceSettings {
  /** Where code fetched from automerge is written (see node/package-files.ts). */
  codeDir?: string;
  /** Packages whose code is run from a directory here: `automerge:<package>` to a path. */
  local?: Record<string, string>;
}

/**
 * Imports a task's code from its import URL, bare specifiers in it resolved
 * by the page's import map. Code kept in automerge is fetched from this
 * site's own service worker, whichever site the URL was made on (see
 * import-url.ts).
 */
export const importModule = async (importUrl: string): Promise<any> => {
  if (/^file:/i.test(importUrl)) {
    // A process on the machine that has the file can: the task is declined here, not failed.
    throw new CannotLoadHere(`a browser cannot import a file on a machine's disk: ${importUrl.slice(0, 120)}`);
  }
  return (self as any).importShim(onOrigin(importUrl, self.location.origin));
};

/**
 * This worker's plugin registry, the one a task's code gets by importing
 * `@inkandswitch/patchwork-plugins` through the page's import map, made to
 * agree with each snapshot it is handed. Core's package loader resolves
 * HTTP packages and pinned Automerge packages as it does on the page.
 * The module is imported on first use, so `own`,
 * which stands where nothing installed has its type and id (`mirror`), needs
 * only the registry's.
 */
export async function pluginMirror(own: { type: string; id: string }[]): Promise<(plugins: PluginsHere) => void> {
  const registry = await (self as any).importShim('@inkandswitch/patchwork-plugins');
  const agree = mirror(registry.getRegistry, async (importUrl, type, id) =>
    (await (self as any).importShim('@inkandswitch/patchwork-filesystem')).importPluginFromPackage(importUrl, type, id), own);
  return ({ snapshot }) => agree(snapshot);
}

let importMapReady: Promise<void> | null = null;

/**
 * Gives this worker the page's import map, through es-module-shims (a worker
 * has no import map of its own). The shim is carried in this package, built
 * into a file beside the worker's, so a pool or a run worker starts with
 * nothing fetched from the network: the shim comes with the worker, and the
 * Repo's modules and wasm (getRepo) from what the page's import map names
 * and its origin serves, as the page's own do.
 */
export async function setUpImportMap(importMap: any, baseURI: string) {
  if (!importMapReady) {
    importMapReady = (async () => {
      try {
        console.log('importing es-module-shims...');
        await import('es-module-shims/wasm');
        console.log('done');
      } catch (error) {
        console.error('failed to import es-module-shims:', error);
        throw error;
      }

      (self as any).importShim.addImportMap(resolveImportMap(importMap, baseURI));
    })();
  }

  await importMapReady;
}

/** The page's import map with every address in it (each scope's own included) made absolute against `baseURI`; one that will not resolve is kept as it is. */
function resolveImportMap(importMap: any, baseURI: string) {
  const resolve = (address: string, what: string) => {
    try {
      return new URL(address, baseURI).href;
    } catch (e) {
      console.warn(`failed to resolve ${what}`, e);
      return address;
    }
  };
  const resolveAll = (map: any, entry: (key: string) => string) =>
    Object.fromEntries(Object.entries(map).map(([key, value]) => [key, resolve(value as any, `${entry(key)}: ${value}`)]));
  const resolvedImportMap: any = {};

  if (importMap.imports) {
    resolvedImportMap.imports = resolveAll(importMap.imports, (key) => `import map entry ${key}`);
  }

  if (importMap.scopes) {
    resolvedImportMap.scopes = {};
    for (const [scopeKey, scopeMap] of Object.entries(importMap.scopes)) {
      resolvedImportMap.scopes[resolve(scopeKey, `scope key ${scopeKey}`)] = resolveAll(scopeMap, (key) => `scope entry ${scopeKey}[${key}]`);
    }
  }

  console.log('Import map configured from main thread', resolvedImportMap);
  return resolvedImportMap;
}

/**
 * A Repo for this worker, which reaches documents only through `link`, its
 * end of the pipe to its host's Repo (pipe.ts): that is its one network
 * adapter, and it has no storage and no socket. What it keeps is kept by the
 * host's Repo, which sends it on.
 *
 * `_place` is the Node build's (node/webworker-lib.node.ts); a page has no use for it.
 *
 * No `signer`, on purpose: the Repo makes itself a new identity each time. The
 * tabs on an origin all sign as one peer, and a worker that did the same would
 * be relying on the server to pass a peer's ephemeral messages back to that
 * same peer's other connections. As a peer of its own it is to the host's
 * Repo what another machine would be.
 */
export async function getRepo(peerId: string, link: MessagePort, _place?: PlaceSettings) {
  // its modules, resolved by the import map, which its callers have set up first (setUpImportMap)
  const [automerge, { Repo }, { MessageChannelNetworkAdapter }, subduction] = await Promise.all([
    (self as any).importShim('@automerge/automerge/slim'),
    (self as any).importShim('@automerge/automerge-repo/slim'),
    (self as any).importShim('@automerge/automerge-repo-network-messagechannel'),
    (self as any).importShim('@automerge/automerge-subduction/slim'),
  ]);

  const [automergeWasm, subductionWasm] = await Promise.all([
    // the site's, at its root: against the origin, since a worker started from a blob has no path to resolve '/' against
    fetch(new URL('/automerge.wasm', self.location.origin)).then((r) => r.arrayBuffer()),
    fetch(new URL('/subduction.wasm', self.location.origin)).then((r) => r.arrayBuffer()),
  ]);

  subduction.initSync(new Uint8Array(subductionWasm));
  await automerge.initializeWasm(new Uint8Array(automergeWasm));
  console.log('Automerge & Subduction WASM initialized');

  const repo: Repo = new Repo({
    peerId: peerId as any,
    network: [new MessageChannelNetworkAdapter(link)],
    enableRemoteHeadsGossiping: true,
  });

  (globalThis as any).repo = repo;

  return repo;
}
