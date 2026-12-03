// A machine's pool, in a Node process: it serves task queues from a machine
// with no browser.
//
//   node dist-node/host.mjs --queue automerge:… [--queue automerge:…]…
//                           [--workers 1] [--sync wss://…] [--new-queue "title"]
//                           [--data-dir ~/.patchwork-tasks] [--name <host name>]
//                           [--code-dir <dir>] [--local automerge:<package>=<dir>]…
//                           [--has unix,ollama]… [--max-heap-mb 4096] [--modules automerge:…]
//                           [--contact automerge:…]
//                           [--verbose]
//
// It is an automerge peer, not a service: nothing listens on a port, so it
// runs the same on a laptop or on a server anywhere. The pool (../pool.ts)
// runs in this process's main thread with a Repo of its own, and each task's
// code runs in a worker thread it can end whatever the code is doing (see
// executor.ts), which reaches documents only through a pipe to this process's
// Repo (../pipe.ts): this Repo alone has the disk and the socket.
// --workers is how many run at once. --max-heap-mb is the
// most each thread's heap may grow to: a task that needs more ends its own
// thread, and its run is recorded lost, instead of ending this process.
//
// Everything is kept in --data-dir: the documents (pool/), code fetched
// from automerge (code/, unless --code-dir says), the pool's id (pool-id), and
// the running host's pid
// (host.pid). The id is what makes the runs this pool started its own after
// a restart: a host that comes back on the same directory records each run
// it no longer has as lost, and the task is taken again. One host to a
// directory; a second one refuses to start.
//
// A task says where its code is (see ../import-url.ts), and this host runs
// whatever the tasks of its queues name, with the privileges of its user.
//
// Code kept in automerge is fetched through the thread's pipe to this Repo and imported
// from the code directory (see package-files.ts). It runs in Node: it can
// import its neighbours and Node's own modules, not what a browser's import
// map would have given it.
//
//   --local automerge:<package>=<dir>   run that package's code from this
//                                       directory instead of fetching it
//
// For a machine that has the package checked out and installed: a solver's
// package, whose code imports its own source and its dependencies and drives
// programs installed beside it. A task names the package's code the way it
// always does; this host answers from its own copy, whichever version the
// task named.
//
// --has says what this machine has, as plain labels: a task that needs a
// label (`unix`, `ollama`, `gpu`) is taken only by a pool that has it, and
// waits until one serves its queue. Repeat it, or separate labels with
// commas. A host always has `node`, and `pool:<its id>`, so that work can
// need this machine in particular (the one that holds what an earlier run
// left on its disk).
//
// --new-queue makes a queue, prints its url, and serves it: for a machine
// that should have a queue of its own.
//
// --modules names a module-settings document: the packages installed on this
// host, as an account's are installed in a browser. The host runs core's
// ModuleWatcher on it, importing each package from disk (importPackage in
// webworker-lib.node.ts), and fills its plugin registry as a page's is
// filled; its threads are sent that registry's snapshot as they start and
// whenever it changes (../registry-snapshot.ts), so a task's code asks
// `getRegistry(type).load(id)` as page code does. What the host has kept of
// the document and its packages fills the registry with no network. A host
// without --modules has only what every pool registers itself: the task
// client, from this build.
//
// SIGINT or SIGTERM stops it: it takes nothing more, tells each run's code to
// stop ('stopping'), ends its thread GRACE_MS later if it has not, records
// each run as lost so that it is taken again, saves, and exits. If that has
// not happened within STOP_DEADLINE_MS the process exits anyway: a save that
// never settles must not keep a machine from shutting down. A second signal
// exits at once.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { Repo, initSubduction } from '@automerge/automerge-repo-node';
import { NodeFSStorageAdapter } from '@automerge/automerge-repo-storage-nodefs';
import type { AutomergeUrl } from '@automerge/automerge-repo/slim';
import { ModuleWatcher } from '@inkandswitch/patchwork-filesystem';
import { getAllRegistries, registerPlugins, unregisterPlugins } from '@inkandswitch/patchwork-plugins';
import { Pool, type Docs } from '../pool';
import { mayGive, ramLabels } from '../labels';
import { GRACE_MS } from '../task-rules.js';
import type { Queue } from '../datatype';
import { QUEUE_DATATYPE_ID } from '../ids';
import { pipe } from '../pipe';
import { DEFAULT_MAX_HEAP_MB, NodeExecutor } from './executor';
import { followRegistries } from '../registry-snapshot';
import { shareAutomerge } from './task-imports';
import { importPackage } from './webworker-lib.node';

const DEFAULT_SYNC_SERVER_URL = 'wss://subduction.sync.inkandswitch.com';
const AUTOMERGE_URL = /^automerge:[1-9A-HJ-NP-Za-km-z]{16,64}$/;

