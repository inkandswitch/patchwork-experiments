// Sharing the work of evaluating a sheet with the other people who have it open: what
// Patchwork, as a host, has to offer for that (see ../host.ts, and ../tool.tsx).
//
// This is optional twice over. It needs the Tasks package (patchwork-base's tasks/), which is looked for
// in Patchwork's plugin registry and never imported: where it isn't installed, none of
// this exists as far as the rest of the tool can tell, and the sheet is evaluated on this
// machine, with the help of its other cores (pool.ts). And where it is installed, nothing
// is shared until the person says so, for this sheet.
//
// How it works: the sheet's document names a task queue (made the first time anyone turns
// sharing on). A page that shares asks that queue for pieces of the sheet's work
// (model/share.ts decides when), and lends its browser to the queue for as long as the
// sheet is open in it, so that it does pieces for the others too. Nobody joins the queue
// for good: closing the sheet ends it. Saying yes is remembered in this browser, for
// this sheet, so that reopening it picks up where it was.

import { createEffect, createMemo, createSignal, onCleanup, untrack, type Accessor } from 'solid-js';
import type { AmbsheetDoc, AmbsheetHandle } from '../datatype';
import type { Sharing } from '../host';
import { asker, type PieceTasks, type ShareEnv } from '../model/share';
import { pagePool } from './pool';

/** The Tasks package's library, by its id in the registry. */
const TASKS_LIBRARY = 'tasks-next';
/** (Not a literal in the import below, so that nothing tries to find it when this is built or tested.) */
const PLUGINS = '@inkandswitch/patchwork-plugins';

/** A machine (a browser, usually) that is doing work for a queue. */
interface Serving {
  pool: string;
  slots: number;
}

/** As much of the Tasks package's client as is used here. */
interface Tasks extends PieceTasks {
  /** (`for`, the document the queue's work is for, is left out by a Tasks package from before it.) */
  makeQueue(repo: unknown, title: string, options?: { for?: string }): Promise<string>;
  lend(queueUrl: string): () => void;
  served(repo: unknown, queueUrl: string, onChange: (pools: Serving[]) => void): () => void;
  inSamePackage(fromUrl: string, path: string): string | null;
  // What a newer Tasks package has besides, and is used where it is there:
  /** A queue for a document's work, named by that document as it is titled now: it keeps no title of its own. */
  makeQueueFor?(repo: unknown, docUrl: string): Promise<string>;
  /** Says, on a queue made before queues could say it, which document its work is for. */
  markQueueFor?(repo: unknown, queueUrl: string, docUrl: string): Promise<void>;
  /** This browser's pool, by its id (null: it has none yet). */
  poolIdHere?(): string | null;
}

/** What the Tasks package must have for the work to be shared: an older one, without the rest, will do. */
const USED = ['doWork', 'findWhenThere', 'makeQueue', 'lend', 'served', 'inSamePackage'] as const;

/** The Tasks package's client, once it is installed here. Never, where there is no registry, or it is too old. */
async function tasksClient(): Promise<Tasks> {
  const { getRegistry } = await import(/* @vite-ignore */ PLUGINS);
  const { module } = await getRegistry('patchwork:library').loadWhenReady(TASKS_LIBRARY);
  if (!USED.every((name) => typeof module?.[name] === 'function')) {
    throw new Error('The Tasks package installed here cannot share work on a queue.');
  }
  return module as Tasks;
}

/**
 * Where the code that works a piece out is (model/piece-task.ts, built next to this
 * module), named so that any machine with this package can import it. From a package
 * kept in Automerge that is its path in the package; from anywhere else (a dev server)
 * it is a plain url, which only this browser can reach.
 */
function pieceCode(tasks: Tasks): string {
  const url = import.meta.url.replace(/[^/]*$/, 'piece-task.js');
  const { pathname } = new URL(url);
  const slash = pathname.indexOf('/', 1);
  return (slash < 0 ? null : tasks.inSamePackage(url, pathname.slice(slash + 1))) ?? url;
}

const remembered = (url: string | undefined) => {
  try {
    return url !== undefined && localStorage.getItem('ambsheet-share:' + url) === 'yes';
  } catch {
    return false;
  }
};

const remember = (url: string | undefined, yes: boolean) => {
  try {
    if (url === undefined) return;
    if (yes) localStorage.setItem('ambsheet-share:' + url, 'yes');
    else localStorage.removeItem('ambsheet-share:' + url);
  } catch {
    // (it will be asked again next time)
  }
};

