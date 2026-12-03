// A run worker on Cloudflare: a Durable Object facet, loaded from a Dynamic
// Worker whose modules are this script, Automerge's and Subduction's wasm, and
// one task's code (code.ts). The pool's Durable Object (host.ts) owns it and
// can abort it.
//
// It is ../run-worker.ts unchanged. What is different is how its one channel
// and its pipe reach the pool: a run worker elsewhere is handed a MessagePort,
// and a port cannot cross into another isolate, so the pool hands this facet
// an RPC stub (`HostPort` in executor.ts) and each side bridges a local
// MessageChannel to the other over it. The run worker's Repo gets one end of
// that channel as its pipe, exactly as in a thread.
//
// The facet is loaded with `globalOutbound: null`: its code reaches nothing but
// the pool's stub. No fetch, no sockets.

import { DurableObject } from 'cloudflare:workers';
import * as Automerge from '@automerge/automerge';
import * as AutomergeRepo from '@automerge/automerge-repo';
import * as Plugins from '@inkandswitch/patchwork-plugins';
import { serve, type FromRunWorker, type ToRunWorker } from '../run-worker';

/**
 * What task code imports by bare name gets these, the same instances the
 * facet's Repo uses: code.ts writes a small module for each name that
 * re-exports from here.
 */
export const __shared: Record<string, unknown> = {
  '@automerge/automerge': Automerge,
  '@automerge/automerge/slim': Automerge,
  '@automerge/automerge-repo': AutomergeRepo,
  '@automerge/automerge-repo/slim': AutomergeRepo,
  '@inkandswitch/patchwork-plugins': Plugins,
};

/** The pool's side, as this facet sees it (executor.ts's HostPort). */
interface Host {
  post(message: FromRunWorker): Promise<void>;
  pipe(data: unknown): Promise<void>;
  dup?(): Host;
}

export class RunWorker extends DurableObject {
  private host: Host | null = null;
  private listener: ((message: ToRunWorker) => void) | null = null;
  /** The pool's side of the pipe, bridged over RPC; and the run worker's side. */
  private bridge: MessagePort | null = null;
  private link: MessagePort | null = null;

  /** Takes the pool's stub, and starts the run worker on a channel to it. */
  start(host: Host) {
    // a stub passed in a call is let go when the call returns, unless kept
    this.host = host.dup ? host.dup() : host;
    const { port1, port2 } = new MessageChannel();
    this.link = port1;
    this.bridge = port2;
    port2.onmessage = (event) => {
      this.host?.pipe(event.data).catch(() => {}); // the pool has let this facet go
    };
    serve({
      post: (message) => {
        this.host?.post(message).catch(() => {});
      },
      onMessage: (listener) => {
        this.listener = listener;
      },
    });
  }

  /** What the pool says to the run worker; its settings get this facet's end of the pipe. */
  tell(message: ToRunWorker) {
    if (!this.listener) {
      throw new Error('a run facet was told something before it was started');
    }
    if (message.type === 'settings') {
      message = { ...message, settings: { ...message.settings, link: this.link! } };
    }
    this.listener(message);
  }

  /** What the pool's Repo sends the run worker's. */
  pipe(data: unknown) {
    this.bridge?.postMessage(data);
  }

  /** The pool asks this every few seconds while a run is out: a facet that is gone rejects. */
  ping() {
    return true;
  }
}

export default {
  fetch() {
    return new Response('a run facet is reached through its pool', { status: 404 });
  },
};