/** Long enough for the pool to give stopped code its grace, end it, save, and send what it saved: twice the grace and a little over. */
const STOP_DEADLINE_MS = 2 * GRACE_MS + 2_000;

interface Options {
  queues: string[];
  /** Packages to run from a directory here: `automerge:<package>` to an absolute path. */
  local: Record<string, string>;
  /** What this machine has, as labels; `node` always. */
  has: string[];
  /** Whose machine this is: the url of their contact document, if said. */
  contact: string | null;
  workers: number;
  sync: string;
  newQueue: string | null;
  dataDir: string;
  codeDir: string | null;
  name: string;
  maxHeapMb: number;
  /** The module-settings document naming the packages installed here. */
  modules: string | null;
  verbose: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    queues: [],
    local: {},
    has: ['node'],
    contact: null,
    workers: 1,
    sync: process.env.PATCHWORK_SYNC ?? DEFAULT_SYNC_SERVER_URL,
    newQueue: null,
    dataDir: join(homedir(), '.patchwork-tasks'),
    codeDir: null,
    name: hostname(),
    maxHeapMb: DEFAULT_MAX_HEAP_MB,
    modules: null,
    verbose: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`${flag} needs a value`);
      }
      return next;
    };
    switch (flag) {
      case '--queue':
        options.queues.push(value());
        break;
      case '--local': {
        const given = value();
        const at = given.indexOf('=');
        if (at < 0) {
          throw new Error('--local wants automerge:<package>=<directory>');
        }
        const packageUrl = given.slice(0, at);
        if (!AUTOMERGE_URL.test(packageUrl)) {
          throw new Error(`${packageUrl} isn't a package's automerge: url`);
        }
        options.local[packageUrl] = resolve(given.slice(at + 1));
        break;
      }
      case '--has':
        for (const label of value().split(',')) {
          const plain = label.trim();
          if (!mayGive(plain)) {
            // a label a pool gives itself (node, browser, pool:…, rules:…, ram:…) is not one to claim by hand
            throw new Error(`--has wants plain labels, separated by commas, such as --has unix,ollama ("${label}" is not one)`);
          }
          options.has.push(plain);
        }
        break;
      case '--contact':
        options.contact = value();
        if (!options.contact.startsWith('automerge:')) {
          throw new Error('--contact wants the automerge: url of a contact document, whose machine this is');
        }
        break;
      case '--workers':
        options.workers = Number(value());
        break;
      case '--sync':
        options.sync = value();
        break;
      case '--new-queue':
        options.newQueue = value();
        break;
      case '--data-dir':
        options.dataDir = resolve(value());
        break;
      case '--code-dir':
        options.codeDir = resolve(value());
        break;
      case '--name':
        options.name = value();
        break;
      case '--max-heap-mb':
        options.maxHeapMb = Number(value());
        break;
      case '--modules':
        options.modules = value();
        break;
      case '--verbose':
        options.verbose = true;
        break;
      default:
        throw new Error(`unknown option ${flag}`);
    }
  }
  for (const url of [...options.queues, ...(options.modules ? [options.modules] : [])]) {
    if (!AUTOMERGE_URL.test(url)) {
      throw new Error(`${url} isn't an automerge: url (a package's is given without its heads)`);
    }
  }
  if (!Number.isInteger(options.workers) || options.workers < 1) {
    throw new Error('--workers wants a whole number, 1 or more');
  }
  if (!Number.isInteger(options.maxHeapMb) || options.maxHeapMb < 16) {
    throw new Error('--max-heap-mb wants a whole number of megabytes, 16 or more');
  }
  if (options.queues.length === 0 && !options.newQueue) {
    throw new Error('say which queue to work on: --queue automerge:…, or --new-queue "a title"');
  }
  return options;
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: there is a process, someone else's
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
};

/**
 * Makes this process the one host on `dataDir`, or says why not. A pid file
 * left by a host that died is taken over. Returns how to let go.
 */
function holdDataDir(dataDir: string): () => void {
  const file = join(dataDir, 'host.pid');
  for (let tries = 0; ; tries++) {
    try {
      writeFileSync(file, `${process.pid}\n`, { flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw error;
      }
      if (tries > 0) {
        throw new Error(`another host has just started on ${dataDir}`);
      }
    }
    const pid = Number(readFileSync(file, 'utf8').trim());
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && isAlive(pid)) {
      throw new Error(
        `another host is running on ${dataDir} (pid ${pid}). Stop it first, or give this one a --data-dir of its own. If pid ${pid} is not a tasks host, delete ${file}.`,
      );
    }
    rmSync(file, { force: true }); // its host is gone
  }
  return () => {
    try {
      if (readFileSync(file, 'utf8').trim() === String(process.pid)) {
        rmSync(file, { force: true });
      }
    } catch {
      // gone already
    }
  };
}

