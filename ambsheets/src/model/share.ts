// Sharing the work of an evaluation: deciding when a piece of it (pieces.ts) is worth
// asking someone else for, asking, and adding what comes back.
//
// The evaluation that goes on here is never held up by any of this, or changed by it: it
// draws its own scenarios as it always does. What is here only watches how that is going
// and, when there is a lot left to do, asks for pieces of it. Whatever arrives is added,
// and the evaluation here has that much less to do. If nothing ever arrives (nobody is
// there, or something went wrong), the evaluation finishes by itself, as before.
//
// This file knows nothing of how a piece gets done elsewhere. It is handed an `ask` (see
// asker, at the end, which is the one that uses the Tasks package).

import type { Piece } from './pieces';
import { pieceName, unpack } from './pieces';
import { pieceTitle } from './piece-words';
import type { PieceTaskResult } from './piece-task';
import type { Found } from './remote';

/** A piece that has been asked for. */
export interface Asked {
  /** What it found, or null if nothing will come of it (which is nobody's fault). Rejects if it went wrong. */
  found: Promise<Found | null>;
  /**
   * Says that what it finds is no longer wanted here. `stale` says more: that it is no
   * good to anyone any more (the sheet has changed), so it should be stopped even if it
   * is being worked on.
   */
  drop(stale: boolean): void;
  /**
   * True for a piece handed out to the people the work is shared with (through the Tasks
   * package: see asker), as opposed to one given to this machine's other cores.
   */
  shared?: boolean;
}

export interface ShareEnv {
  /** Asks for a piece: the `k`-th of its work (the first is 0), which is said to whoever does it. */
  ask(piece: Piece, k?: number): Asked;
  /** How many pieces can be worked on at once by whoever is there to do them (0: nobody is). */
  slots(): number;
  now?(): number;
}

/** How some work stands here. */
export interface Progress {
  /** Scenarios so far, of which `helped` came from pieces... */
  n: number;
  helped: number;
  /** ...and how many there are to be. */
  target: number;
  done: boolean;
}

/**
 * Whether pieces of some work are worth handing out: 'yes', 'no' (it was found to be
 * quick enough to do here), or 'unknown' (it hasn't gone on long enough to tell, and no
 * work of its kind has before it).
 */
export type Worth = 'yes' | 'no' | 'unknown';

/**
 * How much of some work has been handed out to the people it is shared with: what the
 * person is told of it. (Pieces given to this machine's other cores are not counted.)
 *
 * What is told of some work stands until the work after it has something of its own to
 * tell: so that an edit, or a slider that is dragged, doesn't have it say something
 * else for a moment, every time, before it says the same again.
 */
export interface Handed {
  /** Pieces of the work that is going on (or last went on) handed out so far... */
  asked: number;
  /** ...of which this many have not come back yet. */
  out: number;
  /**
   * Whether pieces of it are worth handing out, going by how it has gone (and before that
   * is known, by how the work of its kind before it went). Null where there is no work.
   */
  worth: Worth | null;
}

export const NOTHING_HANDED: Handed = { asked: 0, out: 0, worth: null };

/** Which of two verdicts wins, when kinds of work are taken together. */
const weight = (worth: Worth | null) => (worth === null ? 0 : { no: 1, unknown: 2, yes: 3 }[worth]);

/**
 * Several kinds of work, taken together: worth handing out if any of them is, and quick
 * enough to do here only if all of them that there are, are.
 */
export function together(all: Handed[]): Handed {
  return all.reduce(
    (sum, one) => ({
      asked: sum.asked + one.asked,
      out: sum.out + one.out,
      worth: weight(one.worth) > weight(sum.worth) ? one.worth : sum.worth,
    }),
    NOTHING_HANDED,
  );
}

/** Work is left alone for this long: most of it is over before a piece could even be asked for. */
export const WAIT_MS = 1_000;
/**
 * A piece is asked for only if working it out here would take at least this long.
 * Asking has a cost that doesn't depend on the piece (it is listed, taken, started, and
 * what it found is carried back: a few hundred milliseconds in all), so a piece that
 * this machine does in less is quicker done here.
 */
export const MIN_PIECE_MS = 400;

/**
 * One kind of work (the sampling of a sheet, or a search for scenarios that match its
 * filters) whose pieces are asked for while it goes on.
 */
export class SharedWork {
  private make: ((k: number) => Piece | null) | null = null;
  private size = 0;
  /** Which work this is: what arrives for work that is over is not added. */
  private work = 0;
  /** The next piece to ask for. */
  private next = 0;
  private readonly out = new Set<Asked>();
  /** When the stretch of work that is going on began, and how many scenarios had been drawn here by then. */
  private since: { at: number; own: number } | null = null;
  /** How the work stood when it was last seen (with what has arrived since added). */
  private last: Progress | null = null;
  /** Set when a piece went wrong: no more are asked for until the work changes. */
  private broken = false;
  /**
   * Whether the work before this turned out to be worth asking for pieces of. If it did,
   * this work's are asked for at once (it is most likely the same sheet, a little changed).
   */
  private eager = false;
  /** Whether work of this kind has gone on long enough here to tell if it is worth asking for pieces of. */
  private judged = false;
  /** Whether there is work to tell of: false before the first, and once forgotten. */
  private tellsOf = false;
  /**
   * How many pieces have been handed out to the people the work is shared with, of the
   * work `handedOf` (the work that is going on, or one before it: see Handed).
   */
  private handedOut = 0;
  private handedOf = -1;
  /** What was last told of that. */
  private told = NOTHING_HANDED;

