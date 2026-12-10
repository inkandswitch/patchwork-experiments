// A machine's pool on Cloudflare: a Durable Object that serves task queues,
// running each task's code in a Dynamic Worker isolate it owns.
//
// It is ../node/host.ts in another place. The pool (../pool.ts) runs in the
// Durable Object with a Repo of its own, which alone has a socket (to the sync
// server); each task's code runs in a facet loaded from a Dynamic Worker
// (executor.ts), which reaches documents only through a pipe to that Repo, and
// nothing else: it is loaded with no network at all.
//
// Like the Node host, it is an automerge peer, not a service: work reaches it
// through queues, never through a request. What it serves is a document, its
// settings (../pool-settings.ts), which it makes as it first starts and
// follows from then on: open that document in Patchwork to add or take out a
// queue. Whoever has its url configures the pool. The one HTTP route says
// where it is, and needs POOL_KEY:
//
//   GET    /pools/<name>  {"settings": "automerge:…", id, has, slots, busy, queues}
//   DELETE /pools/<name>  forget it: stop, keep nothing, wake no more (the
//                         settings document stays where it is, unserved)
//
// Each <name> is a pool of its own (its own Durable Object, id and settings).
//
// What it keeps: its id, its settings document's url and the queues that
// document last listed, in the Durable Object's storage, so that it serves
// those at once as it starts, before (or without) reaching the sync server.
// Documents are kept only in memory. An alarm wakes it every ALARM_MS, so that
// it is always there to hear its settings change; one the runtime let go of
// comes back on it with an empty Repo and finds everything again from the sync
// server. The runs it had then are recorded lost by the rules every pool
// follows, and taken again.

import { DurableObject } from 'cloudflare:workers';
import { Repo, initSubduction } from '@automerge/automerge-repo';
import type { AutomergeUrl } from '@automerge/automerge-repo/slim';
import type { DocHandle } from '@automerge/automerge-repo/slim';
import { Pool, type Docs } from '../pool';
import { POOL_SETTINGS_DATATYPE_ID } from '../ids';
import { queuesOf, sayWhoWeAre, type PoolSettings } from '../pool-settings';
// @ts-ignore built beside the host (scripts/build-cloudflare.mjs)
import runtime from '../../dist-cloudflare/runtime.mjs';
import { pipe } from '../pipe';
import { CloudflareExecutor } from './executor';
import { codeFor } from './code';
import { workerdPort } from './port';

const DEFAULT_SYNC_SERVER_URL = 'wss://subduction.sync.inkandswitch.com';
/** How often the Durable Object is woken: it stays to hear its settings, and one the runtime let go of serves again. */
const ALARM_MS = 30_000;

interface Env {
  POOLS: DurableObjectNamespace<TaskPool>;
  LOADER: any;
  /** Required for every route. */
  POOL_KEY?: string;
  SYNC_URL?: string;
  /** Runs at once, per pool; a Durable Object may have ten Dynamic Workers at a time. */
  SLOTS?: string;
  VERBOSE?: string;
  /** Which deploy this is (wrangler's version_metadata). */
  CF_VERSION?: { id: string; tag?: string; timestamp?: string };
}

