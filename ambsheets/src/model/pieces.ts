// Pieces of an evaluation: work that can be done anywhere, and added to what is done here.
//
// Sampling divides. A hundred thousand scenarios drawn at random are ten lots of ten
// thousand, and it doesn't matter who draws which lot, as long as no two lots draw the
// same scenarios.
//
// A search for scenarios that match the filters (focus.ts) divides too, and to more
// effect. Within one search every scenario comes from the one before, but two searches
// from different seeds have nothing to do with each other: each finds its own way to the
// filters, and what they find can be put together. And most of a hard search is finding
// the way, which takes time in proportion to the size of the search's population. So a
// piece of a search is a search with a small population (an "island"): it gets there
// several times sooner than the full-sized search that goes on here, several of them
// between them have the variety of a big population, and each is a chain of its own,
// which one search never has.
//
// Counting divides most simply of all. A sheet with finitely many scenarios has them
// counted exactly, a block at a time (exact.ts), and a block is a pattern: one line that
// stands for up to a million scenarios (patterns.ts). Who counts which block makes
// no difference to the total, and all that comes back from one is two numbers.
//
// So a lot of scenarios is described here as plain data, a Piece: the text of the sheet,
// and then either a seed and how many scenarios to come back with, or a pattern that the
// scenarios fit. No piece lists scenarios. Anyone with this code can work a piece out,
// and gets the same answer. What comes back is data too (a Found: see
// remote.ts), and is added to the evaluation that is going on here, which never stops
// doing its own share: pieces only ever make it finish sooner.
//
// A piece is a bundle, not a scenario, because getting work done elsewhere has a cost:
// it has to be asked for, taken, and its result brought back. How big a bundle is comes
// from what bringing it back costs (sampleSize), and whether to ask for one at all from
// how long it would take to work out here (see share.ts).

import type { Filters } from './analysis';
import { compileSheet } from './compile';
import { ExactEvaluation } from './exact';
import { FocusEvaluation } from './focus';
import type { Pattern } from './patterns';
import { drawnOrChecked, searched, type PieceProgress } from './piece-words';
import { sendAnalysis, slice, type Found } from './remote';
import { Evaluation } from './run';
import { decodeFilters, encodeFilters, type SavedFilters } from './savedFilters';

/** The text of a sheet's cells, by row then column. */
export type Cells = (string | null)[][];

export type Piece =
  /** `count` scenarios, drawn at random from `seed`. */
  | { kind: 'sample'; cells: Cells; seed: number; count: number }
  /** `count` scenarios that satisfy `filters`, sought from `seed` by a population of `particles`. */
  | { kind: 'focus'; cells: Cells; filters: SavedFilters; seed: number; count: number; particles: number }
  /** How many of the scenarios that fit `pattern` satisfy `filters`: every one of them is checked. */
  | { kind: 'count'; cells: Cells; filters: SavedFilters; pattern: Pattern };

/**
 * A sheet's cells, with the empty ones at the end of each row left off: what a piece says
 * about the sheet. (A new sheet is a hundred rows of twenty-six cells, nearly all empty.)
 * The sheet keeps its size, though: every row is there, if only as [], and the first row
 * is as wide as the widest. A formula that reads past the last cell with anything in it
 * (=SUM(C1:C40) of a sheet whose last line is row 12) reads empty cells, and one that
 * reads past the edge of the sheet reads #REF!, and a piece has to tell the two apart as
 * the sheet does.
 */
export function cellsOf(data: unknown): Cells {
  const cells: Cells = [];
  let width = 0;
  for (const row of Array.isArray(data) ? data : []) {
    const texts: (string | null)[] = (Array.isArray(row) ? row : []).map((text) =>
      text === null || text === undefined || text === '' ? null : String(text),
    );
    width = Math.max(width, texts.length);
    while (texts.length > 0 && texts[texts.length - 1] === null) texts.pop();
    cells.push(texts);
  }
  while (cells.length > 0 && cells[0].length < width) cells[0].push(null);
  return cells;
}

