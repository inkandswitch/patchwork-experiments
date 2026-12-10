// What a document is called, as it is called now: for a queue that names the
// document its work is for (`for`, see `makeQueue` in task-client.js), so
// that the badge's popover and the queue's page name an ambsheet as the
// ambsheet is named today, and follow it when it is renamed.
//
// A document's title is its datatype's to say (`getTitle`, from the plugin
// registry), as Patchwork's frames read it. Where the datatype isn't
// installed here, or says nothing, the title Patchwork stamps on a rename
// (`@patchwork.title`) or a plain `title` will do. The kind of document is
// its datatype's name ("Ambsheet"), where the datatype is installed.

import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from 'solid-js';
import type { AutomergeUrl, DocHandle, Repo } from '@automerge/automerge-repo/slim';
import { getRegistry } from '@inkandswitch/patchwork-plugins';
import type { Queue } from './datatype';
import { queueFor } from './task-client.js';

/** A document's name and kind, as they are now: null until known. */
export type DocName = { title: string | null; kind: string | null };

type Datatype = { name?: string; module?: { getTitle?: (doc: any) => string } };

/** What a document is called, read again whenever it changes; nothing while `url` gives none. */
export function useDocName(repo: Repo, url: Accessor<string | null | undefined>): Accessor<DocName> {
  const [name, setName] = createSignal<DocName>({ title: null, kind: null });
  // (looked for again only when the url itself changes: a queue's `for` is read
  // from the whole queue, which changes with every task asked or ended)
  const at$ = createMemo(() => url() ?? null);
  createEffect(() => {
    const at = at$();
    setName({ title: null, kind: null });
    if (!at) return;
    let live = true;
    let stop = () => {};
    onCleanup(() => {
      live = false;
      stop();
    });
    void (async () => {
      let handle: DocHandle<any>;
      try {
        handle = await repo.find<any>(at as AutomergeUrl);
      } catch {
        return; // not here, or not a document: the stored name stands
      }
      if (!live) return;
      const datatype = await datatypeOf(handle.doc());
      if (!live) return;
      const read = () => setName({ title: titleOf(handle.doc(), datatype), kind: datatype?.name ?? null });
      read();
      handle.on('change', read);
      stop = () => handle.off('change', read);
    })();
  });
  return name;
}

/** How a queue is named to people: for the document its work is for, that document's name now; else its own title. */
export type QueueName = {
  /** The words to show: the document's title, or the queue's own. */
  title: string;
  /** The kind of document the work is for ("Ambsheet"), where known. */
  kind: string | null;
  /** The document the queue's work is for, if it names one. */
  for: string | null;
};

/** A queue's name, kept current: see `QueueName`. */
export function useQueueName(repo: Repo, queue: Accessor<Queue | undefined>): Accessor<QueueName> {
  const forUrl = () => queueFor(queue());
  const doc = useDocName(repo, forUrl);
  return () => ({
    title: doc().title ?? queue()?.title ?? 'Task queue',
    kind: doc().kind,
    for: forUrl(),
  });
}

/** The datatype a document says it is, loaded, if it is installed here. */
async function datatypeOf(doc: any): Promise<Datatype | null> {
  const type = doc?.['@patchwork']?.type;
  if (typeof type !== 'string') return null;
  try {
    const registry = getRegistry<any>('patchwork:datatype');
    return ((await registry.load(type)) as Datatype | undefined) ?? (registry.get(type) as Datatype | undefined) ?? null;
  } catch {
    return null;
  }
}

/** A document's title: its datatype's word for it, else the one stamped on a rename, else its own. */
export function titleOf(doc: any, datatype: Datatype | null): string | null {
  if (!doc) return null;
  try {
    const said = datatype?.module?.getTitle?.(doc);
    if (typeof said === 'string' && said.trim()) return said.trim();
  } catch {
    // a datatype that can't read this document: what follows can
  }
  for (const title of [doc['@patchwork']?.title, doc.title]) {
    if (typeof title === 'string' && title.trim()) return title.trim();
  }
  return null;
}
