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
import type { RunDone, RunHere } from './pool';
import { poolWords } from './pool-words';
import { codeName } from './jobs-view';
import { useQueueName } from './doc-title';
import { ProgressBar, progressWords, useRunProgress } from './progress-view';
import { describeAvailability, useAvailabilityStatus } from './availability-view';
import { ago, duration, elapsed } from './time-words';

export { ago, duration, elapsed };

// What this computer is doing for its person's tasks, as the badge's popover
// shows it: a sentence; what this browser's pool runs just now, each run with
// what its code last said of its progress; what it finished in the last two
// minutes, so that a burst of short tasks can still be seen once it is over;
// and a line for every queue it serves or could (those the person's task
// storage lists, their own queue, and those pages of this browser lend it
// to), each with what it has still to do and who serves it. A queue made for
// a document (an ambsheet's) is named as that document is named now. Every
// line opens its queue's page, where the rest is.
//
// What the pool runs and has finished is said by the tab that runs it, the
// moment it changes (`work`, pool-host.ts), so every tab of the browser shows
// the same thing; progress is heard on each task's channel.

/** How long a finished run is shown under "Just finished". */
export const RECENT_MS = 2 * 60_000;

/** How many finished runs are shown at most. */
const RECENT_SHOWN = 5;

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

  const recent = () => (work()?.done ?? []).filter((done) => now() - done.ended < RECENT_MS).slice(0, RECENT_SHOWN);

  // Each status the pool sends is a fresh copy of its lists, so a row is
  // keyed by what it is about, not by the object that says so: kept, it keeps
  // what it has heard (a run's progress, who serves a queue) across statuses.
  const runsByKey = createMemo(() => new Map(runs().map((run) => [runKey(run), run])));
  const runKeys = createMemo(() => [...runsByKey().keys()], undefined, { equals: sameList });
  const doneByKey = createMemo(() => new Map(recent().map((done) => [runKey(done), done])));
  const doneKeys = createMemo(() => [...doneByKey().keys()], undefined, { equals: sameList });
  const availability = useAvailabilityStatus();

  // own first, then served, then lent (each line orders itself no further: titles load late)
  const listed = createMemo(() => Object.keys(servedOf(props.storage)), undefined, { equals: sameList });
  const own = () => ownQueueOf(props.storage);
  const lent = createMemo(() => (work()?.serving ?? []).filter((url) => !listed().includes(url)), undefined, { equals: sameList });
  const queues = createMemo(
    () => [...new Set([...(own() ? [own()!] : []), ...listed(), ...lent()])] as AutomergeUrl[],
    undefined,
    { equals: sameList },
  );
  const whyOf = (url: string): Why => ({ served: listed().includes(url), own: url === own(), lent: lent().includes(url) });

  // what each queue lists and has not finished, running or not, and what each
  // is called: which are running elsewhere is in each task's document, which
  // only the queue's page reads
  const [toDo, setToDo] = createSignal<Record<string, number>>({});
  const [names, setNames] = createSignal<Record<string, string>>({});
  const totalToDo = () => Object.values(toDo()).reduce((sum, n) => sum + n, 0);

  /** Why the pool takes nothing new just now, when it is running and something stops it. */
  const held = () => {
    if (!work()) return null;
    if (props.pool.outdated) {
      return 'It takes nothing from some of these queues: another machine serves them with a newer version of Tasks. Reload this page to catch up.';
    }
    const status = availability();
    return status && !status.available ? describeAvailability(status) : null;
  };

  return (
    <div class="tq-overview">
      <header class="tq-overview-head">
        <p class="tq-overview-lede" data-pool-state={props.pool.state}>
          {summary(props.pool, {
            toDo: totalToDo(),
            queues: queues().length,
            lastEnded: recent().length > 0 ? now() - recent()[0].ended : null,
            nameOf: (url) => names()[url] ?? null,
          })}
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
        <Show when={held()}>
          {(why) => <p class="tq-overview-note tq-overview-held">{why()}</p>}
        </Show>
      </header>

      <Show when={runs().length > 0}>
        <section class="tq-overview-section" aria-label="Running here">
          <h2 class="tq-overview-title">Running here</h2>
          <ul class="tq-overview-list">
            <For each={runKeys()}>
              {(key) => (
                <Show when={runsByKey().get(key)}>
                  {(run) => (
                    <RunRow repo={props.repo} run={run()} now={now()} sayQueue={new Set(runs().map((r) => r.queue)).size > 1} open={props.open} />
                  )}
                </Show>
              )}
            </For>
          </ul>
        </section>
      </Show>

      <Show when={recent().length > 0}>
        <section class="tq-overview-section" aria-label="Just finished">
          <h2 class="tq-overview-title">Just finished</h2>
          <ul class="tq-overview-list">
            <For each={doneKeys()}>
              {(key) => (
                <Show when={doneByKey().get(key)}>
                  {(done) => <DoneRow repo={props.repo} done={done()} now={now()} open={props.open} />}
                </Show>
              )}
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
              {(url) => (
                <QueueRow
                  repo={props.repo}
                  url={url}
                  why={whyOf(url)}
                  runs={runs().filter((run) => run.queue === url).length}
                  poolId={props.pool.id ?? readBrowserPoolId()}
                  servedHere={work()?.serving.includes(url) ?? false}
                  now={now()}
                  open={props.open}
                  toDo={(n) => setToDo((all) => (all[url] === n ? all : { ...all, [url]: n }))}
                  named={(title) => setNames((all) => (all[url] === title ? all : { ...all, [url]: title }))}
                />
              )}
            </For>
          </ul>
        </Show>
      </section>
    </div>
  );
};

