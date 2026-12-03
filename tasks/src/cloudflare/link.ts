// What a task's code is made of: every module it imports, found before it
// runs, so that its Dynamic Worker can be loaded with exactly that code
// (code.ts). A Dynamic Worker can't fetch or eval code, so whatever it may
// import must be among its modules when it is loaded. The pool is its
// supervisor: it links the code, as a bundler would, and loads one Worker
// per set of files.
//
// From the task's import URL, it follows every import whose target is
// written down: static imports, re-exports, and import() of a literal
// string. A target is
//
//   ./x.js, ../x.js               a file of the same package (or data: entry: none)
//   /automerge%3A<pkg>%23…/x.js   a file of a package kept in automerge, as a
//   https://site/automerge%3A…    site's service worker serves it: this or another
//   @automerge/automerge, …       a name every pool gives its code (`shared`)
//
// read through the pool's Repo. Anything else (another bare name, which only
// a page's import map would have; a URL elsewhere on the web) can't be loaded
// in this pool whatever the code is: linking stops with a CannotLoadHere, and
// the run is declined, so the task waits for a pool that can load it. An
// import() of a computed string isn't followed: it fails when it runs, as a
// file that isn't there would.
//
// Each file becomes a module under `pkg/<package>/<heads or "now">/<path>`,
// so imports within a package resolve as written. An import of another
// package is rewritten to that module's name; nothing else in the code is
// touched.

import { init, parse } from 'es-module-lexer/js';
import { parseAutomergeImport, CannotLoadHere } from '../import-url';
import { bytesOf, listFiles, within } from '../node/package-files';

interface AnyRepo {
  find(url: any): Promise<{ doc(): any; heads(): string[] }>;
}

/** The task's code, linked: each module's name and bytes, which one runs, and whether none of it can ever change. */
export interface Linked {
  files: Map<string, Uint8Array>;
  entry: string;
  /** Every package was named at heads, and every file in it too: the same import URL links to the same files forever. */
  fixed: boolean;
}

/** A file to read: where it is, and the name its module goes under. */
interface Place {
  name: string;
  /** For a file of a package: which package, at which heads, and the path in it. */
  pkg?: { docUrl: string; packageUrl: string; heads: string | null; path: string };
  /** For a data: URL: the code itself. */
  data?: Uint8Array;
}

const JS = /\.(m?js|cjs)$/;

/** The modules `importUrl`'s code is made of. `shared` are the bare names every pool gives task code. */
export async function link(repo: AnyRepo, importUrl: string, shared: string[]): Promise<Linked> {
  await init;
  const packages = new Map<string, Promise<Map<string, string>>>();
  const files = new Map<string, Uint8Array>();
  let fixed = true;

  const listing = (docUrl: string) => {
    let found = packages.get(docUrl);
    if (!found) {
      found = within(repo.find(docUrl), `the package ${docUrl}`).then((handle) => listFiles(repo, handle.doc(), ''));
      packages.set(docUrl, found);
    }
    return found;
  };

  const entry = placeOf(importUrl);
  const queue: Place[] = [entry];
  const seen = new Set<string>([entry.name]);
  while (queue.length > 0) {
    const batch = queue.splice(0);
    await Promise.all(
      batch.map(async (place) => {
        let bytes: Uint8Array;
        if (place.data) {
          bytes = place.data;
        } else {
          const { docUrl, heads, path } = place.pkg!;
          const urls = await listing(docUrl);
          const url = urls.get(path);
          if (!url) {
            throw new Error(`there is no ${path} in the package ${docUrl}`);
          }
          if (heads === null || !url.includes('#')) {
            fixed = false;
          }
          bytes = bytesOf((await within(repo.find(url), `${path} of ${docUrl}`)).doc()?.content);
        }
        if (!JS.test(place.name)) {
          files.set(place.name, bytes);
          return;
        }
        const { code, targets } = follow(place, new TextDecoder().decode(bytes), shared);
        files.set(place.name, new TextEncoder().encode(code));
        for (const target of targets) {
          if (!seen.has(target.name)) {
            seen.add(target.name);
            queue.push(target);
          }
        }
      }),
    );
  }
  return { files, entry: entry.name, fixed };
}

