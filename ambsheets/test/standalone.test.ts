// The web page's own parts (../standalone) that don't need a browser: a sheet as a
// snapshot and in a link, and the library of sheets, with a sheet going from one person
// to another as a file.

import { Repo } from '@automerge/automerge-repo';
import { describe, expect, test } from 'vitest';
import { AmbsheetDatatype, type AmbsheetDoc } from '../src/datatype';
import { examples } from '../src/examples';
import { openLibrary, type Memory } from '../standalone/library';
import { fromLink, same, snapshotOf, tidy, toLink, write, type Snapshot } from '../standalone/snapshot';

const docOf = (snapshot: Snapshot): AmbsheetDoc => {
  const doc = {} as AmbsheetDoc;
  AmbsheetDatatype.init(doc);
  write(doc, snapshot);
  return doc;
};

const BUDGET: Snapshot = {
  title: 'Budget',
  cells: { A3: 'Car', B3: 'car = {500, 1200}', B7: 'total = SUM(B3:B5)', B8: '=total <= 4200' },
  filters: { B3: { kind: 'values', keys: ['n500'] }, B7: { kind: 'range', min: 3000, max: 4000 } },
  evaluation: { mode: 'montecarlo', samples: 10_000 },
};

describe('a sheet as a snapshot', () => {
  test('written into a new sheet and read back, it is the same', () => {
    expect(snapshotOf(docOf(BUDGET))).toEqual(BUDGET);
    expect(same(snapshotOf(docOf(BUDGET)), BUDGET)).toBe(true);
  });

  test('a cell beyond the rows a new sheet has makes the rows', () => {
    const doc = docOf({ title: '', cells: { C250: '7' } });
    expect(doc.data[249][2]).toBe('7');
    expect(snapshotOf(doc).cells).toEqual({ C250: '7' });
  });

  test('any difference is a difference', () => {
    expect(same(BUDGET, { ...BUDGET, title: 'Budget 2' })).toBe(false);
    expect(same(BUDGET, { ...BUDGET, cells: { ...BUDGET.cells, B5: '18' } })).toBe(false);
    expect(same(BUDGET, { ...BUDGET, filters: undefined })).toBe(false);
    expect(same(BUDGET, { ...BUDGET, evaluation: { mode: 'auto', samples: 10_000 } })).toBe(false);
    // (but not the order the cells are listed in, or settings that say what is so anyway)
    expect(same({ title: 'x', cells: { A1: '1', B1: '2' } }, { title: 'x', cells: { B1: '2', A1: '1' } })).toBe(true);
    expect(same({ title: 'x', cells: {} }, { title: 'x', cells: {}, evaluation: { mode: 'auto' } })).toBe(true);
  });
});

describe('a sheet in a link', () => {
  test.each(examples.map((example) => example.name))('%s goes into a link and comes out the same', async (name) => {
    const example = examples.find((e) => e.name === name)!;
    const snapshot: Snapshot = { title: example.name, cells: example.cells };
    const link = await toLink(snapshot);
    expect(link).toMatch(/^sheet=z[A-Za-z0-9_-]+$/);
    expect(link.length).toBeLessThan(2_500);
    expect(await fromLink(link)).toEqual(snapshot);
  });

  test('filters and settings travel too', async () => {
    expect(await fromLink(await toLink(BUDGET))).toEqual(BUDGET);
  });

  test('a link that is not packed is read as well', async () => {
    const plain = 'sheet=j' + Buffer.from(JSON.stringify(BUDGET)).toString('base64url');
    expect(await fromLink(plain)).toEqual(BUDGET);
  });

  test('what is not a sheet is not read as one', async () => {
    const link = await toLink(BUDGET);
    expect(await fromLink('')).toBeNull();
    expect(await fromLink('example=wedding')).toBeNull();
    expect(await fromLink(link.slice(0, -40))).toBeNull(); // (cut short)
    expect(await fromLink('sheet=j' + Buffer.from('"hello"').toString('base64url'))).toBeNull();
  });

  test('a link can be written by anyone: only what a sheet has is taken from it', () => {
    const tidied = tidy({
      title: 7,
      cells: { A1: 'ok', a1: 'no', AA1: 'no', A0: 'no', B2: 3, C3: '' },
      filters: { B3: { kind: 'values', keys: [] }, B7: { kind: 'range', min: 1, max: 2 }, B8: 'junk' },
      evaluation: { mode: 'quantum', samples: 1000.7 },
      taskQueue: 'automerge:someoneElses',
    });
    expect(tidied).toEqual({
      title: '',
      cells: { A1: 'ok' },
      filters: { B7: { kind: 'range', min: 1, max: 2 } },
      evaluation: { samples: 1000 },
    });
  });
});

