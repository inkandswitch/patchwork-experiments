import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { AutomergeUrl, Repo } from '@automerge/automerge-repo/slim';
import { useDocSignal } from '@automerge/automerge-repo-solid-primitives';
import type { Queue } from './datatype';
import { getContactUrl } from './helpers';
import { ownQueueOf, served, servedOf, type Serving, type TasksStorage } from './task-client.js';
import { BEAT_MS, waitingWork, type Task } from './task-rules.js';
import { delisted } from './queue-history.js';
import type { PoolHostStatus } from './browser/pool-host';
import { readBrowserPoolId } from './browser/pool-id';
import type { RunHere } from './pool';
import { poolWords } from './pool-words';
import { codeName } from './jobs-view';

// What this computer is doing for its person's tasks, as the badge's popover
// shows it: a sentence, what this browser's pool runs just now and for which
// queue, and a line for every queue it serves or could (those the person's
// task storage lists, their own queue, and those pages of this browser lend
// it to), each with what it has still to do and who serves it. Every line opens its
// queue's page, where the rest is.
//
// What the pool runs is said by the tab that runs it (`work`, pool-host.ts),
// so every tab of the browser shows the same thing.

/** How a queue comes to be listed here. */
type Why = { served: boolean; own: boolean; lent: boolean };

export const Overview = (props: {
  repo: Repo;
  storage: TasksStorage | undefined;
  pool: PoolHostStatus;
  /** Opens a queue's page. */
  open: (queueUrl: AutomergeUrl) => void;
}) => {
  const work = () => props.pool.work;
  const runs = () => work()?.runs ?? [];

  const [now, setNow] = createSignal(Date.now());
  const tick = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(tick));

  // own first, then served, then lent (each line orders itself no further: titles load late)
  const queues = createMemo(() => {
    const listed = Object.keys(servedOf(props.storage));
    const own = ownQueueOf(props.storage);
    const lent = (work()?.serving ?? []).filter((url) => !listed.includes(url));
    return [...new Set([...(own ? [own] : []), ...listed, ...lent])].map((url) => ({
      url: url as AutomergeUrl,
      why: {
        served: listed.includes(url),
        own: url === own,
        lent: lent.includes(url),
      } satisfies Why,
    }));
  });

  // what each queue lists and has not finished, running or not: which are
  // running elsewhere is in each task's document, which only the queue's page reads
  const [toDo, setToDo] = createSignal<Record<string, number>>({});
  const totalToDo = () => Object.values(toDo()).reduce((sum, n) => sum + n, 0);

  return (
    <div class="tq-overview">
      <header class="tq-overview-head">
        <p class="tq-overview-lede" data-pool-state={props.pool.state}>
          {summary(props.pool, totalToDo(), queues().length)}
        </p>
        <Show when={work()}>
          {(w) => (
            <p class="tq-overview-note">
              {runs().length} of {w().slots} slot{w().slots === 1 ? '' : 's'} busy
              {w().name ? ` · ${w().name}` : ''}
            </p>
          )}
        </Show>
        <Show when={!work()}>
          <p class="tq-overview-note">{poolWords(props.pool).long}</p>
        </Show>
      </header>

      <Show when={runs().length > 0}>
        <section class="tq-overview-section" aria-label="Running here">
          <h2 class="tq-overview-title">Running here</h2>
          <ul class="tq-overview-list">
            <For each={runs()}>
              {(run) => <RunRow repo={props.repo} run={run} now={now()} open={props.open} />}
            </For>
          </ul>
        </section>
      </Show>

      <section class="tq-overview-section" aria-label="Queues">
        <h2 class="tq-overview-title">Queues</h2>
        <Show
          when={queues().length > 0}
          fallback={
            <p class="tq-overview-note">
              No task queue yet: your own is made when a page first needs one.
            </p>
          }
        >
          <ul class="tq-overview-list">
            <For each={queues()}>
              {(queue) => (
                <QueueRow
                  repo={props.repo}
                  url={queue.url}
                  why={queue.why}
                  runs={runs().filter((run) => run.queue === queue.url).length}
                  poolId={props.pool.id ?? readBrowserPoolId()}
                  servedHere={work()?.serving.includes(queue.url) ?? false}
                  now={now()}
                  open={props.open}
                  toDo={(n) =>
                    setToDo((all) => (all[queue.url] === n ? all : { ...all, [queue.url]: n }))
                  }
                />
              )}
            </For>
          </ul>
        </Show>
      </section>
    </div>
  );
};

