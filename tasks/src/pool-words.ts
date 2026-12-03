// What this browser's pool is doing, as the badge and the queue browser say
// it: a few words, and a sentence that says why, both read from the page's
// pool host as it is (browser/pool-host.ts), never guessed. Each sentence
// says only what the page knows: what its own pool host is doing, and why.

import type { PoolHostStatus } from './browser/pool-host';

/** The words for a pool host's status: a short form for a badge, and the sentence that explains it. */
export function poolWords(pool: PoolHostStatus): { short: string; long: string } {
  switch (pool.state) {
    case 'running':
    case 'starting':
      if (pool.outdated) {
        return {
          short: 'needs a newer version',
          long: `This tab runs this browser's pool (${pool.name ?? 'starting'}), but another machine serves a queue of yours with a newer version of tasks, and this pool takes nothing from such a queue: the two would read its tasks differently. Reload this page to get the newer version.`,
        };
      }
      return {
        short: pool.busy > 0 ? `${pool.busy} running here` : 'served here',
        long:
          `This tab runs this browser's pool (${pool.name ?? 'starting'}): ${pool.busy} of ${pool.slots} slots busy.` +
          (pool.lent ? ` It is lent to ${pool.lent === 1 ? 'a queue' : `${pool.lent} queues`} by ${pool.lent === 1 ? 'a page' : 'pages'} open in this browser, for as long as ${pool.lent === 1 ? 'it stays' : 'they stay'} open.` : ''),
      };
    case 'waiting':
      return {
        short: 'served by another tab',
        long: "Another tab of this browser runs its pool; this one takes over if that one closes.",
      };
    case 'serves nothing':
      return {
        short: 'not running here',
        long: "This browser serves none of your task queues, so this page runs no pool: your own queue is made when a page first needs it, and served unless you leave it.",
      };
    case 'reading':
      return {
        short: 'not running here',
        long: 'This page has not yet read which task queues this browser serves, so it runs no pool yet.',
      };
    case 'letting go':
      return {
        short: 'finishing up',
        // Said until the drain ends, even when something on this page has
        // started the pool again meanwhile: it then asks for the pool anew.
        long: "This page let go of this browser's pool: it finishes what it is running, takes nothing new, and then the pool goes to whichever tab asks for it next.",
      };
    case 'winding down':
      return {
        short: 'finishing up',
        // Said until the drain ends, even when a queue is served again
        // meanwhile: the pool then starts again once the drain is done.
        long: "This browser stopped serving its last task queue: this tab's pool finishes what it is running, takes nothing new, and then stops. A queue served by then starts it again.",
      };
    case 'handing over':
      return {
        short: 'finishing up',
        long: "A newer version of tasks in another tab wants this browser's pool: this tab's pool finishes what it is running and takes nothing new.",
      };
    case 'stood down':
      return {
        short: 'not running here',
        long: "A newer version of tasks in another tab wants this browser's pool, so this tab stands aside. If that tab goes, this one takes the pool again; reloaded, it has the newer version too.",
      };
    case 'not started':
      return {
        short: 'not running here',
        long: "This page has no part in this browser's pool: nothing on it has started it (a frame's background components do, and so does asking for work).",
      };
    case 'out of sight':
      return {
        short: "can't see the pool from here",
        long: "This view is in a frame walled off from the page around it, so it cannot see this browser's pool from here.",
      };
    case 'unavailable':
      return {
        short: 'not running here',
        long:
          `This browser's pool is not running: ${pool.problem ?? 'it could not start'}.` +
          (pool.retryAt ? ` It tries again at ${new Date(pool.retryAt).toLocaleTimeString()}.` : ''),
      };
  }
}