/** What the popover's sentence is made from, besides the pool host's status. */
export type Tally = {
  /** What its queues list and have not finished. */
  toDo: number;
  /** How many queues it lists. */
  queues: number;
  /** How long ago the last run shown under "Just finished" ended, if one is. */
  lastEnded: number | null;
  /** A queue's name, once its line has read it. */
  nameOf: (url: string) => string | null;
};

/** The sentence at the top: what this browser's pool is doing, in a few words. */
export function summary(pool: PoolHostStatus, tally: Tally): string {
  const work = pool.work;
  if (!work) {
    // another tab runs the pool and has not been heard from yet (it is asked
    // at once, and a tab of an older build may never say)
    if (pool.state === 'waiting') return 'This browser runs its tasks in another tab.';
    // a frame walled off from its page hears none of its tabs
    if (pool.state === 'out of sight') return 'This view can’t see what this browser is running.';
    return pool.state === 'unavailable' || pool.outdated
      ? 'This browser can’t run tasks just now.'
      : 'This browser isn’t running tasks just now.';
  }
  const running = work.runs.length;
  if (running > 0) {
    const tasks = `${running} task${running === 1 ? '' : 's'}`;
    const queues = [...new Set(work.runs.map((run) => run.queue))];
    const name = queues.length === 1 ? tally.nameOf(queues[0]) : null;
    return `Working on ${tasks} for ${name ? `“${name}”` : queues.length === 1 ? 'one queue' : `${queues.length} queues`}.`;
  }
  const these = tally.queues === 1 ? 'its queue' : `its ${tally.queues} queues`;
  if (tally.toDo > 0) {
    return `Idle here, with ${tally.toDo} task${tally.toDo === 1 ? '' : 's'} still to do in ${these}.`;
  }
  // (how many ended is not said: a pool keeps only its last few)
  return tally.lastEnded !== null
    ? `Idle now. The last task here ended ${ago(tally.lastEnded)}.`
    : `Idle, with nothing to do in ${these}.`;
}

/** What a run is, to key its row: its id, or (from a tab with an older Tasks, which sends none) its task on its queue. */
function runKey(run: { run?: string; task: string; queue: string }): string {
  return run.run ?? `${run.queue} ${run.task}`;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((it, i) => it === b[i]);
}

/** What a task is called: the few words it was asked with, else the name of its code. */
export function taskName(task: Task | undefined): string {
  const title = typeof task?.title === 'string' ? task.title.trim() : '';
  if (title) return title;
  // (code written inline has no file to be named by)
  return task?.importUrl?.startsWith('data:') ? 'A task with inline code' : codeName(task?.importUrl ?? null);
}

const RunRow = (props: {
  repo: Repo;
  run: RunHere;
  now: number;
  /** Whether to say which queue it is for: not where every run is for one queue, which the lede names. */
  sayQueue: boolean;
  open: (url: AutomergeUrl) => void;
}) => {
  const [task] = useDocSignal<Task>(() => props.run.task, { repo: props.repo });
  const [queue] = useDocSignal<Queue>(() => props.run.queue, { repo: props.repo });
  const queueName = useQueueName(props.repo, queue);
  const progress = useRunProgress(props.repo, () => props.run.task, () => props.run.run);
  const said = () => progressWords(progress());
  return (
    <li>
      <button
        type="button"
        class="tq-overview-row"
        title={`Open the queue for ${queueName().title}`}
        onClick={() => props.open(props.run.queue)}
      >
        <span class="tq-overview-mark" data-mark="running" aria-hidden="true" />
        <span class="tq-overview-main">
          <span class="tq-overview-name">
            <span class="tq-overview-name-text">{taskName(task())}</span>
          </span>
          <Show when={[said(), props.sayQueue ? `for ${queueName().title}` : null].filter(Boolean).join(' · ')}>
            {(detail) => <span class="tq-overview-detail tq-overview-detail--one-line">{detail()}</span>}
          </Show>
          <ProgressBar fraction={progress().fraction} />
        </span>
        <span class="tq-overview-side">
          {props.run.since === undefined ? 'starting' : elapsed(props.now - props.run.since)}
        </span>
      </button>
    </li>
  );
};

