// Pieces in words: what a person is shown of a piece of a sheet's work that is being done
// through the Tasks package. A piece's title, given when it is asked for, says what it
// does ("Count scenarios 1–1,000,000 where Straight flush? is true"), and what it says as
// it goes says how far along it is ("Checked 410,000 of 1,000,000 scenarios").
//
// Nothing here changes what a piece is, or what it is called by the machines that do it
// (that is pieceName, in pieces.ts): only what people read about it in the Tasks package's
// pages. A title never names the sheet: the sheet can be renamed while its work goes on,
// and the Tasks package names the queue by the sheet itself.

import { printApprox, printNumber, printValue } from '../lang/values';
import type { SavedFilter, SavedFilters } from './savedFilters';
import type { Piece } from './pieces';
import { ambSize, compileSheet, type CompiledSheet } from './compile';
import { patternSize } from './patterns';

/** The longest a title is let be: a line in a list, not a paragraph. */
const TITLE_MAX = 90;

// (The pieces of one piece of work share their cells, so the sheet is compiled once for all of them.)
const compiledFor = new WeakMap<object, CompiledSheet>();
function compiledOf(piece: Piece): CompiledSheet {
  let compiled = compiledFor.get(piece.cells);
  if (!compiled) compiledFor.set(piece.cells, (compiled = compileSheet(piece.cells)));
  return compiled;
}

/** A value, as the filter's key for it says it (see valueKey), the way the sheet shows it. */
function valueOfKey(key: string): string {
  if (key === 'true' || key === 'false') return key;
  if (key === 'null') return '(empty)';
  const [kind, rest] = [key[0], key.slice(1)];
  if (kind === 'n') return printNumber(Number(rest));
  if (kind === 's' || kind === 'e') return rest; // (an error, by its short name: #DIV/0!)
  try {
    return printValue(JSON.parse(rest));
  } catch {
    return rest;
  }
}

/** What a filter keeps, in words: "is true", "is 1, 2 or 4 others", "is 3.5 to 6.8". */
function keeps(filter: SavedFilter): string {
  if (filter.kind === 'range') {
    const [lo, hi] = [filter.min, filter.max];
    if (lo === -Infinity) return `is at most ${printNumber(hi)}`;
    if (hi === Infinity) return `is at least ${printNumber(lo)}`;
    return lo === hi ? `is ${printNumber(lo)}` : `is ${printNumber(lo)} to ${printNumber(hi)}`;
  }
  const values = filter.keys.map(valueOfKey);
  if (values.length <= 3) return `is ${values.slice(0, -1).join(', ')}${values.length > 1 ? ' or ' : ''}${values.at(-1)}`;
  return `is ${values.slice(0, 2).join(', ')} or ${values.length - 2} others`;
}

/**
 * What a cell is called where it is filtered on, as the filters say it: its name, or the
 * label beside it on the sheet, or else where it is ("B7", "{1, 2, 3} in D4").
 */
function calledOf(id: string, compiled: CompiledSheet | null): string {
  const cell = compiled?.cells.get(id);
  return cell?.name ?? cell?.caption ?? compiled?.subjectsById.get(id)?.label ?? id;
}

/**
 * The question the filters ask, in words, as short as `room` allows: every filter if
 * they fit ("B6 is broke and C9 is true"), else the first and how many more.
 */
function question(filters: SavedFilters, compiled: CompiledSheet | null, room: number): string {
  const said = Object.entries(filters).map(([id, filter]) => `${calledOf(id, compiled)} ${keeps(filter)}`);
  const all = said.join(' and ');
  if (all.length <= room || said.length === 1) return all;
  return `${said[0]} and ${said.length - 1} more`;
}

/** Cuts a title down to TITLE_MAX, where it is longer. */
const fit = (title: string) => (title.length <= TITLE_MAX ? title : title.slice(0, TITLE_MAX - 1).trimEnd() + '…');

/**
 * Which of the sheet's scenarios a count's pattern is: how many, and where they are a run
 * of them in order (the sheet's ambs one after another, the first changing slowest, as
 * the blocks of a count are: see patterns.ts), which one is the first (counting from 1).
 */
