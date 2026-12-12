// A piece of an evaluation, as a task for the Tasks package (patchwork-base's tasks/): what a machine
// that is lending a hand runs. See pieces.ts for what a piece is, and share.ts for who
// asks for one and when.
//
// This module is an entry of its own in the build (dist/piece-task.js), so that it has a
// name to be asked for by. It imports nothing from Patchwork: it is handed everything.

import { PieceWork, pack, type Piece } from './pieces';

/**
 * The document a piece's scenarios go in: the asker's computed cache, which belongs to them and
 * not to the sheet, so it says it is not draft content, and drafts leave it alone.
 */
export type FoundDoc = { '@patchwork': { draftContent: false }; found: Uint8Array };

/** As much of a task's context as is used here. */
interface Context {
  signal: AbortSignal;
  progress(value: unknown): void;
  /** Set where Tasks shows `{ fraction, says }` as its parts; an older Tasks would show it as text. */
  progressReports?: boolean;
  repo: { create(doc: FoundDoc): { url: string } };
}

/**
 * What the task gives back: how many scenarios it found and the document they are in,
 * or, of a count, how many scenarios it checked and how many of them matched.
 */
export type PieceTaskResult = { n: number; found: string } | { n: number; matching: number };

const SLICE_MS = 50;

export default async function pieceTask(piece: Piece, { signal, progress, repo, progressReports }: Context): Promise<PieceTaskResult> {
  const work = new PieceWork(piece);
  while (!work.done) {
    work.advance(SLICE_MS);
    // (how far along it is, as a fraction where that can be told, and in words: see piece-words.ts;
    // to an older Tasks, which would show both as text, the fraction alone, else the words)
    const now = work.progress;
    progress(progressReports ? now : (now.fraction ?? now.says));
    // a breath between slices, so that being told to stop can be heard
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
  }
  const found = work.found();
  // (a count comes to two numbers, which are the task's result as they stand)
  if (found.matching !== undefined) return { n: found.n, matching: found.matching };
  // The scenarios go in a document of their own, as bytes: a task's result is kept in its
  // task's document value by value, which is far too slow for a hundred thousand numbers.
  return { n: found.n, found: repo.create({ '@patchwork': { draftContent: false }, found: await pack(found) }).url };
}