/** The module an import URL names. */
function placeOf(importUrl: string): Place {
  if (importUrl.startsWith('data:')) {
    // one entry to a link, so one name does
    return { name: 'data/main.js', data: dataBytes(importUrl) };
  }
  const found = parseAutomergeImport(importUrl);
  if (!found) {
    throw new CannotLoadHere(`a Cloudflare pool runs code kept in automerge or in a data: URL, not ${importUrl.slice(0, 120)}`);
  }
  return packagePlace(found.docUrl, found.packageUrl, found.heads, found.path);
}

function packagePlace(docUrl: string, packageUrl: string, heads: string | null, path: string): Place {
  const id = packageUrl.slice('automerge:'.length);
  return { name: `pkg/${id}/${heads ?? 'now'}/${path}`, pkg: { docUrl, packageUrl, heads, path } };
}

/** What `place`'s code imports, and its code with each import of another package renamed to that module. */
function follow(place: Place, code: string, shared: string[]): { code: string; targets: Place[] } {
  const [imports] = parse(code, place.name);
  const targets: Place[] = [];
  const edits: { start: number; end: number; text: string }[] = [];
  for (const found of imports) {
    // import.meta names no module; import() of a computed string (or a template, a glob) names none written down
    if (found.type === 'import-meta' || found.specifier === undefined || (found.type === 'dynamic' ? found.glob : found.typeOnly)) {
      continue;
    }
    const specifier = found.specifier;
    if (shared.includes(specifier)) {
      continue; // its shim is put beside every module (code.ts)
    }
    const target = resolve(place, specifier);
    targets.push(target);
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
      // another package, or this one by its full name: say it as the module it is
      let { start, end } = found;
      if (`'"\``.includes(code[start]) && code[end - 1] === code[start]) {
        start += 1;
        end -= 1;
      }
      edits.push({ start, end, text: `/${target.name}` });
    }
  }
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    code = code.slice(0, start) + text + code.slice(end);
  }
  return { code, targets };
}

/** The module `specifier` names, imported from `place`. */
function resolve(place: Place, specifier: string): Place {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    if (!place.pkg) {
      throw new Error(`code in a data: URL has no neighbours to import (${specifier})`);
    }
    const { docUrl, packageUrl, heads, path } = place.pkg;
    const joined = new URL(specifier, `https://package.invalid/${path}`);
    if (joined.host !== 'package.invalid') {
      throw new Error(`${specifier} is outside the package ${packageUrl}`);
    }
    return packagePlace(docUrl, packageUrl, heads, decodeURIComponent(joined.pathname.slice(1)));
  }
  const isUrl = specifier.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(specifier);
  const found = isUrl ? parseAutomergeImport(specifier) : null;
  if (!found) {
    throw new CannotLoadHere(
      isUrl
        ? `${specifier.slice(0, 120)} is not in automerge, and a Cloudflare pool loads nothing else`
        : `${specifier} is a name only a page's import map has; a Cloudflare pool gives task code ${'only'} its own Automerge, Repo and plugin registry`,
    );
  }
  return packagePlace(found.docUrl, found.packageUrl, found.heads, found.path);
}

/** The bytes a `data:` URL carries. */
function dataBytes(url: string): Uint8Array {
  const comma = url.indexOf(',');
  if (comma < 0) {
    throw new Error('a data: URL with no comma carries nothing');
  }
  const meta = url.slice(5, comma);
  const body = url.slice(comma + 1);
  if (/;base64$/i.test(meta)) {
    return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  }
  return new TextEncoder().encode(decodeURIComponent(body));
}