describe('the library of sheets', () => {
  const memory = (): Memory & { url: string | null } => ({
    url: null,
    get() {
      return this.url;
    },
    set(url) {
      this.url = url;
    },
  });
  const open = async (remembered = memory()) => ({ remembered, library: await openLibrary(new Repo({ network: [] }), remembered) });

  test('new sheets go on the shelf, newest first, and come off it when removed', async () => {
    const { library, remembered } = await open();
    expect(remembered.url).toMatch(/^automerge:/);
    expect(library.sheets()).toEqual([]);
    const first = library.create();
    const second = library.create(BUDGET);
    expect(library.sheets()).toEqual([second.url, first.url]);
    expect(first.doc()!.title).toBe('Untitled Ambsheet');
    expect(snapshotOf(second.doc()!)).toEqual(BUDGET);

    await new Promise((resolve) => setTimeout(resolve)); // (the Repo is still taking in a sheet that was only just made)
    library.remove(first.url);
    expect(library.sheets()).toEqual([second.url]);
    expect(await library.find(first.url)).toBeNull();
  });

  test('a snapshot is adopted once: again, it is the sheet that is already there, until that is changed', async () => {
    const { library } = await open();
    const sheet = await library.adopt(BUDGET);
    expect(await library.adopt(BUDGET)).toBe(sheet);
    expect(library.sheets()).toHaveLength(1);

    sheet.change((doc) => (doc.data[4][1] = '18'));
    const another = await library.adopt(BUDGET);
    expect(another.url).not.toBe(sheet.url);
    expect(library.sheets()).toEqual([another.url, sheet.url]);
  });

  test('a duplicate is a sheet of its own', async () => {
    const { library } = await open();
    const sheet = library.create(BUDGET);
    const copy = library.duplicate(sheet);
    expect(copy.doc()!.title).toBe('Copy of Budget');
    copy.change((doc) => (doc.data[0][0] = 'changed'));
    expect(sheet.doc()!.data[0][0]).toBeNull();
    expect(library.sheets()).toEqual([copy.url, sheet.url]);
  });

  test('a sheet goes to someone else as a file, and what both then change is merged', async () => {
    const [{ library: mine }, { library: theirs }] = [await open(), await open()];
    const sheet = mine.create(BUDGET);

    // They open the file: the same sheet, under the same name.
    const received = await theirs.fromFile(await mine.toFile(sheet));
    expect(received.url).toBe(sheet.url);
    expect(theirs.sheets()).toEqual([sheet.url]);
    expect(snapshotOf(received.doc()!)).toEqual(BUDGET);

    // Both change it, and the file comes back.
    sheet.change((doc) => (doc.data[4][0] = 'Netflix'));
    received.change((doc) => (doc.data[4][1] = '18'));
    const merged = await mine.fromFile(await theirs.toFile(received));
    expect(merged).toBe(sheet);
    expect(mine.sheets()).toEqual([sheet.url]);
    expect(snapshotOf(sheet.doc()!).cells).toMatchObject({ A5: 'Netflix', B5: '18' });
  });

  test('a file that is not a sheet is refused, in words', async () => {
    const { library } = await open();
    await expect(library.fromFile('hello')).rejects.toThrow('That file is not an ambsheet.');
    await expect(library.fromFile(JSON.stringify({ ambsheet: 1, url: 'automerge:nope', document: '' }))).rejects.toThrow(
      'That file is not an ambsheet.',
    );
    expect(library.sheets()).toEqual([]);
  });
});