function blockOf(piece: Piece & { kind: 'count' }, compiled: CompiledSheet): { first: number | null; size: number } {
  const { ambs } = compiled;
  const only = ambs.map((_, i) => piece.pattern[i] ?? '*');
  const size = patternSize(compiled, piece.pattern);
  let pinned = -1;
  only.forEach((choices, i) => choices !== '*' && (pinned = i));
  let [first, under] = [0, 1];
  for (let i = ambs.length - 1; i >= 0; i--) {
    const [choices, n] = [only[i], ambSize(ambs[i].spec)];
    // (before the last amb pinned down, a run has one choice of each)
    if (i < pinned && (choices === '*' ? n : choices[1] - choices[0]) !== 1) return { first: null, size };
    if (choices !== '*') first += choices[0] * under;
    under *= n;
  }
  return { first: Number.isFinite(under) ? first + 1 : null, size };
}

/**
 * A few words a person can read about a piece, for its task: what it does, and of a
 * search or a count, the question it is about. `k` is which piece of its work it is (the
 * first is 0), where that is known.
 */
export function pieceTitle(piece: Piece, k?: number): string {
  const nth = (word: string) => (k === undefined ? '' : ` (${word} ${k + 1})`);
  if (piece.kind === 'sample') return fit(`Draw ${printNumber(piece.count)} scenarios at random${nth('lot')}`);
  let compiled: CompiledSheet | null = null;
  try {
    compiled = compiledOf(piece);
  } catch {
    // (a title is said without the names of things, rather than not at all)
  }
  if (piece.kind === 'focus') {
    const [head, tail] = [`Search for ${printNumber(piece.count)} scenarios where `, nth('island')];
    return fit(head + question(piece.filters, compiled, TITLE_MAX - head.length - tail.length) + tail);
  }
  const block = compiled && blockOf(piece, compiled);
  const head =
    block?.first != null
      ? `Count scenarios ${printNumber(block.first)}–${printNumber(block.first + block.size - 1)} where `
      : block && Number.isFinite(block.size)
        ? `Count ${printNumber(block.size)} scenarios where `
        : 'Count the scenarios of a block where ';
  return fit(head + question(piece.filters, compiled, TITLE_MAX - head.length));
}

// --- how far along a piece is ---

/** What a piece says as it goes: the fraction done, where that can honestly be told, and in words. */
export interface PieceProgress {
  fraction?: number;
  says: string;
}

const share = (n: number, of: number) => (of > 0 ? Math.min(1, n / of) : 1);

/** How a piece of sampling, or of a count, stands: `n` of `target` drawn, or checked. */
export function drawnOrChecked(kind: 'sample' | 'count', n: number, target: number, done: boolean): PieceProgress {
  const verb = kind === 'sample' ? 'Drew' : 'Checked';
  return { fraction: done ? 1 : share(n, target), says: `${verb} ${printNumber(n)} of ${printNumber(target)} scenarios` };
}

/**
 * How a piece of a search stands. While it is still finding its way to the filters, how
 * far along it is can't be told (nobody knows how many steps it will take), so it says
 * only which step it is at, and how close the scenarios it keeps have come to matching.
 * Once it is there, it is as far along as the matching scenarios it has found.
 */
export function searched(focus: {
  phase: 'searching' | 'sampling' | 'failed';
  levels: number;
  distance: number;
  evaluations: number;
  n: number;
  target: number;
  done: boolean;
}): PieceProgress {
  const { phase, levels, distance, evaluations, n, target, done } = focus;
  if (phase === 'failed') return { fraction: 1, says: `No matching scenarios found (${printNumber(evaluations)} tried)` };
  if (phase === 'searching') {
    return {
      says:
        levels > 0 && Number.isFinite(distance)
          ? `Homing in on matches: step ${levels}, ${printApprox(distance)} away`
          : `Homing in on matches: ${printNumber(evaluations)} scenarios tried`,
    };
  }
  return { fraction: done ? 1 : share(n, target), says: `Found ${printNumber(n)} of ${printNumber(target)} matching scenarios` };
}
