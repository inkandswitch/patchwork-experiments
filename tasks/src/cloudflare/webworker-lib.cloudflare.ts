// What a run worker (../run-worker.ts) needs from wherever it is running (see
// ../webworker-lib.ts), for a Durable Object facet loaded from a Dynamic Worker
// on Cloudflare: the build (scripts/build-cloudflare.mjs) puts this file in
// that one's place.
//
// A facet is loaded with its task's code beside it (code.ts): the code is part
// of the Dynamic Worker's own modules, under task/, and task-entry.js names
// it. A Dynamic Worker cannot import anything it was not loaded with (no
// network, no eval), so that is the only code it can run.

import { Repo, initSubduction } from '@automerge/automerge-repo';
import { MessageChannelNetworkAdapter } from '@automerge/automerge-repo-network-messagechannel';
import type { PlaceSettings } from '../webworker-lib';
import { mirror } from '../registry-snapshot';
import { workerdPort } from './port';
import type { PluginsHere } from '../run-worker';

export type { PlaceSettings };

/** Module names resolve within the Dynamic Worker's own modules; there is no import map. */
export async function setUpImportMap(_importMap: unknown, _baseURI: string) {}

/**
 * A Repo for this facet, which reaches documents only through `link`, its end
 * of the pipe to the pool's Repo in the Durable Object that owns it (bridged
 * over RPC by run-facet.ts): its one network adapter, with no storage and no
 * socket.
 */
export async function getRepo(peerId: string, link: MessagePort, _place?: PlaceSettings) {
  await initSubduction();
  return new Repo({ network: [new MessageChannelNetworkAdapter(workerdPort(link))], peerId: peerId as any } as any) as any;
}

/**
 * The task's code, which this facet was loaded with. It was loaded for one
 * import URL, so any other is refused rather than run with the wrong code.
 */
export async function importModule(importUrl: string): Promise<any> {
  // @ts-ignore made beside this module when the facet is loaded (code.ts)
  const entry = await import('./task-entry.js');
  if (entry.importUrl !== importUrl) {
    throw new Error(`this facet was loaded with the code of ${String(entry.importUrl).slice(0, 120)}, not ${importUrl.slice(0, 120)}`);
  }
  return entry.module;
}

/**
 * This facet's plugin registry. Packages are not loaded into a Cloudflare
 * pool yet: an installed plugin is listed, and loading one says so. `own`
 * (the task client) is this build's, as everywhere.
 */
export async function pluginMirror(own: { type: string; id: string }[]): Promise<(plugins: PluginsHere) => void> {
  const registry = await import('@inkandswitch/patchwork-plugins');
  const agree = mirror(registry.getRegistry, async (importUrl) => {
    throw new Error(`a Cloudflare pool does not load packages yet (${importUrl})`);
  }, own);
  return (plugins) => agree(plugins.snapshot);
}
