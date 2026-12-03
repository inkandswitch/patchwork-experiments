// A task's code is wherever its import URL says: anything `import()` takes.
//
// Two kinds matter here. A `data:` URL is the code itself, for work that
// lives nowhere else. And code kept in automerge is reached the way the site
// reaches it, through the service worker, whose URLs look like
//
//   https://patchwork.example/automerge%3A<package>%23<heads>/dist/task.js
//
// that is: a package's folder doc (at those heads, when it says which), then
// a path within it. `new URL("./task.js", import.meta.url)` in a package's own
// code makes one. This file reads such a URL, for the two things done with
// it: moving it to the origin a worker is actually on, and, where there is
// no service worker (src/node), fetching the files it names.
//
// The reading itself is in task-client.js, which askers have too; this file
// adds what only a worker needs.

import { parseAutomergeImport } from './task-client.js';

/**
 * Thrown where code cannot be loaded on this machine whatever the code is: a
 * kind of URL it cannot import, a name only another kind of machine has. A
 * run worker that meets one before the code is called says `declined`, not
 * `threw`, so the task waits for a machine that can load it instead of
 * failing. Anything else that keeps code from loading (a file that is not
 * there, a syntax error) would do so anywhere, and is a throw.
 */
export class CannotLoadHere extends Error {
  override name = 'CannotLoadHere';
}

/** Whether `error` is a CannotLoadHere, from this copy of the class or another (a thread's, a bundle's). */
export const cannotLoadHere = (error: unknown): boolean => (error as Error | null)?.name === 'CannotLoadHere';

export { inSamePackage, parseAutomergeImport } from './task-client.js';
export type { AutomergeImport } from './task-client.js';

/**
 * The same import, for a worker on `origin`. Code in automerge is served by
 * each site's own service worker, so a URL made on one site (or made with no
 * origin at all) is rewritten to this one's; anything else is left alone.
 */
export function onOrigin(importUrl: string, origin: string): string {
  const found = parseAutomergeImport(importUrl);
  if (!found) {
    return importUrl;
  }
  return `${origin}/${encodeURIComponent(found.docUrl)}/${found.path}${found.search}`;
}
