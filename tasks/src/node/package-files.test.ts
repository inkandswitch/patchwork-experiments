// @vitest-environment node
//
// A package's files on disk (package-files.ts), from a package made here in a
// Repo with no network: `packageText` reads one file and writes nothing, and
// `materialise` writes only the top-level directory of the file wanted. This
// is what a Node host does to describe a package (importPackage in
// webworker-lib.node.ts): package.json read, the entry's directory written.
// Then importPackage itself, on real documents: package.json is read at the
// heads the url names, a Patchwork `folder` package works as a pushwork
// `directory` one does, and an entry whose path a URL would escape is found.

import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { initSubduction, parseAutomergeUrl, Repo, stringifyAutomergeUrl } from '@automerge/automerge-repo';
import { parseAutomergeImport } from '../import-url';
import { materialise, packageText } from './package-files';

// importPackage's last step, the import of the entry it wrote, is a plain import() here: the hooks carried code is imported through are task-imports.test.ts's.
vi.mock('./task-imports', async (original) => ({
  ...(await original<typeof import('./task-imports')>()),
  importTask: (url: string) => import(/* @vite-ignore */ url),
}));
const { importPackage } = await import('./webworker-lib.node');

await initSubduction();

const dir = mkdtempSync(join(tmpdir(), 'tasks-package-files-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const filesUnder = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();

describe('a package on disk', () => {
  const repo = new Repo({ network: [] } as any);
  const file = (content: string) => repo.create({ content }).url;
  const folder = repo.create({
    'package.json': file('{ "name": "made-up", "type": "module", "exports": "./dist/index.js" }'),
    'dist/index.js': file('export const plugins = [];'),
    'src/not-needed.txt': file('x'.repeat(100_000)),
    'docs/readme.md': file('# made up'),
  });
  const at = (path: string) => parseAutomergeImport(`/${encodeURIComponent(folder.url)}/${path}`)!;

  it('reads package.json without writing anything', async () => {
    const codeDir = join(dir, 'read');
    expect(JSON.parse(await packageText(repo as any, at('package.json'))).exports).toBe('./dist/index.js');
    expect(() => readdirSync(codeDir)).toThrow();
    await expect(packageText(repo as any, at('nowhere.json'))).rejects.toThrow('there is no nowhere.json');
  });

  it("writes only the entry's directory, and a package.json that says its modules are ES modules", async () => {
    const codeDir = join(dir, 'entry');
    const entry = await materialise(repo as any, at('dist/index.js'), codeDir);
    expect(entry.startsWith(codeDir)).toBe(true);
    expect(filesUnder(codeDir).map((path) => path.split('/').slice(2).join('/'))).toEqual(['dist/index.js', 'package.json']);
  });
});

describe('importPackage, with real documents', () => {
  const repo = new Repo({ network: [] } as any);
  const file = (content: string) => repo.create({ content }).url;
  const LIB = `export const plugins = [{ type: 'patchwork:library', id: 'made-up', load: async () => ({ v: 1 }) }];\n`;
  const atHeads = (handle: any) => stringifyAutomergeUrl({ documentId: parseAutomergeUrl(handle.url).documentId, heads: handle.heads() });

  it('reads package.json at the heads the url names, not the latest, and writes only the entry directory', async () => {
    const folder = repo.create<Record<string, string>>({
      'package.json': file('{ "name": "made-up", "type": "module", "exports": "./dist/one.js" }'),
      'dist/one.js': file(LIB.replace('v: 1', 'v: "one"') + 'export const which = "one";\n'),
      'dist/two.js': file('export const which = "two"; export const plugins = [];\n'),
      'src/big.txt': file('x'.repeat(10_000)),
    });
    const before = atHeads(folder);
    folder.change((d) => {
      d['package.json'] = file('{ "name": "made-up", "type": "module", "exports": "./dist/two.js" }');
    });
    const codeDir = join(dir, 'heads');
    const old = await importPackage(repo, before, codeDir);
    expect(old.module.which).toBe('one');
    const now = await importPackage(repo, atHeads(folder), codeDir);
    expect(now.module.which).toBe('two');
    expect(filesUnder(codeDir).every((path) => /\/(dist\/(one|two)\.js|package\.json)$/.test(path))).toBe(true);
  });

  it('reads a Patchwork folder package (a tree of docs lists) as it reads a directory one', async () => {
    const dist = repo.create({ docs: [{ name: 'index.js', type: 'file', url: file(LIB + 'export const shape = "folder";\n') }] });
    const root = repo.create({
      docs: [
        { name: 'package.json', type: 'file', url: file('{ "type": "module", "exports": { ".": "./dist/index.js" } }') },
        { name: 'dist', type: 'folder', url: dist.url },
        { name: 'docs', type: 'folder', url: repo.create({ docs: [{ name: 'a.md', type: 'file', url: file('# a') }] }).url },
      ],
    });
    const codeDir = join(dir, 'folder');
    const { module, entry } = await importPackage(repo, atHeads(root), codeDir);
    expect(module.shape).toBe('folder');
    expect(entry.endsWith('/dist/index.js')).toBe(true);
    expect(filesUnder(codeDir).map((path) => path.split('/').slice(2).join('/'))).toEqual(['dist/index.js', 'package.json']);
  });

  // the path as package.json gives it, not URL-escaped ("dist/my%20entry.js")
  it('imports a package whose entry path has a space, or a character that is not ASCII, in it', async () => {
    for (const name of ['my entry.js', 'ünï.js']) {
      const folder = repo.create({
        'package.json': file(`{ "type": "module", "exports": "./dist/${name}" }`),
        [`dist/${name}`]: file(LIB),
      });
      const { module, entry } = await importPackage(repo, atHeads(folder), join(dir, 'escaped'));
      expect(Array.isArray(module.plugins)).toBe(true);
      expect(entry.endsWith(`dist/${name}`)).toBe(true);
    }
  });
});