/** How a finished run went, in a word or two, and what its mark is. */
export function howItWent(done: RunDone): { words: string; mark: 'ok' | 'failed' | 'stopped' } {
  switch (done.status) {
    case 'succeeded':
      return { words: done.since === undefined ? 'done' : `took ${duration(done.ended - done.since)}`, mark: 'ok' };
    case 'failed':
      return { words: 'failed', mark: 'failed' };
    case 'cancelled':
      return { words: 'stopped', mark: 'stopped' };
    case 'interrupted':
      return { words: 'interrupted: it will be run again', mark: 'stopped' };
    default:
      return { words: done.status, mark: 'stopped' };
  }
}

const DoneRow = (props: {
  repo: Repo;
  done: RunDone;
  now: number;
  open: (url: AutomergeUrl) => void;
}) => {
  const [task] = useDocSignal<Task>(() => props.done.task, { repo: props.repo });
  const [queue] = useDocSignal<Queue>(() => props.done.queue, { repo: props.repo });
  const queueName = useQueueName(props.repo, queue);
  const went = () => howItWent(props.done);
  return (
    <li>
      <button
        type="button"
        class="tq-overview-row"
        title={`Open the queue for ${queueName().title}`}
        onClick={() => props.open(props.done.queue)}
      >
        <span class="tq-overview-mark" data-mark={went().mark} aria-hidden="true" />
        <span class="tq-overview-main">
          <span class="tq-overview-name">
            <span class="tq-overview-name-text">{taskName(task())}</span>
          </span>
          <span class="tq-overview-detail tq-overview-detail--one-line">
            {went().words} · {queueName().title}
          </span>
        </span>
        <span class="tq-overview-side">{ago(props.now - props.done.ended)}</span>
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
  named: (title: string) => void;
}) => {
  const [queue] = useDocSignal<Queue>(() => props.url, { repo: props.repo });
  const name = useQueueName(props.repo, queue);
  createEffect(() => props.named(name().title));
  const [pools, setPools] = createSignal<Serving[]>([]);
  onCleanup(served(props.repo, props.url, setPools, { finishing: true }));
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
          : `${pool.name || 'a machine'}${contact && pool.contact === contact ? ' (yours)' : ''}${pool.running ? (pool.slots > 0 ? ` (${pool.running} running)` : ` (finishing ${pool.running}, taking no more)`) : ''}`,
      ),
  ];
  const mark = () => (props.runs > 0 ? 'running' : toDo() > 0 ? 'to-do' : null);
  // what it has to do; where that is nothing, whether it ever had anything
  // (a page may lend a queue that it has not yet asked anything of)
  // (nothing is said of what the queue lists until it has been read)
  const work = () =>
    !queue()
      ? props.runs > 0
        ? `${props.runs} running here`
        : null
      : props.runs > 0
        ? `${toDo()} to do, ${props.runs} of them running here`
        : toDo() > 0
          ? `${toDo()} to do`
          : last()
            ? 'nothing waiting'
            : 'nothing asked yet';
  return (
    <li>
      <button type="button" class="tq-overview-row" onClick={() => props.open(props.url)}>
        <span class="tq-overview-mark" data-mark={mark() ?? undefined} aria-hidden="true" />
        <span class="tq-overview-main">
          <span class="tq-overview-name">
            <span class="tq-overview-name-text">{name().title}</span>
            <Show when={props.why.own}>
              <span class="tq-tag">yours</span>
            </Show>
            <Show when={props.why.lent}>
              <span
                class="tq-tag"
                title="A page open in this browser lends it this browser's pool, for as long as the page stays open."
              >
                lent while open
              </span>
            </Show>
            <Show when={!props.why.served && !props.why.lent}>
              <span class="tq-tag">not served</span>
            </Show>
          </span>
          <span class="tq-overview-detail">
            {[
              ...(name().kind ? [name().kind] : []),
              ...(work() ? [work()] : []),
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