  constructor(
    private readonly env: ShareEnv,
    /** What to do with what the k-th piece found. */
    private readonly add: (found: Found, k: number) => void,
    /** Told whenever how much of the work is handed out changes. */
    private readonly onHanded?: (handed: Handed) => void,
  ) {}

  /** How much of the work that is going on (or last went on) has been handed out. */
  handed(): Handed {
    if (!this.tellsOf) return NOTHING_HANDED;
    let out = 0;
    for (const asked of this.out) if (asked.shared) out++;
    return { asked: this.handedOut, out, worth: this.eager ? 'yes' : this.judged ? 'no' : 'unknown' };
  }

  private tell(): void {
    const [now, was] = [this.handed(), this.told];
    if (now.asked === was.asked && now.out === was.out && now.worth === was.worth) return;
    this.onHanded?.((this.told = now));
  }

  private now = () => this.env.now?.() ?? Date.now();

  /**
   * New work, in pieces of `size` scenarios: `make(k)` describes the k-th (null, when
   * there are no more pieces than that to the work). Whatever was
   * asked for the work before is let go of. `stale` says that the work before is no good
   * to anyone any more (the sheet changed, as opposed to this page wanting other samples
   * of the same sheet), so its pieces are stopped wherever they are being worked on.
   *
   * Work that follows work that was worth sharing (an edit to a sheet that is slow to
   * sample, say) has its pieces asked for at once, without the wait. So has work that is
   * `long` for certain: a count of many blocks, whose length is known before it begins.
   */
  begin(size: number, make: (k: number) => Piece | null, stale: boolean, long = false): void {
    this.stop(stale);
    this.make = make;
    this.size = size;
    this.eager ||= long;
    this.tellsOf = true;
    this.tell();
  }

  /**
   * The work is over (or has changed): nothing more is asked for, and nothing that arrives
   * is added. (What was handed out of it is still told, until other work has more to tell.)
   */
  end(stale: boolean): void {
    this.stop(stale);
    this.tell();
  }

  /**
   * As end, and there is no more work of this kind to tell of until some begins: none is
   * to follow (the filters call for no search, say). Only what is told is changed by this,
   * not when pieces of the next work are asked for.
   */
  forget(stale = false): void {
    this.stop(stale);
    this.tellsOf = false;
    this.handedOut = 0;
    this.tell();
  }

  /** The work that is going on was found to be quick enough to do here (and so is told). */
  private foundQuick(): void {
    this.eager = false;
    this.judged = true;
    // (what was handed out of the work before it no longer stands, if none of this was)
    if (this.handedOf !== this.work) this.handedOut = 0;
  }

  private stop(stale: boolean): void {
    this.letGo(stale);
    this.work++;
    this.make = null;
    this.last = null;
    this.next = 0;
    this.broken = false;
  }

  private letGo(stale: boolean): void {
    for (const asked of this.out) asked.drop(stale);
    this.out.clear();
    this.since = null;
  }

  /** Called whenever how the work stands here is known anew: asks for pieces, if that would help. */
  seen(progress: Progress): void {
    this.look(progress);
    this.tell();
  }

  private look(progress: Progress): void {
    const { n, helped, target, done } = (this.last = progress);
    if (!this.make || this.broken) return;
    const [now, own] = [this.now(), n - helped];
    if (done) {
      if (!this.since || now - this.since.at < WAIT_MS) this.foundQuick();
      // (more may be wanted of the same work later: a run can be asked for more samples)
      this.letGo(false);
      return;
    }
    if (!this.since || own < this.since.own) this.since = { at: now, own };
    const elapsed = now - this.since.at;
    if (elapsed < WAIT_MS && !this.eager) return;
    // How long a piece would take here, going by how the work has gone so far. (Work that
    // has produced nothing in all this time is slow enough.)
    const drawn = own - this.since.own;
    const quick = drawn > 0 && (this.size * elapsed) / drawn < MIN_PIECE_MS;
    if (elapsed >= WAIT_MS) {
      if (quick) this.foundQuick();
      else [this.eager, this.judged] = [true, true];
    }
    if (quick) return;

    // Pieces are asked for while there is a whole piece's worth left that nobody is on,
    // and no more of them at once than can be worked on at once. The rest is done here.
    const slots = this.env.slots();
    let unclaimed = target - n - this.out.size * this.size;
    while (unclaimed >= this.size && this.out.size < slots) {
      const piece = this.make(this.next);
      if (!piece) break;
      this.ask(piece, this.next++);
      unclaimed -= this.size;
    }
  }

