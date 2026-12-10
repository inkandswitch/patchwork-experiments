/**
 * messages.js — how the task system's messages travel, and what they are.
 *
 * Nothing that is said this way is kept: a message tells whoever is
 * listening now that a run is going on, or that a pool serves a queue. What
 * is true of a task is in its document (task-rules.js); these are how
 * machines hear of each other in between.
 */

/** @typedef {import('./task-rules.js').LogLine} LogLine */

// Messages
//
// Each goes out twice. Once as an ephemeral message on a document, which the
// sync server passes to everyone who has that document open: that is how it
// reaches other machines. And once on a BroadcastChannel, which reaches this
// machine's own pages and workers directly, with or without a server. A
// neighbour therefore hears most messages twice, so every message carries who
// sent it and a number (`from`, `seq`), and `listen` passes each on once.

/** The BroadcastChannel that carries messages between one origin's pages and workers (and one Node process's threads). */
export const LOCAL_MESSAGES_CHANNEL = 'patchwork-tasks-messages';

/**
 * Said on a task's channel by the pool running it, every BEAT_MS and
 * whenever there is news: the run is going on, with what its code last
 * reported and the lines it has logged since the last message.
 * @typedef {{ type: 'task progress', run: string, progress?: unknown, logs?: LogLine[], from: string, seq: number }} RunProgressMessage
 */

/**
 * Said on a queue's channel by each pool serving it, every BEAT_MS and
 * whenever how many of its slots are busy changes: who it is, how many slots
 * it has and how many are busy, and what it has (see `satisfies`). No slots
 * means it is not taking: a pool says so while it is still listening to the
 * queue (its first LISTEN_MS there), and last, as it stops or stops serving it.
 * Advice: no rule depends on it. People and askers read it to say why work
 * waits; pools read it to hold back for the pool a task prefers.
 * It also says the number of the rules it goes by (`RULES` in task-rules.js; one that says none goes by the first).
 * And, where it knows, whose machine it is: the url of that person's contact document (`contact`). For people; no rule reads it.
 * And how many of its runs are this queue's (`running`; `busy` counts its runs for every queue it serves). For people; no rule reads it, and a pool too old to say it says nothing.
 * @typedef {{ type: 'serving', pool: string, name: string, slots: number, busy: number, running?: number, has: string[], rules?: number, contact?: string, from: string, seq: number }} ServingMessage
 */

/** @type {BroadcastChannel | undefined} */
let local;
/** @type {Set<(envelope: { channel: string, message: any }) => void>} */
const localListeners = new Set();

/** @returns {BroadcastChannel} */
function localChannel() {
  if (!local && typeof BroadcastChannel === 'undefined') {
    // a place with nothing beside it to tell (a Cloudflare Durable Object): only the far route
    local = /** @type {any} */ ({ postMessage() {} });
  }
  if (!local) {
    local = new BroadcastChannel(LOCAL_MESSAGES_CHANNEL);
    local.onmessage = ({ data }) => {
      for (const listener of localListeners) {
        listener(data);
      }
    };
    // a process that has only this left to wait for may end
    /** @type {any} */ (local).unref?.();
  }
  return local;
}

/**
 * Makes the stamps one sender puts on what it sends: a name of its own, new
 * each time it starts, and a count per channel.
 * @returns {(channel: string) => { from: string, seq: number }}
 */
export function stamper() {
  const from = crypto.randomUUID();
  /** @type {Map<string, number>} */
  const next = new Map();
  return (channel) => {
    const seq = next.get(channel) ?? 0;
    next.set(channel, seq + 1);
    return { from, seq };
  };
}

/**
 * Sends a stamped message to everyone listening on `handle`'s channel, near and far.
 * @param {any} handle  a DocHandle
 * @param {{ from: string, seq: number }} message
 */
export function send(handle, message) {
  handle.broadcast(message);
  localChannel().postMessage({ channel: handle.url, message });
}

/** How many recent stamps a listener remembers: far more than can be in flight at once. */
const REMEMBERED = 500;

/**
 * Calls `onMessage` once for each stamped message sent on `handle`'s channel,
 * by either route, or, with `local: false`, only by the handle's own (what
 * reaches its Repo, by the sync server). Other tools broadcast on the same
 * documents (presence, for one); what they send carries no stamp and is not
 * passed on. Returns how to stop.
 * @param {any} handle  a DocHandle
 * @param {(message: any) => void} onMessage
 * @param {{ local?: boolean }} [options]
 * @returns {() => void}
 */
export function listen(handle, onMessage, { local = true } = {}) {
  /** @type {Set<string>} */
  const seen = new Set();
  const deliver = (/** @type {any} */ message) => {
    if (typeof message?.from !== 'string' || typeof message?.seq !== 'number') {
      return;
    }
    const stamp = `${message.from}#${message.seq}`;
    if (seen.has(stamp)) {
      return;
    }
    seen.add(stamp);
    if (seen.size > REMEMBERED) {
      // a Set keeps the order things were added in, so this is the oldest
      seen.delete(/** @type {string} */ (seen.values().next().value));
    }
    onMessage(message);
  };
  const onEphemeral = (/** @type {{ message: unknown }} */ payload) => deliver(payload.message);
  const onLocal = (/** @type {{ channel: string, message: unknown }} */ envelope) => {
    if (envelope?.channel === handle.url) {
      deliver(envelope.message);
    }
  };
  handle.on('ephemeral-message', onEphemeral);
  if (local) {
    localChannel();
    localListeners.add(onLocal);
  }
  return () => {
    handle.off('ephemeral-message', onEphemeral);
    localListeners.delete(onLocal);
  };
}
