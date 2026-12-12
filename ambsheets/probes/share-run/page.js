// The probe page's side (see index.html, and ../share-run.mjs): a Repo as the site would
// make it, an account, the frame's tool-storage provider, and `window.probe`, with which
// the harness installs the Tasks package (or doesn't), opens an ambsheet with the built
// tool, and reads what the tool shows.
import { Repo } from '@automerge/automerge-repo/slim';
import { IndexedDBStorageAdapter } from '@automerge/automerge-repo-storage-indexeddb';
import { initializeWasm } from '@automerge/automerge/slim';
import { initSync } from '@automerge/automerge-subduction/slim';
import { getRegistry, registerPlugins } from '@inkandswitch/patchwork-plugins';

const [automergeWasm, subductionWasm] = await Promise.all([
  fetch('/automerge.wasm').then((r) => r.arrayBuffer()),
  fetch('/subduction.wasm').then((r) => r.arrayBuffer()),
]);
initSync(new Uint8Array(subductionWasm));
await initializeWasm(new Uint8Array(automergeWasm));

// Nothing listens at this address: no document leaves this machine. The tabs of the
// profile share a database and a heads channel, as a site's tabs do.
const repo = new Repo({
  storage: new IndexedDBStorageAdapter('stand-in-site'),
  peerId: `probe-tab-${crypto.randomUUID()}`,
  subductionWebsocketEndpoints: ['ws://127.0.0.1:9'],
  headsChannel: 'patchwork-tasks-heads',
  enableRemoteHeadsGossiping: true,
});

const accountUrl = localStorage.getItem('tinyPatchworkAccountUrl');
if (accountUrl) window.accountDocHandle = await repo.find(accountUrl);

// The frame's tool-storage provider (as in the Tasks package's probes/browser-run/page.js).
document.addEventListener('patchwork:subscribe', (event) => {
  const { selector, port } = event.detail ?? {};
  if (selector?.type !== 'patchwork:tool-storage' || typeof selector.toolId !== 'string' || !selector.toolId) return;
  event.stopPropagation();
  let alive = true;
  port.onmessage = (message) => {
    if (message.data?.type === 'unsubscribe' && alive) {
      alive = false;
      port.close();
    }
  };
  const account = window.accountDocHandle;
  if (!account) return;
  const { toolId } = selector;
  if (!account.doc()?.toolStorage?.[toolId]) {
    const made = repo.create({ '@patchwork': { type: 'patchwork:tool-storage' } });
    account.change((doc) => {
      if (!doc.toolStorage) doc.toolStorage = {};
      if (!doc.toolStorage[toolId]) doc.toolStorage[toolId] = made.url;
    });
  }
  if (alive) port.postMessage({ type: 'change', value: account.doc().toolStorage[toolId] });
});

const posOf = (addr) => ({ col: addr.charCodeAt(0) - 65, row: parseInt(addr.slice(1), 10) - 1 });
let handle = null;
let close = null;

