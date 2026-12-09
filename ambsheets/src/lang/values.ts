// The values that live in cells, and how they are named and printed.

export interface Pos {
  row: number;
  col: number;
}

export type BasicRawValue = number | boolean | string | null;

/** The value of a range like A1:B3, in row-major order. */
export type RangeValue = BasicRawValue[][];

export class ASError {
  constructor(
    public readonly shortMsg: string,
    public readonly msg: string,
  ) {}
  toString() {
    return this.shortMsg;
  }
  toJSON() {
    return this.toString();
  }
}

export type RawValue = BasicRawValue | RangeValue | ASError;

export const isError = (v: unknown): v is ASError => v instanceof ASError;
export const isRange = (v: unknown): v is RangeValue => Array.isArray(v);

/** "B7" for { row: 6, col: 1 }. Columns are single letters, as in the formula grammar. */
export const addrOf = (pos: Pos) => String.fromCharCode(65 + pos.col) + (pos.row + 1);

export function posOf(addr: string): Pos {
  return { col: addr.charCodeAt(0) - 65, row: parseInt(addr.slice(1), 10) - 1 };
}

export const MAX_COLS = 26;

/** A string that identifies a value, so equal values group together. */
export function valueKey(v: RawValue): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'number':
      return 'n' + v;
    case 'boolean':
      return v ? 'true' : 'false';
    case 'string':
      return 's' + v;
    default:
      return isError(v) ? 'e' + v.shortMsg : 'r' + JSON.stringify(v);
  }
}

/** Rounds to so many significant figures, but never to less than a whole number: 123,456.7 becomes 123,457, not 123,500. */
function roundToSignificantFigures(num: number, figures: number) {
  if (num === 0 || !Number.isFinite(num)) return num;
  const order = Math.floor(Math.log10(Math.abs(num)));
  const scale = Math.pow(10, Math.max(0, figures - 1 - order));
  return Math.round(num * scale) / scale;
}

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 10 });

export function printNumber(num: number): string {
  if (!Number.isFinite(num)) return Number.isNaN(num) ? 'NaN' : num > 0 ? '∞' : '-∞';
  // Numbers too large or too small to write out get an exponent: 2.688 × 10^43.
  const size = Math.abs(num);
  if (size >= 1e15 || (size > 0 && size < 1e-7)) {
    const exp = Math.floor(Math.log10(size));
    return `${numberFormat.format(roundToSignificantFigures(num / Math.pow(10, exp), 4))} × 10^${exp}`;
  }
  // Integers print in full; everything else is rounded to 4 significant figures.
  return numberFormat.format(Number.isInteger(num) ? num : roundToSignificantFigures(num, 4));
}

/**
 * An estimate, to as many figures as an estimate from a sample is worth: two (5.5, 0.012,
 * 89), or three from 100 up (13,700). More would claim a precision it hasn't got.
 */
export function printApprox(num: number): string {
  if (!Number.isFinite(num) || num === 0) return printNumber(num);
  return printNumber(Number(num.toPrecision(Math.abs(num) >= 100 ? 3 : 2)));
}

/** Ranges of up to this many cells are printed value by value. */
const RANGE_SPELLED_OUT = 6;

/** What shape a range is, in words: "5 values", "2 × 36 values". */
export function printRangeShape(range: RawValue[][]): string {
  const height = range.length;
  const width = height === 0 ? 0 : range[0].length;
  return width === 1 || height === 1 ? `${printNumber(width * height)} values` : `${width} × ${height} values`;
}

export function printValue(value: RawValue | undefined): string {
  if (value === null || value === undefined) return '';
  if (isRange(value)) {
    // A few values are spelled out (a hand of cards, in one scenario); more are described.
    const cells = value.flat();
    if (cells.length <= RANGE_SPELLED_OUT) return `[${cells.map((cell) => printValue(cell)).join(', ')}]`;
    return `[${printRangeShape(value)}]`;
  }
  if (typeof value === 'number') return printNumber(value);
  return value.toString();
}

/**
 * How much of `n` things `count` of them are, as a percentage with one decimal. None and
 * all are exact (0%, 100%); something that did turn up is never "0.0%", and something that
 * didn't always is never "100.0%".
 */
export function printPercent(count: number, n: number): string {
  // None and all are exact, so they say so: 0%, 100%.
  if (count <= 0) return '0%';
  if (count >= n) return '100%';
  const percent = (count / Math.max(1, n)) * 100;
  if (count > 0 && percent < 0.05) return '<0.1%';
  if (count < n && percent >= 99.95) return '>99.9%';
  return `${percent.toFixed(1)}%`;
}

/** A share of things, in words: "4.6% of" them, or "1 in 2,400,000" when it is small. */
export function printShare(p: number): string {
  if (!(p > 0)) return 'none of the';
  if (p >= 0.01) return `${(p * 100).toFixed(1)}% of`;
  if (p >= 0.001) return `${parseFloat((p * 100).toPrecision(2))}% of`;
  return `1 in ${printShort(parseFloat((1 / p).toPrecision(2)))}`;
}

/**
 * A count in few characters, for where room is short: 7,998, 56k, 2.6M, 60M. Below
 * 10,000 it is the number itself; above, two figures are about all anyone reads anyway.
 * (The number in full belongs in a tooltip nearby.)
 */
export function printShort(n: number): string {
  if (!Number.isFinite(n)) return '∞';
  if (n < 1e4) return numberFormat.format(n);
  if (n >= 1e12) return printCount(n);
  const [unit, letter] = n >= 1e9 ? [1e9, 'B'] : n >= 1e6 ? [1e6, 'M'] : [1e3, 'k'];
  const x = n / unit;
  return `${x < 10 ? +x.toFixed(1) : Math.round(x)}${letter}`;
}

/** A count that may be astronomically large (or infinite), for status messages. */
export function printCount(n: number): string {
  if (!Number.isFinite(n)) return '∞';
  if (n < 1e15) return numberFormat.format(n);
  const exp = Math.floor(Math.log10(n));
  return `${(n / Math.pow(10, exp)).toFixed(1)} × 10^${exp}`;
}