/** `repo` is the Repo the sheet is in, where Patchwork gives one. */
export function createSharing(handle: AmbsheetHandle, repo: unknown, doc: Accessor<AmbsheetDoc | undefined>): Sharing {
  const [tasks, setTasks] = createSignal<Tasks | null>(null);
  const [wanted, setWanted] = createSignal(remembered(handle.url));
  const [pools, setPools] = createSignal<Serving[]>([]);
  const [problem, setProblem] = createSignal<string | null>(null);

  let open = true;
  onCleanup(() => (open = false));
  if (repo) {
    tasksClient().then(
      (client) => open && setTasks(() => client),
      () => {}, // no Tasks package: there is nothing to share with
    );
  }

  // (Memos, so that what follows them is done again when the queue changes or sharing is
  // turned on or off, and not whenever anything else in the document changes: a filter,
  // a cell. Lending again would have this browser's pool start over as a newcomer.)
  const queue = createMemo(() => {
    const url = doc()?.taskQueue;
    return typeof url === 'string' ? url : null;
  });
  /** True while this page shares the sheet's work: asks for pieces, and does pieces. */
  const on = createMemo(() => tasks() !== null && wanted() && queue() !== null);

  // Who is doing work for the queue is listened to whenever there is a queue, so that
  // someone who hasn't joined sees that others are at it. Lending this browser to it is
  // only while sharing is on.
  createEffect(() => {
    const [client, url] = [tasks(), queue()];
    setPools([]);
    if (!client || !url) return;
    try {
      onCleanup(client.served(repo, url, setPools));
    } catch {
      // (a queue that can't be listened to is found out about when it is joined)
    }
  });
  createEffect(() => {
    const [client, url] = [tasks(), queue()];
    if (!client || !url || !on()) return;
    try {
      onCleanup(client.lend(url));
    } catch (error) {
      // (a document that names something that is no queue, say)
      setProblem(error instanceof Error ? error.message : String(error));
      setWanted(false);
    }
  });
  // The queue says which document its work is for, so that the Tasks package can name it
  // by the sheet (by its title as it is now, not as it was when the queue was made). A
  // queue made before queues could say so is told, once, by whoever shares it next.
  const marked = new Set<string>();
  createEffect(() => {
    const [client, url, sheet] = [tasks(), queue(), handle.url];
    if (!client || !url || !sheet || !on() || typeof client.markQueueFor !== 'function' || marked.has(url)) return;
    marked.add(url);
    // (it is only a name: if it can't be said now, it is said next time)
    Promise.resolve()
      .then(() => client.markQueueFor!(repo, url, sheet))
      .catch(() => {});
  });

  async function turnOn() {
    const client = tasks();
    if (!client) return;
    setProblem(null);
    try {
      if (queue() === null) {
        // The queue is named by the sheet, as the sheet is titled now: it keeps no name of
        // its own, which a rename would leave behind. A Tasks package from before that is
        // given one, as it needs (the sheet's title now: what the queue is called where the
        // sheet can't be read).
        const made =
          typeof client.makeQueueFor === 'function' && handle.url
            ? await client.makeQueueFor(repo, handle.url)
            : await client.makeQueue(repo, `Work on “${untrack(doc)?.title || 'an ambsheet'}”`, { for: handle.url });
        // (if someone else turned sharing on in the meantime, theirs is the sheet's queue)
        handle.change((d) => {
          if (typeof d.taskQueue !== 'string') d.taskQueue = made;
        });
      }
      remember(handle.url, true);
      setWanted(true);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  }

  function turnOff() {
    remember(handle.url, false);
    setWanted(false);
  }

  // What model/share.ts asks with: the others, while the work is shared with them (this
  // browser is then one of the machines that do pieces, so its cores are not left out),
  // and until then the other cores of this machine. (Read outside of any tracking: it is
  // called from callbacks, whenever the evaluation has something new to say.)
  //
  // What comes back is credited to the others only when another machine did it: a piece
  // this browser's own pool did is this machine's work (see asker). Where the Tasks
  // package can't say which pool is this browser's, all of it is the others'.
  const others: ShareEnv = {
    slots: () => untrack(pools).reduce((sum, pool) => sum + pool.slots, 0),
    ask: (piece, k) => {
      const client = untrack(tasks)!;
      const here = () => (typeof client.poolIdHere === 'function' ? client.poolIdHere() : null);
      return asker(client, repo, untrack(queue)!, pieceCode(client), here)(piece, k);
    },
  };
  const cores = pagePool();
  const env: ShareEnv = {
    slots: () => (untrack(on) ? others : cores).slots(),
    ask: (piece, k) => (untrack(on) ? others : cores).ask(piece, k),
  };

  return {
    /** True where there is someone to share with: the Tasks package is installed here. */
    available: () => tasks() !== null,
    on,
    turnOn,
    turnOff,
    /**
     * How many other machines are doing work for this sheet right now (this one not
     * counted). This browser's pool is told apart by its id, so it is left out whether or
     * not it is heard yet (it says nothing for its first moments on a queue, and nothing
     * while it is paused). A Tasks package that can't say which pool is this browser's
     * counts this one in, while sharing is on.
     */
    others: () => {
      const list = pools();
      const client = tasks();
      const here = typeof client?.poolIdHere === 'function' ? client.poolIdHere() : null;
      return here !== null ? list.filter((pool) => pool.pool !== here).length : Math.max(0, list.length - (on() ? 1 : 0));
    },
    /** Why sharing could not be turned on, in words (or null). */
    problem,
    env,
  };
}