  private ask(piece: Piece, k: number): void {
    const work = this.work;
    const asked = this.env.ask(piece, k);
    this.out.add(asked);
    if (asked.shared) {
      // (the first piece handed out of this work: what was told of the work before is done with)
      if (this.handedOf !== this.work) [this.handedOf, this.handedOut] = [this.work, 0];
      this.handedOut++;
    }
    asked.found.then(
      (found) => {
        const wanted = this.out.delete(asked);
        this.tell();
        if (!wanted || work !== this.work || found === null) return;
        // (a piece that comes back empty-handed means the rest would too: a search that fails)
        if (found.n === 0) return void (this.broken = true);
        this.add(found, k);
        // Whoever did this piece is free for the next, now: not when the work here next
        // says how it stands, by which time it has taken what arrived into account.
        const { last } = this;
        if (last) this.seen({ ...last, n: last.n + found.n, helped: last.helped + found.n });
      },
      () => {
        if (this.out.delete(asked) && work === this.work) this.broken = true;
        this.tell();
      },
    );
  }
}

// --- asking the Tasks package ---

/** How a task stands, as the Tasks package tells it: as much of it as is read here. */
interface TaskView {
  state: string;
  /** Its runs: which pool took each, and how each went. (Not told by every Tasks package.) */
  runs?: { pool?: string; status?: string }[];
}

/** As much of the Tasks package's client as is used to ask for a piece. */
export interface PieceTasks {
  doWork(
    repo: unknown,
    /** (A Tasks package from before titles leaves `title` out of the task.) */
    request: { importUrl: string; input: unknown; key: string; title?: string },
    options: {
      queue: string;
      signal: AbortSignal;
      until: AbortSignal;
      onProgress(view: TaskView): void;
    },
  ): Promise<unknown>;
  findWhenThere(repo: unknown, url: string): Promise<{ doc(): { found?: Uint8Array } | undefined }>;
  CANCELLED: string;
  NOT_WAITED_FOR: string;
}

/** The pool whose run of a task did it, by the last that was heard of the task (null: not known). */
function doneBy(view: TaskView | null): string | null {
  const runs = Array.isArray(view?.runs) ? view.runs : [];
  const run = runs.findLast((run) => run?.status === 'succeeded');
  return typeof run?.pool === 'string' ? run.pool : null;
}

/**
 * An `ask` that has a piece done as a task on `queue`, by the code at `code` (which is
 * piece-task.ts, built). The task is titled with what the piece does (piece-words.ts),
 * for the people who look at the queue.
 *
 * What a piece found is marked `by: 'others'` when another machine did it. This browser
 * does pieces for the queue too, and usually its own, since it is the pool they are asked
 * nearest to: what it did is this machine's work, like what its other cores do, and is not
 * marked. `here` says which pool is this browser's (null where that can't be told: then
 * whatever comes back is taken to be the others').
 *
 * Everyone who has the sheet open asks for the same pieces under the same names, and a
 * piece that several ask for at once is worked out once, for all of them. That is also
 * why dropping a piece is done with care. One that is stale (the sheet has changed, which
 * everyone will see) is stopped, wherever it has got to. Otherwise, one that nobody has
 * started on is taken back (whoever else wanted it finds it gone, and asks for another),
 * and one that is being worked on is left to finish, since someone else may be waiting
 * for it: this page just stops waiting.
 */
export function asker(
  tasks: PieceTasks,
  repo: unknown,
  queue: string,
  code: string,
  here: () => string | null = () => null,
): ShareEnv['ask'] {
  return (piece, k) => {
    const [stop, leave] = [new AbortController(), new AbortController()];
    let last: TaskView | null = null;
    const found = tasks
      .doWork(
        repo,
        { importUrl: code, input: piece, key: pieceName(piece, code), title: pieceTitle(piece, k) },
        { queue, signal: stop.signal, until: leave.signal, onProgress: (view) => (last = view) },
      )
      .then(
        async (result): Promise<Found> => {
          const given = (result ?? {}) as Partial<{ n: number; found: string; matching: number }> satisfies Partial<PieceTaskResult>;
          const mine = doneBy(last) !== null && doneBy(last) === here();
          const by = mine ? {} : { by: 'others' as const };
          if (typeof given.matching === 'number') return { n: Number(given.n), rows: {}, matching: given.matching, ...by };
          const where = given.found;
          if (typeof where !== 'string') throw new Error('The piece came back without its scenarios.');
          const bytes = (await tasks.findWhenThere(repo, where)).doc()?.found;
          if (!(bytes instanceof Uint8Array)) throw new Error('The document of scenarios has none in it.');
          return { ...(await unpack(bytes)), ...by };
        },
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          if (message === tasks.CANCELLED || message === tasks.NOT_WAITED_FOR) return null;
          throw error;
        },
      );
    const waiting = () => (last?.state ?? 'waiting') === 'waiting';
    return { found, drop: (stale) => (stale || waiting() ? stop : leave).abort(), shared: true };
  };
}