const GOLDEN = (Math.sqrt(5) - 1) / 2;

/**
 * The seed of the k-th piece of work that is being done from `seed`: a different one for
 * each piece, none of them `seed` itself (which is what the work done here draws from),
 * and the same for everyone who works it out.
 */
export const pieceSeed = (seed: number, k: number) => (seed + (k + 1) * GOLDEN) % 1;

/** About how many values (scenarios × columns) a piece of sampling comes back with. */
const VALUES_PER_PIECE = 100_000;
const [FEWEST, MOST] = [1_000, 20_000];

/**
 * How many scenarios a piece of sampling draws, for a sheet whose scenarios have this
 * many columns. It depends on nothing but the sheet, so that everyone who has the sheet
 * open cuts the work into the same pieces (and a piece that two of them ask for is done
 * once). What bounds it is the size of what comes back: about a megabyte before it is
 * packed, which is a few hundred milliseconds of carrying.
 */
export const sampleSize = (columns: number) =>
  Math.max(FEWEST, Math.min(MOST, Math.floor(VALUES_PER_PIECE / Math.max(1, columns))));

/**
 * How many matching scenarios a piece of a search comes back with. Smaller than a piece
 * of sampling, because a search usually wants fewer scenarios in all, and every piece
 * that arrives sharpens the picture.
 */
export const focusSize = (columns: number) => Math.min(2_000, sampleSize(columns));

/**
 * The population of a piece of a search. The search that goes on here has 2,000
 * particles (the sampler's own choice), and how long a search takes to find its way is in
 * proportion: measured on a model of thirty cells whose filter one scenario in 10^12
 * satisfies, 8.5 seconds with 2,000 particles, 2.2 with 500, 1.1 with 250 and 0.6 with
 * 125. What is found is as good at any of these sizes; what suffers is the estimate of
 * how rare matching scenarios are, which at 125 is off by a factor of two or three as
 * often as not, and at 250 by a third or so (and several pieces' estimates are averaged).
 */
export const ISLAND = 250;

type PieceOf<Kind extends Piece['kind']> = Extract<Piece, { kind: Kind }>;

export const samplePiece = (cells: Cells, seed: number, k: number, count: number): PieceOf<'sample'> => ({
  kind: 'sample',
  cells,
  seed: pieceSeed(seed, k),
  count,
});

export const focusPiece = (cells: Cells, filters: Filters, seed: number, k: number, count: number): PieceOf<'focus'> => ({
  kind: 'focus',
  cells,
  filters: encodeFilters(filters),
  seed: pieceSeed(seed, k),
  count,
  particles: ISLAND,
});

export const countPiece = (cells: Cells, filters: Filters, pattern: Pattern): PieceOf<'count'> => ({
  kind: 'count',
  cells,
  filters: encodeFilters(filters),
  pattern,
});

/** A piece being worked out: call advance() until it is done, then take what it found. */
export class PieceWork {
  private readonly work: Evaluation | FocusEvaluation | ExactEvaluation;

  constructor(readonly piece: Piece) {
    const compiled = compileSheet(piece.cells);
    this.work =
      piece.kind === 'sample'
        ? new Evaluation(compiled, { mode: 'montecarlo', samples: piece.count, seed: piece.seed })
        : piece.kind === 'focus'
          ? new FocusEvaluation(compiled, decodeFilters(piece.filters), {
              target: piece.count,
              seed: piece.seed,
              particles: piece.particles,
            })
          : new ExactEvaluation(compiled, decodeFilters(piece.filters), [piece.pattern]);
  }

  advance(budgetMs = Infinity): void {
    this.work.advance(budgetMs);
  }

  /** How it stands: scenarios so far, and how many there are to be. */
  private get state(): { n: number; target: number; done: boolean } {
    const { work } = this;
    if (work instanceof Evaluation) return work.run;
    if (work instanceof FocusEvaluation) return work.focus;
    return { n: work.count.checked, target: work.count.cardinality, done: work.count.done };
  }

