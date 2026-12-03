// Help with the work of evaluating a sheet, from the other cores of this machine.
//
// What gets asked for when an evaluation has a lot to do is a piece (model/pieces.ts):
// plain data that anyone with the code can work out. In Patchwork a piece can go to the
// other people who have the sheet open (sharing.ts). Where there is nobody to ask, or
// nobody has been asked yet, it goes to a few workers of the page's own instead. When
// and whether a piece is worth asking for is decided where it always is
// (model/share.ts). In practice it is the search for rare scenarios, and the exact count
// of them, that gain: each piece on a core that had nothing to do.
//
// Nothing leaves the machine, so there is nothing for anyone to agree to, and no switch.

import type { Sharing } from '../host';
import type { Found } from '../model/remote';
import type { Asked, ShareEnv } from '../model/share';
import { startWorker } from './backend';

/** Two cores are spoken for: the page's, and the one its evaluation runs on (backend.ts). */
const SPOKEN_FOR = 2;
const MOST = 6;
/** A worker with nothing to do is kept this long, in case there is more, and then let go. */
const KEPT_MS = 30_000;

export function workerPool(size = Math.max(0, Math.min(MOST, (navigator.hardwareConcurrency ?? 2) - SPOKEN_FOR))): ShareEnv {
  /** Workers that have been started and have nothing to do, and what will let each go. */
  const idle = new Map<Worker, ReturnType<typeof setTimeout>>();

  const take = (): Worker => {
    for (const [worker, letGo] of idle) {
      clearTimeout(letGo);
      idle.delete(worker);
      return worker;
    }
    return startWorker();
  };
  const giveBack = (worker: Worker) =>
    idle.set(
      worker,
      setTimeout(() => {
        idle.delete(worker);
        worker.terminate();
      }, KEPT_MS),
    );

  return {
    slots: () => size,
    ask(piece): Asked {
      /** Ends the piece: with what it found, with nothing (null), or with what went wrong. */
      let end!: (found: Found | null, error?: unknown) => void;
      const found = new Promise<Found | null>((resolve, reject) => {
        end = (found, error) => (error === undefined ? resolve(found) : reject(error));
      });
      /** The worker that is on this piece, while one is. */
      let worker: Worker | null = null;
      try {
        const mine = (worker = take());
        mine.onmessage = (event: MessageEvent<Found>) => {
          worker = null;
          giveBack(mine);
          end(event.data);
        };
        mine.onerror = (event) => {
          worker = null;
          mine.terminate();
          end(null, new Error(event.message || 'A worker failed.'));
        };
        mine.postMessage({ type: 'piece', piece });
      } catch (error) {
        end(null, error); // (no worker could be started: the work is done without them)
      }
      return {
        found,
        // A piece that is no longer wanted is stopped: nobody else was waiting for it.
        drop() {
          worker?.terminate();
          worker = null;
          end(null);
        },
      };
    },
  };
}

let pool: ShareEnv | null = null;
/** The page's one pool, whichever sheets are showing. */
export const pagePool = (): ShareEnv => (pool ??= workerPool());

/** What a host that has nothing but a pool says of it (see ../host.ts). */
export const onOtherCores = (env: ShareEnv): Sharing => ({
  env,
  credit: () => 'on other cores',
  available: () => false,
  on: () => false,
  turnOn() {},
  turnOff() {},
  machines: () => 1,
  problem: () => null,
});
