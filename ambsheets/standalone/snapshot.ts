// A sheet as plain data, and a sheet in a link.
//
// A snapshot is what an example is (examples.ts): a title and { address: cell text },
// with the filters and the choice of evaluation if there are any. It is how a sheet
// starts out here (from an example, or from a link someone sent), and how one is passed
// on by link: the link carries the snapshot itself, after the #, so it is never sent to
// the server the page came from, and opening it makes a sheet of the receiver's own.
//
// A link holds a sheet as it was when the link was made, with no history. A sheet that
// two people mean to go on working on travels as a file instead (see library.ts).

import { DEFAULT_COLS, type AmbsheetDoc } from '../src/datatype';
import { addrOf, posOf } from '../src/lang/values';
import { cellText } from '../src/model/compile';
import { decodeFilters, encodeFilters, type SavedFilters } from '../src/model/savedFilters';

export interface Snapshot {
  title: string;
  cells: Record<string, string>;
  filters?: SavedFilters;
  evaluation?: { mode?: 'auto' | 'exhaustive' | 'montecarlo'; samples?: number };
}

export function snapshotOf(doc: AmbsheetDoc): Snapshot {
  const cells: Record<string, string> = {};
  (doc.data ?? []).forEach((cols, row) => {
    (cols ?? []).forEach((_, col) => {
      const text = cellText(doc.data, row, col);
      if (text !== '') cells[addrOf({ row, col })] = text;
    });
  });
  return tidy({ title: doc.title, cells, filters: doc.filters, evaluation: doc.evaluation })!;
}

/** Writes a snapshot into a document that has just been made (by the datatype's init). */
export function write(doc: AmbsheetDoc, snapshot: Snapshot): void {
  doc.title = snapshot.title;
  for (const [addr, text] of Object.entries(snapshot.cells)) {
    const { row, col } = posOf(addr);
    while (doc.data.length <= row) doc.data.push(new Array(DEFAULT_COLS).fill(null));
    doc.data[row][col] = text;
  }
  if (snapshot.filters) doc.filters = snapshot.filters;
  if (snapshot.evaluation) doc.evaluation = snapshot.evaluation;
}

/** True of two snapshots of the same sheet: nothing in one differs from the other. */
export const same = (a: Snapshot, b: Snapshot) => canonical(a) === canonical(b);

const canonical = (snapshot: Snapshot) => {
  const { title, cells, filters, evaluation } = tidy(snapshot)!;
  const sorted = Object.keys(cells)
    .sort()
    .map((addr) => [addr, cells[addr]]);
  return JSON.stringify([title, sorted, filters ?? null, evaluation?.mode ?? 'auto', evaluation?.samples ?? null]);
};

// --- links ---

const ADDRESS = /^[A-Z][1-9][0-9]{0,3}$/;
const MODES = ['auto', 'exhaustive', 'montecarlo'];
/** A link's snapshot is at most this many bytes of JSON. (What arrives in a link can be anything.) */
const MOST_BYTES = 2_000_000;

/**
 * A snapshot with nothing in it but what a snapshot has, or null if `value` isn't one.
 * Whatever is read from a link goes through this, since a link can be written by anyone.
 */
export function tidy(value: unknown): Snapshot | null {
  const { title, cells, filters, evaluation } = (value ?? {}) as Record<string, any>;
  if (cells === null || typeof cells !== 'object') return null;
  const snapshot: Snapshot = { title: typeof title === 'string' ? title : '', cells: {} };
  for (const [addr, text] of Object.entries(cells)) {
    if (ADDRESS.test(addr) && typeof text === 'string' && text !== '') snapshot.cells[addr] = text;
  }
  const kept = encodeFilters(decodeFilters(filters));
  if (Object.keys(kept).length > 0) snapshot.filters = kept;
  const mode = MODES.includes(evaluation?.mode) ? evaluation.mode : undefined;
  const samples = Number.isFinite(evaluation?.samples) && evaluation.samples >= 1 ? Math.floor(evaluation.samples) : undefined;
  if (mode !== undefined || samples !== undefined) {
    snapshot.evaluation = { ...(mode !== undefined && { mode }), ...(samples !== undefined && { samples }) };
  }
  return snapshot;
}

/**
 * What goes after the # of a link to a snapshot: "sheet=", a letter that says how the
 * rest is packed ("z": gzip, "j": not at all), and the snapshot's JSON in base64.
 */
export async function toLink(snapshot: Snapshot): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(tidy(snapshot)));
  const packed = typeof CompressionStream === 'function';
  const bytes = packed ? await through(json, new CompressionStream('gzip'), Infinity) : json;
  return 'sheet=' + (packed ? 'z' : 'j') + toBase64(bytes);
}

/** The snapshot in what follows a link's #, or null if there is none there (or it can't be read). */
export async function fromLink(fragment: string): Promise<Snapshot | null> {
  const [, packing, text] = /^sheet=([zj])([A-Za-z0-9_-]+)$/.exec(fragment) ?? [];
  if (!text) return null;
  try {
    const bytes = fromBase64(text);
    const json = packing === 'z' ? await through(bytes, new DecompressionStream('gzip'), MOST_BYTES) : bytes;
    return tidy(JSON.parse(new TextDecoder().decode(json)));
  } catch {
    return null;
  }
}

/** `bytes` as they come out of `stream`. More than `most` of them is an error. */
async function through(bytes: Uint8Array, stream: { readable: unknown; writable: unknown }, most: number) {
  const piped = new Blob([bytes as BlobPart]).stream().pipeThrough(stream as any) as ReadableStream<Uint8Array>;
  const reader = piped.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > most) {
      void reader.cancel();
      throw new Error('too big');
    }
    parts.push(value);
  }
  const all = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

// (base64 in the alphabet that is safe in a url, without padding)

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}
