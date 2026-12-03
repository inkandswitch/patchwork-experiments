import { describe, expect, it } from 'vitest';
import { link } from './link';

// Made-up package and file urls; a pushwork-shaped package is a flat map from path to file doc.
const A = 'automerge:1111111111111111aaaa';
const B = 'automerge:2222222222222222bbbb';
const docs: Record<string, unknown> = {
  [A]: { 'dist/task.js': 'automerge:a1', 'dist/b.js': 'automerge:a2', 'dist/data.json': 'automerge:a3' },
  'automerge:a1': {
    content: [
      "import * as Automerge from '@automerge/automerge';",
      "import { b } from './b.js';",
      `import { lib } from '/${encodeURIComponent(B)}/lib/index.js';`,
      "import data from './data.json' with { type: 'json' };",
      "const later = () => import('./b.js');",
      'const computed = (name) => import(name);',
      'export default () => [b, lib, data.n];',
    ].join('\n'),
  },
  'automerge:a2': { content: 'export const b = 1;' },
  'automerge:a3': { content: '{"n": 3}' },
  [B]: { 'lib/index.js': 'automerge:b1', 'lib/c.js': 'automerge:b2', 'lib/unused.js': 'automerge:b3' },
  'automerge:b1': { content: `export { c as lib } from "./c.js";` },
  'automerge:b2': { content: `export const c = 2;` },
  'automerge:b3': { content: `export const never = 0;` },
};
const repo = {
  async find(url: string) {
    const doc = docs[url];
    if (doc === undefined) throw new Error(`no ${url}`);
    return { doc: () => doc, heads: () => [] };
  },
};
const SHARED = ['@automerge/automerge'];
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

describe('link', () => {
  it('takes every module the code imports, across packages, and nothing else', async () => {
    const linked = await link(repo, `/${encodeURIComponent(A)}/dist/task.js`, SHARED);
    const a = `pkg/1111111111111111aaaa/now`;
    const b = `pkg/2222222222222222bbbb/now`;
    expect(linked.entry).toBe(`${a}/dist/task.js`);
    expect([...linked.files.keys()].sort()).toEqual(
      [`${a}/dist/task.js`, `${a}/dist/b.js`, `${a}/dist/data.json`, `${b}/lib/index.js`, `${b}/lib/c.js`].sort(),
    );
    expect(linked.fixed).toBe(false);
    const entry = text(linked.files.get(linked.entry));
    // another package's import is renamed to its module; the rest is as written
    expect(entry).toContain(`from '/${b}/lib/index.js'`);
    expect(entry).toContain(`from './b.js'`);
    expect(entry).toContain(`from '@automerge/automerge'`);
    expect(entry).toContain('import(name)');
  });

  it('runs a data: URL on its own', async () => {
    const code = `import { splice } from '@automerge/automerge'; export default () => 1;`;
    const linked = await link(repo, `data:text/javascript,${encodeURIComponent(code)}`, SHARED);
    expect([...linked.files.keys()]).toEqual(['data/main.js']);
    expect(linked.fixed).toBe(true);
  });

  it('declines what only another kind of pool could load', async () => {
    const bare = `data:text/javascript,${encodeURIComponent(`import { render } from 'solid-js/web'; export default render;`)}`;
    await expect(link(repo, bare, SHARED)).rejects.toMatchObject({ name: 'CannotLoadHere' });
    const web = `data:text/javascript,${encodeURIComponent(`import x from 'https://esm.sh/x'; export default x;`)}`;
    await expect(link(repo, web, SHARED)).rejects.toMatchObject({ name: 'CannotLoadHere' });
    await expect(link(repo, 'https://example.com/task.js', SHARED)).rejects.toMatchObject({ name: 'CannotLoadHere' });
  });

  it('a file that is not there is the code\'s fault, not this pool\'s', async () => {
    const missing = `/${encodeURIComponent(A)}/dist/nope.js`;
    await expect(link(repo, missing, SHARED)).rejects.not.toMatchObject({ name: 'CannotLoadHere' });
  });
});
