// A task's code, as a Dynamic Worker's modules: what a run facet is loaded
// with (run-facet.ts).
//
// A Dynamic Worker cannot fetch or eval code; it runs only the modules it is
// loaded with. So the pool reads the task's code before the facet starts, the
// way a Node host writes it to disk (../node/package-files.ts): a `data:` URL
// is the code itself; a service worker URL names a file in a package kept in
// automerge, and the top-level directory that file is in is read through the
// pool's Repo. Those files go under `task/`, beside the run facet's own script
// and the wasm it needs, with `task-entry.js` naming the one to run.
//
// What task code may import by bare name is what a Node host gives it:
// Automerge and its Repo (the facet's own instances) and the plugin registry.
// workerd resolves a bare name from the directory of the module importing it,
// so a small module re-exporting each is put in every directory the task's
// files are in.
//
// The loaded Worker's id is a digest of the runtime and every file, so the
// same code is loaded once and reused while it stays warm, and new code never
// meets an old isolate.

import { parseAutomergeImport } from '../import-url';
import { bytesOf, listFiles, within } from '../node/package-files';
// @ts-ignore built by scripts/build-cloudflare.mjs
import runtime from '../../dist-cloudflare/runtime.mjs';
// @ts-ignore wasm as bytes (wrangler's Data rule), handed on to the facet as `{ wasm }`
import automergeWasm from '../../dist-cloudflare/automerge.wasm.bin';
// @ts-ignore
import subductionWasm from '../../dist-cloudflare/subduction.wasm.bin';

/** The modules of one Dynamic Worker, and the rest of what Worker Loader takes. */
export interface WorkerCode {
  compatibilityDate: string;
  compatibilityFlags: string[];
  mainModule: string;
  modules: Record<string, string | Record<string, unknown>>;
  globalOutbound: null;
}

interface AnyRepo {
  find(url: any): Promise<{ doc(): any; heads(): string[] }>;
}

const MAIN = 'run-facet.js';
const COMPATIBILITY_DATE = '2026-11-01';
/** Code whose files can't change: its Worker, by import URL. */
const pinned = new Map<string, Promise<{ id: string; code: WorkerCode }>>();

/** The Dynamic Worker that runs `importUrl`'s code: its id (a digest of everything in it) and its modules. */
export function codeFor(repo: AnyRepo, importUrl: string): Promise<{ id: string; code: WorkerCode }> {
  const kept = pinned.get(importUrl);
  if (kept) {
    return kept;
  }
  const making = taskFiles(repo, importUrl).then(async ({ files, entry, fixed }) => {
    const made = await assemble(importUrl, files, entry);
    if (!fixed) {
      pinned.delete(importUrl);
    }
    return made;
  });
  pinned.set(importUrl, making);
  making.catch(() => pinned.delete(importUrl));
  return making;
}

/** The task's files under their paths, which one is its entry, and whether they can never change. */
async function taskFiles(repo: AnyRepo, importUrl: string): Promise<{ files: Map<string, Uint8Array>; entry: string; fixed: boolean }> {
  if (importUrl.startsWith('data:')) {
    return { files: new Map([['main.js', dataBytes(importUrl)]]), entry: 'main.js', fixed: true };
  }
  const found = parseAutomergeImport(importUrl);
  if (!found) {
    throw new Error(`a Cloudflare pool runs code kept in automerge, or a data: URL; this is neither: ${importUrl.slice(0, 120)}`);
  }
  const { docUrl, packageUrl, path } = found;
  const slash = path.indexOf('/');
  const top = slash < 0 ? '' : path.slice(0, slash + 1);
  const root = (await within(repo.find(docUrl), `the package ${packageUrl}`)).doc();
  const urls = await listFiles(repo, root, top);
  if (!urls.has(path)) {
    throw new Error(`there is no ${path} in the package ${docUrl}`);
  }
  const files = new Map<string, Uint8Array>();
  await Promise.all(
    [...urls].map(async ([file, url]) => {
      files.set(file, bytesOf((await within(repo.find(url), `${file} of ${packageUrl}`)).doc()?.content));
    }),
  );
  const fixed = found.heads !== null && [...urls.values()].every((url) => url.includes('#'));
  return { files, entry: path, fixed };
}

async function assemble(importUrl: string, files: Map<string, Uint8Array>, entry: string) {
  const modules: WorkerCode['modules'] = {
    [MAIN]: runtime.facet,
    'automerge.wasm': { wasm: automergeWasm },
    'subduction.wasm': { wasm: subductionWasm },
    'task-entry.js': `import * as module from './task/${entry}';\nexport { module };\nexport const importUrl = ${JSON.stringify(importUrl)};\n`,
  };
  const dirs = new Set<string>(['task/']);
  const text = new TextDecoder();
  for (const [path, bytes] of files) {
    const name = `task/${path}`;
    modules[name] = moduleOf(path, bytes, text);
    dirs.add(name.slice(0, name.lastIndexOf('/') + 1));
  }
  for (const dir of dirs) {
    for (const [bare, keys] of Object.entries(runtime.shared as Record<string, string[]>)) {
      if (!files.has(`${dir.slice('task/'.length)}${bare}`)) {
        modules[`${dir}${bare}`] = { js: shim(bare, keys) };
      }
    }
  }
  const lines = [runtime.version, importUrl];
  for (const path of [...files.keys()].sort()) {
    lines.push(`${path}\t${await sha256(files.get(path)!)}`);
  }
  const digest = await sha256(new TextEncoder().encode(lines.join('\n')));
  const code: WorkerCode = {
    compatibilityDate: COMPATIBILITY_DATE,
    compatibilityFlags: ['nodejs_compat'],
    mainModule: MAIN,
    modules,
    globalOutbound: null,
  };
  return { id: `task-${digest.slice(0, 40)}`, code };
}

/** A file as a module of the kind its name says. */
function moduleOf(path: string, bytes: Uint8Array, text: TextDecoder): string | Record<string, unknown> {
  if (/\.(m?js)$/.test(path)) return { js: text.decode(bytes) };
  if (path.endsWith('.cjs')) return { cjs: text.decode(bytes) };
  if (path.endsWith('.json')) return { json: JSON.parse(text.decode(bytes)) };
  if (path.endsWith('.wasm')) return { wasm: bytes.slice().buffer };
  if (/\.(txt|css|html|md|svg)$/.test(path)) return { text: text.decode(bytes) };
  return { data: bytes.slice().buffer };
}

/** A module that is the facet's own copy of `bare`. */
function shim(bare: string, keys: string[]): string {
  const names = keys.filter((key) => key !== 'default' && /^[A-Za-z_$][\w$]*$/.test(key));
  return [
    `import { __shared } from '/${MAIN}';`,
    `const m = __shared[${JSON.stringify(bare)}];`,
    `export default m.default ?? m;`,
    names.length ? `export const { ${names.join(', ')} } = m;` : '',
  ].join('\n');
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

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}