window.probe = {
  repo,

  async makeAccount() {
    const account = repo.create({});
    await repo.flush();
    localStorage.setItem('tinyPatchworkAccountUrl', account.url);
    window.accountDocHandle = account;
    return account.url;
  },

  /** Installs the built Tasks package as a site would: its plugins registered, its background components mounted. */
  async installTasks() {
    const { plugins } = await import('/dist/index.js');
    registerPlugins(plugins, location.origin + '/dist/index.js');
    for (const plugin of plugins.filter((p) => p.type === 'patchwork:component' && p.tags?.includes('background'))) {
      const element = document.createElement('div');
      element.style.display = 'contents';
      element.repo = repo;
      document.body.append(element);
      (await plugin.load())(element, repo);
    }
    return getRegistry('patchwork:library').has('tasks-next');
  },

  /** A new ambsheet with these cells and filters; its url. */
  async makeSheet(cells, filters) {
    const { plugins } = await import('/ambsheets/index.js');
    const datatype = await plugins.find((p) => p.type === 'patchwork:datatype').load();
    const sheet = repo.create({});
    sheet.change((doc) => {
      datatype.init(doc);
      for (const [addr, text] of Object.entries(cells)) {
        const { row, col } = posOf(addr);
        doc.data[row][col] = text;
      }
      if (filters) doc.filters = filters;
    });
    await repo.flush();
    return sheet.url;
  },

  /** Opens a sheet with the built tool, as Patchwork does: the Repo is on the element. */
  async open(url) {
    const { plugins } = await import('/ambsheets/index.js');
    const tool = await plugins.find((p) => p.type === 'patchwork:tool').load();
    handle = await repo.find(url);
    const element = document.createElement('div');
    element.id = 'sheet';
    element.style.cssText = 'position: fixed; inset: 0;';
    element.repo = repo;
    document.body.append(element);
    const cleanup = tool(handle, element);
    close = () => (cleanup(), element.remove());
    return true;
  },

  close() {
    close?.();
    close = null;
  },

  /**
   * What the sheet shows: the answer above the grid (its words, and what kind it is), the
   * status bar's story and who it credits, the sharing control's words (null where there
   * is none), and what the document holds: its queue, and the answers it keeps.
   */
  shown() {
    const sheet = document.querySelector('#sheet');
    const status = sheet?.querySelector('footer.status');
    const answer = sheet?.querySelector('.answer');
    const kind = answer?.dataset.kind ?? null;
    return {
      summary: status?.querySelector('.summary')?.textContent ?? null,
      answer: answer?.querySelector('.answer-text')?.textContent ?? null,
      kind,
      busy: !!status?.querySelector('.story .progress') || kind === 'searching' || !!answer?.querySelector('.progress.counting'),
      sharing: status?.querySelector('.sharing')?.textContent ?? null,
      // who is credited with what came from pieces: this computer's other cores, or the others sharing
      byCores: status?.querySelector('.story .credit')?.textContent ?? null,
      byOthers: status?.querySelector('.credit.by-others')?.textContent ?? null,
      queue: handle?.doc()?.taskQueue ?? null,
      answers: JSON.parse(JSON.stringify(handle?.doc()?.answers ?? null)),
    };
  },

  press(text) {
    const button = [...document.querySelectorAll('#sheet button')].find((b) => b.textContent.trim().startsWith(text));
    button?.click();
    return !!button;
  },

  setCell(addr, text) {
    const { row, col } = posOf(addr);
    handle.change((doc) => (doc.data[row][col] = text));
  },

  setFilters(filters) {
    handle.change((doc) => (doc.filters = filters));
  },

  /** Has the page take the machine for one of this many cores (before a sheet is first opened: that is when its pool is made). */
  cores(n) {
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => n, configurable: true });
  },

  /** Forgets the answers that the document keeps, so that the next count is counted. */
  forget() {
    handle.change((doc) => delete doc.answers);
  },

  setEvaluation(evaluation) {
    handle.change((doc) => (doc.evaluation = evaluation));
  },

  /** What the sheet's queue lists now: each task's key. */
  async listed() {
    const url = handle?.doc()?.taskQueue;
    return url ? Object.keys((await repo.find(url)).doc()?.jobs ?? {}) : [];
  },

  /** How many pools serve the sheet's queue now (this browser's, once it has joined). */
  async serving() {
    const url = handle?.doc()?.taskQueue;
    if (!url) return 0;
    const tasks = await library();
    return new Promise((resolve) => {
      let heard = 0;
      const stop = tasks.served(repo, url, (pools) => (heard = pools.length) > 0 && resolve(heard));
      // (what was last heard, if nobody is heard for a while)
      setTimeout(() => (stop(), resolve(heard)), 1_000);
    });
  },

  /**
   * Starts keeping every task that the sheet's queue lists from now on (a piece's task is
   * listed only until it ends, which can be soon), and what is heard of how far along each
   * one is, as the Tasks package's pages would hear it.
   */
  async watchTasks() {
    seen?.stop();
    const url = handle?.doc()?.taskQueue;
    if (!url) return false;
    const tasks = await library();
    const queue = await repo.find(url);
    const kept = new Map();
    const unwatch = [];
    const look = () => {
      for (const [key, entry] of Object.entries(queue.doc()?.jobs ?? {})) {
        if (kept.has(entry.taskUrl)) continue;
        const task = { key, taskUrl: entry.taskUrl, progress: [] };
        kept.set(entry.taskUrl, task);
        const hear = (view) => {
          if (view.progress === null || view.progress === undefined) return;
          const said = JSON.stringify(tasks.progressParts ? tasks.progressParts(view.progress) : view.progress);
          if (task.progress.at(-1) !== said && task.progress.length < 40) task.progress.push(said);
        };
        unwatch.push(tasks.watch(repo, url, key, hear, { from: entry.taskUrl, only: true }));
      }
    };
    queue.on('change', look);
    look();
    seen = { url, kept, stop: () => (queue.off('change', look), unwatch.forEach((stop) => stop())) };
    return true;
  },

  /**
   * The tasks kept since watchTasks: each one's title, the pools that did it, and what was
   * heard of how far along it was; and which document the queue says its work is for, and
   * which pool is this browser's.
   */
  async seenTasks() {
    if (!seen) return null;
    seen.stop();
    const tasks = await library();
    const found = [];
    for (const { taskUrl, progress } of seen.kept.values()) {
      const doc = (await repo.find(taskUrl)).doc();
      const runs = doc?.runs ?? [];
      found.push({
        title: doc?.title ?? null,
        doneBy: runs.filter((run) => run.status === 'succeeded').map((run) => run.pool),
        progress,
      });
    }
    return { for: (await repo.find(seen.url)).doc()?.for ?? null, here: tasks.poolIdHere?.() ?? null, tasks: found };
  },
};

/** The tasks being kept (see watchTasks). */
let seen = null;
/** The Tasks package's library, once it is installed. */
const library = async () => (await getRegistry('patchwork:library').loadWhenReady('tasks-next')).module;
