// Your sheets: the documents that are kept in this browser, and the list of them.
//
// There is no server here. Each sheet is an Automerge document, as it is in Patchwork,
// kept by a Repo in the browser's own storage; the list of them (the shelf) is one more
// document, whose url is the one thing remembered outside the Repo. Another tab of the
// same browser has the same sheets, and the two keep each other up to date.
//
// A sheet gets from one person to another in one of two ways. As a link, which carries a
// snapshot of it (snapshot.ts) and becomes a new sheet at the other end. Or as a file,
// which is the document itself, history and all, under its own name: opened where that
// sheet already is, the two are merged, so a sheet can go back and forth between people
// who both change it and nothing is lost.

import {
  isValidAutomergeUrl,
  parseAutomergeUrl,
  type AutomergeUrl,
  type DocHandle,
  type Repo,
} from '@automerge/automerge-repo';
import { AmbsheetDatatype, type AmbsheetDoc } from '../src/datatype';
import { fromBase64, same, snapshotOf, toBase64, write, type Snapshot } from './snapshot';

export type SheetHandle = DocHandle<AmbsheetDoc>;

interface Shelf {
  /** The sheets, newest first. */
  sheets: AutomergeUrl[];
}

/** Where the shelf's url is remembered (localStorage, in a browser). */
export interface Memory {
  get(): string | null;
  set(url: string): void;
}

/** A sheet as a file: the document, and the name it goes by. */
interface SheetFile {
  ambsheet: 1;
  url: AutomergeUrl;
  /** The Automerge document, in base64. */
  document: string;
}

/** How long to look for a document before deciding that it isn't here. */
const FIND_MS = 4_000;

export type Library = Awaited<ReturnType<typeof openLibrary>>;

export async function openLibrary(repo: Repo, memory: Memory) {
  const find = async <T>(url: string): Promise<DocHandle<T> | null> => {
    if (!isValidAutomergeUrl(url)) return null;
    try {
      return await repo.find<T>(url, { signal: AbortSignal.timeout(FIND_MS) });
    } catch {
      return null; // (it isn't in this browser)
    }
  };

  let shelf = await find<Shelf>(memory.get() ?? '');
  if (!Array.isArray(shelf?.doc()?.sheets)) {
    shelf = repo.create<Shelf>({ sheets: [] });
    memory.set(shelf.url);
  }
  const list = shelf!;
  const sheets = () => [...(list.doc()?.sheets ?? [])];

  // A sheet that leaves the shelf was deleted: by remove, below, or by the same in another
  // tab, in which case this tab lets go of its copy too (or it would hand it to the next
  // tab that opens).
  let listed = sheets();
  list.on('change', () => {
    const now = sheets();
    for (const url of listed) if (!now.includes(url)) repo.delete(url);
    listed = now;
  });

  /** Puts a sheet on the shelf, if it isn't there. */
  function keep(handle: SheetHandle): SheetHandle {
    if (!sheets().includes(handle.url)) list.change((doc) => doc.sheets.unshift(handle.url));
    return handle;
  }

  /** A new sheet: an empty one, or one that starts as `snapshot`. */
  function create(snapshot?: Snapshot): SheetHandle {
    const handle = repo.create<AmbsheetDoc>();
    handle.change((doc) => {
      AmbsheetDatatype.init(doc);
      if (snapshot) write(doc, snapshot);
    });
    return keep(handle);
  }

  return {
    sheets,
    /** Calls `listener` whenever the list of sheets has changed. Returns what stops that. */
    watch(listener: () => void): () => void {
      list.on('change', listener);
      return () => list.off('change', listener);
    },

    /** The sheet at `url`, or null if this browser doesn't have it. */
    find: (url: string) => find<AmbsheetDoc>(url),
    keep,
    create,

    /**
     * A sheet that is `snapshot`: one that is already on the shelf and hasn't been changed
     * since, or else a new one. (So following the same link twice, or opening an example
     * again, doesn't fill the shelf with copies.)
     */
    async adopt(snapshot: Snapshot): Promise<SheetHandle> {
      for (const url of sheets()) {
        const handle = await find<AmbsheetDoc>(url);
        const doc = handle?.doc();
        if (handle && doc && Array.isArray(doc.data) && same(snapshotOf(doc), snapshot)) return handle;
      }
      return create(snapshot);
    },

    /** A copy of a sheet, with its history, that goes its own way from here on. */
    duplicate(handle: SheetHandle): SheetHandle {
      const copy = repo.clone(handle);
      copy.change((doc) => AmbsheetDatatype.markCopy(doc));
      return keep(copy);
    },

    /** Takes a sheet off the shelf and out of this browser. */
    remove(url: AutomergeUrl): void {
      list.change((doc) => {
        const at = [...doc.sheets].indexOf(url);
        if (at >= 0) doc.sheets.splice(at, 1);
      });
    },

    /** A sheet as the text of a file. */
    async toFile(handle: SheetHandle): Promise<string> {
      const bytes = await repo.export(handle.url);
      if (!bytes) throw new Error('This sheet could not be read.');
      const file: SheetFile = { ambsheet: 1, url: handle.url, document: toBase64(bytes) };
      return JSON.stringify(file);
    },

    /**
     * The sheet in a file. If this browser has that sheet already, what is in the file is
     * merged into it. Throws (with words for a person) if the file isn't a sheet.
     */
    async fromFile(text: string): Promise<SheetHandle> {
      let file: Partial<SheetFile>;
      try {
        file = JSON.parse(text);
      } catch {
        file = {};
      }
      if (file?.ambsheet !== 1 || !isValidAutomergeUrl(file.url) || typeof file.document !== 'string') {
        throw new Error('That file is not an ambsheet.');
      }
      // (looked for first, so that if it is here, it is in memory to be merged into)
      await find<AmbsheetDoc>(file.url);
      const { documentId } = parseAutomergeUrl(file.url);
      const handle = repo.import<AmbsheetDoc>(fromBase64(file.document), { docId: documentId });
      await handle.whenReady();
      if (!Array.isArray(handle.doc()?.data)) throw new Error('That file is not an ambsheet.');
      return keep(handle);
    },
  };
}