export class TaskPool extends DurableObject<Env> {
  private repo!: Repo;
  private pool!: Pool;
  private id!: string;
  private name = '';
  private queues: AutomergeUrl[] = [];
  private settingsUrl!: AutomergeUrl;
  private settings: DocHandle<PoolSettings> | null = null;
  private following: Promise<void> | null = null;
  private forgotten = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(() => this.boot());
  }

  private async boot() {
    await initSubduction();
    this.repo = new Repo({ network: [], subductionWebsocketEndpoints: [this.env.SYNC_URL ?? DEFAULT_SYNC_SERVER_URL] } as any);
    this.id = (await this.ctx.storage.get<string>('pool-id')) ?? crypto.randomUUID();
    await this.ctx.storage.put('pool-id', this.id);
    this.name = (await this.ctx.storage.get<string>('name')) ?? (this.ctx.id as { name?: string }).name ?? '';
    this.queues = (await this.ctx.storage.get<AutomergeUrl[]>('queues')) ?? [];
    const kept = await this.ctx.storage.get<AutomergeUrl>('settings');
    if (kept) {
      this.settingsUrl = kept;
    } else {
      // (a pool's own document, never draft content: see task-client.js)
      const made = this.repo.create<PoolSettings & { '@patchwork': { type: string; draftContent: false } }>({
        '@patchwork': { type: POOL_SETTINGS_DATATYPE_ID, draftContent: false },
        title: `${this.name || 'A pool'} on Cloudflare`,
        queues: {},
      });
      this.settingsUrl = made.url;
      await this.ctx.storage.put('settings', made.url);
    }
    const say = this.env.VERBOSE ? (line: string) => console.log(`pool ${this.id.slice(0, 8)}: ${line}`) : undefined;
    const repo = this.repo;
    const executor = new CloudflareExecutor({
      facets: (this.ctx as any).facets,
      loader: this.env.LOADER,
      code: (importUrl) => codeFor(repo as any, importUrl),
      link: () => {
        const { port1, port2 } = new MessageChannel();
        return { port: port2, end: pipe(repo as any, workerdPort(port1)) };
      },
      taskBytes: async (taskUrl) => repo.export(taskUrl as any),
      say,
    });
    this.pool = new Pool({
      repo: repo as unknown as Docs,
      id: this.id,
      name: `cloudflare ${this.name || this.id.slice(0, 8)}`,
      slots: Number(this.env.SLOTS ?? 4),
      has: ['cloudflare', 'isolate'],
      executor,
      queues: this.queues,
    });
    // not awaited: with no sync server it serves what it kept, and tries again on its alarm
    this.follow();
    await this.wake();
  }

  private async wake() {
    await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  async alarm() {
    if (this.forgotten) {
      return;
    }
    // being here is most of the point: the constructor has served the queues again
    this.follow();
    await this.wake();
  }

  /** Find the settings document, if it isn't found yet, and serve what it lists whenever that changes. */
  private follow() {
    if (this.settings || this.following || this.forgotten) {
      return;
    }
    this.following = (async () => {
      const handle = (await this.repo.find<PoolSettings>(this.settingsUrl)) as unknown as DocHandle<PoolSettings>;
      if (this.forgotten) {
        return;
      }
      this.settings = handle;
      handle.change((doc) =>
        sayWhoWeAre(doc, {
          id: this.id,
          where: 'Cloudflare',
          has: this.pool.has,
          slots: Number(this.env.SLOTS ?? 4),
          version: this.env.CF_VERSION?.id ?? runtime.version,
        }),
      );
      const heard = () => void this.setQueues(queuesOf(handle.doc()));
      handle.on('change', heard);
      heard();
    })()
      .catch((error) => console.log(`pool ${this.id.slice(0, 8)}: its settings ${this.settingsUrl} weren't found (${error?.message ?? error}); trying again in ${ALARM_MS / 1000} s`))
      .finally(() => (this.following = null));
  }

  private async setQueues(queues: AutomergeUrl[]) {
    if (this.forgotten || (queues.length === this.queues.length && queues.every((queue, i) => queue === this.queues[i]))) {
      return;
    }
    this.queues = queues;
    this.pool.serve(this.queues);
    await this.ctx.storage.put('queues', this.queues);
  }

  private status() {
    return {
      settings: this.settingsUrl,
      id: this.id,
      name: this.name,
      has: this.pool.has,
      slots: Number(this.env.SLOTS ?? 4),
      version: this.env.CF_VERSION?.id,
      busy: this.pool.busy,
      queues: this.queues,
    };
  }

  /** Stop, keep nothing, wake no more; asked for again, it starts afresh (a new id, a new settings document). */
  private async forget() {
    this.forgotten = true;
    this.settings?.off('change');
    this.settings = null;
    await this.pool.stop();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await (this.repo as any).shutdown?.();
    this.name = '';
  }

  async fetch(request: Request): Promise<Response> {
    if (this.forgotten) {
      this.forgotten = false;
      await this.ctx.blockConcurrencyWhile(() => this.boot());
    }
    const [, , name = 'default', verb = ''] = new URL(request.url).pathname.split('/');
    if (!this.name) {
      this.name = name;
      await this.ctx.storage.put('name', name);
    }
    if (request.method === 'GET' && !verb) {
      return Response.json(this.status());
    }
    if (request.method === 'DELETE' && !verb) {
      const was = this.status();
      await this.forget();
      return Response.json({ forgotten: was });
    }
    return new Response(`a pool is told what to serve by its settings document, ${this.settingsUrl}`, { status: 404 });
  }
}

/** Whether two strings are the same, taking as long whatever they are. */
function sameText(a: string, b: string): boolean {
  const [x, y] = [new TextEncoder().encode(a), new TextEncoder().encode(b)];
  return x.byteLength === y.byteLength && (crypto.subtle as any).timingSafeEqual(x, y);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const [, root, name] = url.pathname.split('/');
    if (root !== 'pools' || !name || !/^[\w-]{1,64}$/.test(name)) {
      return new Response('a task pool: GET /pools/<name> says where its settings document is', { status: 404 });
    }
    if (!env.POOL_KEY) {
      return new Response('this pool has no POOL_KEY set, so it takes no orders', { status: 503 });
    }
    if (!sameText(request.headers.get('authorization') ?? '', `Bearer ${env.POOL_KEY}`)) {
      return new Response('unauthorized', { status: 401 });
    }
    return env.POOLS.get(env.POOLS.idFromName(name)).fetch(request);
  },
} satisfies ExportedHandler<Env>;
