// task_run: an agent's way to have work done as a task, beside the person's
// way (the queue browser's "New task"). It asks the person's own queue
// through `doWork`, as a tool in a page does, so it is a host tool: a burst
// parks the call, and a page showing the session runs it with the page's
// context (agent TOOLS.md, "Where a call runs").
//
// It waits for the task for at most `waitMs`. Work still waiting or running
// then goes on; the call says so, and asking again under the same key waits
// for that same task (asking under a key whose task has not ended is asking
// once), so nothing is run twice for being waited on twice. When its patience
// runs out it stops following the task too (`doWork`'s `until`), and the
// task goes on.

import { doWork, CANCELLED, NOT_WAITED_FOR } from './task-client.js';

export const WAIT_MS = 120_000;
const MAX_WAIT_MS = 600_000;
const RESULT_CHARS = 20_000;
const LOG_LINES = 20;

/** @param {string} code */
export const dataUrlOf = (code) => 'data:text/javascript,' + encodeURIComponent(code);

/**
 * @param {{ code?: string, importUrl?: string, input?: unknown, key?: string, needs?: string[], waitMs?: number }} input
 * @param {{ repo: any, signal?: AbortSignal }} ctx
 */
export async function execute(input, ctx) {
  const { code, importUrl: given, key, needs } = input ?? {};
  if ((code == null) === (given == null)) {
    throw new Error('Give exactly one of `code` (the module\'s source, run as a data: URL) or `importUrl` (where the module is).');
  }
  if (code != null && !/\bexport\s+default\b/.test(String(code))) {
    throw new Error('The code needs `export default async (input, ctx) => result`: the task runs its default export.');
  }
  const importUrl = code != null ? dataUrlOf(String(code)) : String(given);
  const waitMs = Math.min(MAX_WAIT_MS, Math.max(1_000, Number(input?.waitMs ?? WAIT_MS)));
  const taskKey = key ?? `agent-task:${crypto.randomUUID()}`;

  /** @type {any} */ let last = null;
  const stopWaiting = new AbortController();
  ctx.signal?.addEventListener('abort', () => stopWaiting.abort(), { once: true });
  // doWork's signal stops the task; only the session's own stop does that.
  // Running out of patience only stops this call from waiting, and from
  // following: that is `until`.
  const outOfPatience = new AbortController();
  const work = doWork(
    ctx.repo,
    { importUrl, input: input?.input ?? null, key: taskKey, ...(needs?.length ? { needs } : {}) },
    { onProgress: (view) => (last = view), signal: stopWaiting.signal, until: outOfPatience.signal },
  ).then(
    (result) => ({ ended: true, ok: true, result }),
    (error) => (error?.message === NOT_WAITED_FOR ? { ended: false } : { ended: true, ok: false, error: String(error?.message ?? error) }),
  );
  /** @type {ReturnType<typeof setTimeout> | undefined} */ let timer;
  const patience = new Promise((resolve) => {
    timer = setTimeout(() => {
      outOfPatience.abort();
      resolve({ ended: false });
    }, waitMs);
  });
  const outcome = /** @type {any} */ (await Promise.race([work, patience]));
  clearTimeout(timer);

  const facts = { key: taskKey, taskUrl: last?.taskUrl ?? null, state: outcome.ended ? (outcome.ok ? 'succeeded' : last?.state === 'cancelled' || outcome.error === CANCELLED ? 'cancelled' : 'failed') : (last?.state ?? 'waiting') };
  const lines = [`Task under key "${taskKey}": ${facts.state}.`];
  if (facts.taskUrl) lines.push(`Task document: ${facts.taskUrl}`);
  if (outcome.ok) lines.push('', 'Result:', clip(JSON.stringify(outcome.result ?? null, null, 2)));
  if (outcome.ended && !outcome.ok) lines.push('', `Error: ${outcome.error}`);
  if (!outcome.ended) {
    lines.push('', `Not ended after ${Math.round(waitMs / 1000)} s; it goes on.`);
    if (!last || last.state === 'waiting') {
      lines.push('Waiting means no pool serving the queue has taken it: none has what it needs, or none is serving. The queue browser says which.');
    }
    lines.push(`Call task_run again with key "${taskKey}" and the same code to keep waiting for this same task, or doc_read the task document for its runs.`);
  }
  const logs = (last?.logs ?? []).slice(-LOG_LINES).map((/** @type {any} */ line) => `  ${line.message ?? JSON.stringify(line)}`);
  if (logs.length) lines.push('', 'Log:', ...logs);
  return { text: lines.join('\n'), facts };
}

/** @param {string} text */
function clip(text) {
  return text.length > RESULT_CHARS ? `${text.slice(0, RESULT_CHARS)}\n… (${text.length - RESULT_CHARS} more characters; return a document url for large results)` : text;
}

export const present = {
  verb: 'run task',
  detail: (/** @type {any} */ input) => input?.key ?? (input?.code != null ? 'inline code' : input?.importUrl ?? null),
};

/** @param {any} _input @param {any} _output @param {any} facts */
export function summarize(_input, _output, facts) {
  return `task ${facts?.state ?? 'asked'}`;
}

export default { execute, present, summarize };
