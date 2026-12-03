// A task's code, as a Dynamic Worker's modules: what a run facet is loaded
// with (run-facet.ts).
//
// A Dynamic Worker cannot fetch or eval code; it runs only the modules it is
// loaded with. So the pool links the task's code before the facet starts
// (link.ts): every module it imports, from its own package and others, read
// through the pool's Repo. Those go beside the run facet's own script and the
// wasm it needs, with `task-entry.js` naming the one to run.
//
// What task code may import by bare name is what a Node host gives it:
// Automerge and its Repo (the facet's own instances) and the plugin registry.
// workerd resolves a bare name from the directory of the module importing it,
// so a small module re-exporting each is put in every directory the task's
// modules are in.
//
// The loaded Worker's id is a digest of the runtime and every module, so the
// same code is loaded once and reused while it stays warm, and new code never
// meets an old isolate.

import { link } from './link';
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
  const making = link(repo, importUrl, Object.keys(runtime.shared)).then(async ({ files, entry, fixed }) => {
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

async function assemble(importUrl: string, files: Map<string, Uint8Array>, entry: string) {
  const modules: WorkerCode['modules'] = {
    [MAIN]: runtime.facet,
    'automerge.wasm': { wasm: automergeWasm },
    'subduction.wasm': { wasm: subductionWasm },
    'task-entry.js': `import * as module from './${entry}';\nexport { module };\nexport const importUrl = ${JSON.stringify(importUrl)};\n`,
  };
  const dirs = new Set<string>();
  const text = new TextDecoder();
  for (const [name, bytes] of files) {
    modules[name] = moduleOf(name, bytes, text);
    if (/\.(m?js|cjs)$/.test(name)) {
      dirs.add(name.slice(0, name.lastIndexOf('/') + 1));
    }
  }
  for (const dir of dirs) {
    for (const [bare, keys] of Object.entries(runtime.shared as Record<string, string[]>)) {
      if (!files.has(`${dir}${bare}`)) {
        modules[`${dir}${bare}`] = { js: shim(bare, keys) };
      }
    }
  }
  const lines = [runtime.version, importUrl];
  for (const name of [...files.keys()].sort()) {
    lines.push(`${name}\t${await sha256(files.get(name)!)}`);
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

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}