  get done(): boolean {
    return this.state.done;
  }

  /**
   * How far along it is, for whoever is watching its task: the fraction done (where that
   * can be told), and in words (see piece-words.ts).
   */
  get progress(): PieceProgress {
    const { work, piece } = this;
    if (work instanceof FocusEvaluation) return searched(work.focus);
    const { n, target, done } = this.state;
    return drawnOrChecked(piece.kind === 'sample' ? 'sample' : 'count', n, target, done);
  }

  found(): Found {
    const { work } = this;
    if (work instanceof Evaluation) {
      const { run } = work;
      // (a sheet in which nothing varies has one scenario and no columns: nothing to add)
      const n = run.compiled.engine ? run.n : 0;
      return { n, rows: slice(run.columns, 0, n), analysis: sendAnalysis(run) };
    }
    if (work instanceof ExactEvaluation) return { n: work.count.checked, rows: {}, matching: work.count.matching };
    const { columns, filters: _filters, n, target: _target, done: _done, helped: _helped, ...status } = work.focus;
    return { n, rows: slice(columns, 0, n), status };
  }
}

/** Works a piece out in one go. (A task does it in slices, so that it can be stopped: see piece-task.ts.) */
export function workOut(piece: Piece): Found {
  const work = new PieceWork(piece);
  work.advance();
  return work.found();
}

// --- names ---

/** A 53-bit hash of a string (cyrb53), as hex. */
function hash(text: string, seed: number): string {
  let [h1, h2] = [0xdeadbeef ^ seed, 0x41c6ce57 ^ seed];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/** A short name for a text (106 bits of it): the same for the same text, and as good as never for another. */
export const fingerprint = (text: string): string => hash(text, 1) + hash(text, 2);

/**
 * A name for a piece that is the same for everyone who describes the same piece, to be
 * worked out by the same code (`code` says where that is), and different for any other.
 * Asked for under this name by several people at once, a piece is worked out once.
 *
 * The sheet goes into the name as its model (CompiledSheet.model), not as its text: two
 * sheets that differ only in a label, a note, or a number nothing varying reads have the
 * same scenarios, and so the same pieces. (Which of them a piece carries makes no
 * difference to what it comes to.)
 */
export const pieceName = (piece: Piece, code: string): string =>
  `ambsheet:${piece.kind}:${fingerprint(JSON.stringify([code, { ...piece, cells: modelOfCells(piece.cells) }]))}`;

/** (Pieces of one sheet share their cells, so its model is worked out once for them all.) */
const models = new WeakMap<Cells, string>();
const modelOfCells = (cells: Cells): string => {
  let model = models.get(cells);
  if (model === undefined) models.set(cells, (model = compileSheet(cells).model));
  return model;
};

// --- carrying what was found ---
//
// What a piece found is carried as bytes: JSON, compressed where that can be done. JSON
// has no way to write NaN or the infinities (it writes null), and a sheet can come to
// them, so they are written as { $n: "NaN" }.

const toJSON = (_key: string, value: unknown) =>
  typeof value === 'number' && !Number.isFinite(value) ? { $n: String(value) } : value;

const fromJSON = (_key: string, value: any) =>
  value !== null && typeof value === 'object' && typeof value.$n === 'string' ? Number(value.$n) : value;

const GZIP = [0x1f, 0x8b];

async function through(bytes: Uint8Array, stream: { readable: unknown; writable: unknown }): Promise<Uint8Array> {
  const piped = new Blob([bytes as BlobPart]).stream().pipeThrough(stream as any);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

export async function pack(found: Found): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(JSON.stringify(found, toJSON));
  return typeof CompressionStream === 'function' ? through(bytes, new CompressionStream('gzip')) : bytes;
}

export async function unpack(bytes: Uint8Array): Promise<Found> {
  const packed = bytes[0] === GZIP[0] && bytes[1] === GZIP[1];
  const json = packed ? await through(bytes, new DecompressionStream('gzip')) : bytes;
  return JSON.parse(new TextDecoder().decode(json), fromJSON);
}