/** The pool's id, made the first time this directory is used and the same ever after. */
function poolIdOf(dataDir: string): string {
  const file = join(dataDir, 'pool-id');
  try {
    const id = readFileSync(file, 'utf8').trim();
    if (id) {
      return id;
    }
  } catch {
    // not made yet
  }
  const id = crypto.randomUUID();
  writeFileSync(file, `${id}\n`);
  return id;
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const { dataDir } = options;
  mkdirSync(dataDir, { recursive: true });
  const release = holdDataDir(dataDir);
  process.on('exit', release);
  const poolId = poolIdOf(dataDir);

  await initSubduction();
  const repo = new Repo({
    network: [],
    storage: new NodeFSStorageAdapter(join(dataDir, 'pool')),
    subductionWebsocketEndpoints: [options.sync],
  } as any);

  const queues = [...options.queues];
  if (options.newQueue) {
    const queue = repo.create<Queue & { '@patchwork': { type: string } }>({
      '@patchwork': { type: QUEUE_DATATYPE_ID },
      title: options.newQueue,
      jobs: {},
    });
    await repo.flush([queue.documentId]);
    queues.push(queue.url);
    console.log(`made the queue "${options.newQueue}": ${queue.url}`);
  }

  const say = options.verbose ? (line: string) => console.log(`${new Date().toISOString()} ${line}`) : undefined;
  const codeDir = options.codeDir ?? join(dataDir, 'code');
  const executor = new NodeExecutor({
    script: new URL('./run-thread.mjs', import.meta.url),
    settings: { place: { codeDir, local: options.local } },
    link: () => {
      const { port1, port2 } = new MessageChannel();
      return { port: port2, end: pipe(repo as any, port1 as unknown as MessagePort) };
    },
    taskBytes: (taskUrl) => repo.export(taskUrl),
    say,
    maxHeapMb: options.maxHeapMb,
  });
  if (options.modules) {
    // A package's entry imports what carried code may (task-imports.ts).
    shareAutomerge();
    const entries = new Map<string, string>();
    new ModuleWatcher(
      repo as any,
      { user: options.modules },
      (importUrl, module) => Array.isArray(module?.plugins) && registerPlugins(module.plugins, importUrl),
      (_entry, importUrl) => unregisterPlugins(importUrl),
      async (urlAtHeads) => {
        const { module, entry } = await importPackage(repo, urlAtHeads, codeDir);
        entries.set(urlAtHeads, entry);
        return module;
      },
    );
    followRegistries({ getAllRegistries }, (snapshot) => {
      say?.(`plugins: ${snapshot.map((plugin) => `${plugin.type} ${plugin.id}`).join(', ') || 'none'}`);
      executor.plugins.set({ snapshot, packages: Object.fromEntries(snapshot.map((plugin) => [plugin.importUrl, entries.get(plugin.importUrl)!])) });
    });
  }

  const pool = new Pool({
    repo: repo as unknown as Docs,
    id: poolId,
    name: options.name,
    slots: options.workers,
    has: [...options.has, ...ramLabels(totalmem() / 2 ** 30)],
    contact: options.contact,
    executor,
    queues: queues as AutomergeUrl[],
  });

  console.log(
    `${options.name}: pool ${poolId}, ${options.workers} slot${options.workers === 1 ? '' : 's'} on ${queues.length} queue${queues.length === 1 ? '' : 's'}`,
  );
  // A pool on newer rules serving one of its queues: this host takes nothing from that queue while it does (RULES in task-rules.js).
  let outdated = '';
  setInterval(() => {
    const now = pool.outdated.join(', ');
    if (now !== outdated) {
      outdated = now;
      console.log(
        now
          ? `${options.name}: a newer version of tasks serves ${now}; this host takes nothing from it until it runs that version too`
          : `${options.name}: no newer version of tasks is heard any more; taking from every queue again`,
      );
    }
  }, 10_000).unref();
  for (const url of queues) {
    console.log(`  queue ${url}`);
  }
  console.log(`  has ${pool.has.join(', ')}`);
  if (options.modules) {
    console.log(`  packages from ${options.modules}`);
  }
  for (const [url, dir] of Object.entries(options.local)) {
    console.log(`  code from ${url} (from ${dir})`);
  }

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) {
      console.error(`${signal} again: exiting now`);
      process.exit(1);
    }
    stopping = true;
    console.log(`${signal}: stopping ${pool.busy} run${pool.busy === 1 ? '' : 's'}`);
    setTimeout(() => {
      console.error(`not stopped after ${STOP_DEADLINE_MS / 1000} s: exiting all the same`);
      process.exit(1);
    }, STOP_DEADLINE_MS).unref();
    try {
      await pool.stop();
      // sends the server what was saved, the runs' ends among it
      await repo.shutdown();
    } catch (error) {
      console.error('stopping:', error);
    }
    console.log('stopped');
    process.exit(0);
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
}

main().catch((error) => {
  console.error(error?.message ?? error);
  process.exit(2);
});
