// Ambsheets as a web page of its own: the same sheet as the Patchwork tool (../src), in a
// page that does for it what Patchwork does there. It keeps the documents (library.ts),
// shows the list of them (Shell.tsx), and is the sheet's host (../src/host.ts).
//
// `pnpm dev:site` runs it, and `pnpm build:site` builds it into ../static-dist, a folder
// that any static file server can serve from any path.

import { Repo } from '@automerge/automerge-repo';
import { BroadcastChannelNetworkAdapter } from '@automerge/automerge-repo-network-broadcastchannel';
import { IndexedDBStorageAdapter } from '@automerge/automerge-repo-storage-indexeddb';
import { render } from 'solid-js/web';
import type { Host } from '../src/host';
import { openLibrary } from './library';
import { onOtherCores, workerPool } from '../src/ui/pool';
import { Shell } from './Shell';
import './shell.css';

/** Where the url of the list of sheets is remembered. */
const SHELF = 'ambsheets:shelf';

// Documents live in this browser's IndexedDB. The only "network" is the browser's other
// tabs. (To let people work on a sheet together, live, a websocket adapter for a sync
// server would be added here: see the README.)
const repo = new Repo({
  storage: new IndexedDBStorageAdapter('ambsheets'),
  network: [new BroadcastChannelNetworkAdapter({ channelName: 'ambsheets' })],
});

const library = await openLibrary(repo, {
  get: () => localStorage.getItem(SHELF),
  set: (url) => localStorage.setItem(SHELF, url),
});

// One pool of workers for the page, whichever sheet is showing. (?cores=0 before the #
// does without it, to see what it is worth; another number is that many workers.)
const cores = Number(new URLSearchParams(location.search).get('cores') ?? NaN);
const sharing = onOtherCores(workerPool(Number.isInteger(cores) && cores >= 0 ? cores : undefined));
const host: Host = { sharing: () => sharing };

const root = document.getElementById('app')!;
root.textContent = '';
render(() => <Shell library={library} host={host} />, root);
