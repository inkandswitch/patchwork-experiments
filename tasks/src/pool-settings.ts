// A pool's settings, as a document: the queues it serves, which people edit
// and the pool follows, and what the pool says of itself.
//
// A pool with no page to be told from (one on Cloudflare, see
// cloudflare/host.ts) makes this document as it first starts and serves
// whatever it lists from then on. Whoever has the document's url configures
// the pool: the url is the grant.
//
// Like the task storage on an account (task-client.js), a served queue is a
// key of its own, so two people adding different queues never meet, and one
// removing a queue removes only that one.

import type { AutomergeUrl } from '@automerge/automerge-repo/slim';
import type { DatatypeImplementation } from '@inkandswitch/patchwork-plugins';

export interface PoolSettings {
  title?: string;
  /** Each queue this pool serves, its url as a key. People write these. */
  queues: Record<string, true>;
  /** What the pool says of itself, written by the pool as it starts. People only read it. */
  pool?: PoolSelf;
}

export interface PoolSelf {
  id: string;
  /** Where it runs, in a few words ("Cloudflare"). */
  where: string;
  /** Its labels: a task that needs one is taken only by a pool that has it. */
  has: string[];
  /** How many tasks it runs at once. */
  slots: number;
  /** Its build (on Cloudflare, the deploy it runs), so a person can tell whether a deploy has reached it. */
  version?: string;
}

const DOCUMENT_URL = /^automerge:[1-9A-HJ-NP-Za-km-z]{16,64}$/;

/** Whether `text` is a document's url, as a served queue must be. */
export function isQueueUrl(text: unknown): text is AutomergeUrl {
  return typeof text === 'string' && DOCUMENT_URL.test(text);
}

/** The queues a settings document says to serve, in the order they were added. */
export function queuesOf(settings: unknown): AutomergeUrl[] {
  const queues = (settings as PoolSettings | undefined)?.queues;
  if (!queues || typeof queues !== 'object') {
    return [];
  }
  return Object.keys(queues).filter((key) => isQueueUrl(key) && (queues as any)[key]) as AutomergeUrl[];
}

/** Serve `queue`, or stop serving it. Call it inside a change to the settings document. */
export function setServing(settings: PoolSettings, queue: AutomergeUrl, serving: boolean) {
  if (!settings.queues || typeof settings.queues !== 'object') {
    settings.queues = {};
  }
  if (serving) {
    settings.queues[queue] = true;
  } else if (Object.hasOwn(settings.queues, queue)) {
    delete settings.queues[queue];
  }
}

/** Write what the pool says of itself, touching only what differs, so a pool that starts again changes nothing. */
export function sayWhoWeAre(settings: PoolSettings, self: PoolSelf) {
  if (!settings.pool || typeof settings.pool !== 'object') {
    settings.pool = { ...self, has: [...self.has] };
    return;
  }
  const pool = settings.pool;
  for (const key of ['id', 'where', 'slots', 'version'] as const) {
    if (self[key] !== undefined && pool[key] !== self[key]) {
      (pool as any)[key] = self[key];
    }
  }
  if (JSON.stringify(pool.has) !== JSON.stringify(self.has)) {
    pool.has = [...self.has];
  }
}

export const PoolSettingsDatatype: DatatypeImplementation<PoolSettings> = {
  init(doc: PoolSettings) {
    doc.queues = {};
  },
  getTitle(doc: PoolSettings) {
    return doc.title ?? 'Task pool';
  },
  setTitle(doc: PoolSettings, title: string) {
    doc.title = title;
  },
};