/** The sentence at the top: what this browser's pool is doing, in a few words. */
export function summary(pool: PoolHostStatus, toDo: number, queues: number): string {
  const work = pool.work;
  if (!work) {
    return pool.state === 'unavailable' || pool.outdated
      ? 'This browser can’t run tasks just now.'
      : 'This browser isn’t running tasks just now.';
  }
  const running = work.runs.length;
  if (running > 0) {
    const forQueues = new Set(work.runs.map((run) => run.queue)).size;
    return `Running ${running} task${running === 1 ? '' : 's'} for ${forQueues === 1 ? 'one queue' : `${forQueues} queues`}.`;
  }
  const these = queues === 1 ? 'its queue' : `its ${queues} queues`;
  return toDo > 0
    ? `Idle here, with ${toDo} task${toDo === 1 ? '' : 's'} still to do in ${these}.`
    : `Idle, with nothing to do in ${these}.`;
}

const RunRow = (props: {
  repo: Repo;
  run: RunHere;
  now: number;
  open: (url: AutomergeUrl) => void;
}) => {
  const [task] = useDocSignal<Task>(() => props.run.task, { repo: props.repo });
  const [queue] = useDocSignal<Queue>(() => props.run.queue, { repo: props.repo });
  return (
    <li>
      <button type="button" class="tq-overview-row" onClick={() => props.open(props.run.queue)}>
        <span class="tq-overview-mark" data-mark="running" aria-hidden="true" />
        <span class="tq-overview-main">
          <span class="tq-overview-name">
            {task()?.title ?? codeName(task()?.importUrl ?? null)}
          </span>
          <span class="tq-overview-detail tq-overview-detail--one-line">
            for {queue()?.title ?? 'a queue'}
          </span>
        </span>
        <span class="tq-overview-side">
          {props.run.since === undefined ? 'starting' : elapsed(props.now - props.run.since)}
        </span>
      </button>
    </li>
  );
};

const QueueRow = (props: {
  repo: Repo;
  url: AutomergeUrl;
  why: Why;
  runs: number;
  poolId: string | null;
  /** Whether this browser's pool serves it, as the pool itself says. */
  servedHere: boolean;
  now: number;
  open: (url: AutomergeUrl) => void;
  toDo: (n: number) => void;
}) => {
  const [queue] = useDocSignal<Queue>(() => props.url, { repo: props.repo });
  const [pools, setPools] = createSignal<Serving[]>([]);
  onCleanup(served(props.repo, props.url, setPools));
  const toDo = () => waitingWork(queue()).length;
  createEffect(() => props.toDo(toDo()));
  onCleanup(() => props.toDo(0));
  const last = createMemo(() => delisted(queue() as any, 1)[0]?.at);
  const contact = getContactUrl();
  // Pools say they serve a queue every beat, so who serves it is known only
  // a beat after listening starts; this browser's own pool says so at once.
  const [listened, setListened] = createSignal(false);
  const beat = setTimeout(() => setListened(true), BEAT_MS + 500);
  onCleanup(() => clearTimeout(beat));
  const servers = () => [
    ...(props.servedHere ? ['this browser'] : []),
    ...pools()
      .filter((pool) => !(props.servedHere && pool.pool === props.poolId))
      .map((pool) =>
        pool.pool === props.poolId
          ? 'this browser'
          : `${pool.name || 'a machine'}${contact && pool.contact === contact ? ' (yours)' : ''}`,
      ),
  ];
  const mark = () => (props.runs > 0 ? 'running' : toDo() > 0 ? 'to-do' : null);
  return (
    <li>
      <button type="button" class="tq-overview-row" onClick={() => props.open(props.url)}>
        <span class="tq-overview-mark" data-mark={mark() ?? undefined} aria-hidden="true" />
        <span class="tq-overview-main">
          <span class="tq-overview-name">
            <span class="tq-overview-name-text">{queue()?.title ?? 'Task queue'}</span>
            <Show when={props.why.own}>
              <span class="tq-tag">yours</span>
            </Show>
            <Show when={props.why.lent}>
              <span class="tq-tag">lent by a page</span>
            </Show>
            <Show when={!props.why.served && !props.why.lent}>
              <span class="tq-tag">not served</span>
            </Show>
          </span>
          <span class="tq-overview-detail">
            {[
              props.runs > 0
                ? `${toDo()} to do, ${props.runs} of them running here`
                : `${toDo()} to do`,
              servers().length
                ? `served by ${servers().join(', ')}`
                : listened()
                  ? 'no one heard serving it'
                  : 'listening for who serves it…',
            ].join(' · ')}
          </span>
        </span>
        <span class="tq-overview-side">
          <Show when={last()}>{(at) => `done ${ago(props.now - at())}`}</Show>
        </span>
      </button>
    </li>
  );
};

/** A duration as a running clock: "8 s", "3 min", "2 h 5 min". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** How long ago, for people: "just now", "3 min ago", "yesterday". */
export function ago(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return h < 48 ? 'yesterday' : `${Math.floor(h / 24)} days ago`;
}
