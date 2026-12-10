import { createSignal, ErrorBoundary, For, onCleanup, Show } from 'solid-js';
import { failedView } from './failed-view';
import { render } from 'solid-js/web';
import './index.css';
import type { AutomergeUrl, DocHandle, Repo } from '@automerge/automerge-repo/slim';
import type { Queue } from './datatype';
import { ownQueueOf, served, storageUrlOf, tasksStorage, type Serving, type TasksStorage } from './task-client.js';
import { waitingWork } from './task-rules.js';
import {
  getAccountDocUrl,
  isOnTaskQueue,
  joinTaskQueue,
  leaveTaskQueue,
} from './helpers';
import { makeDocSignal, RepoContext, useDocSignal, useRepo } from '@automerge/automerge-repo-solid-primitives';
import { JobsSection } from './jobs-view';
import { readBrowserPoolId } from './browser/pool-id';
import { NOT_STARTED, watchPoolHost, type PoolHostStatus } from './browser/pool-host';
import { poolWords } from './pool-words';
import { HostManners } from './availability-view';
import { useQueueName } from './doc-title';

// A queue, as a person sees it: what it lists, how each task stands, which
// pools are heard serving it (this browser's marked) and what each has, what
// this browser's pool is doing in this page and why, whether this person's
// browsers serve it, and whether it is their own queue (see `ownQueue` in
// task-client.js).
//
export const TaskQueueTool = (handle: DocHandle<Queue>, element: HTMLElement) => {
  const hostRepo: Repo = (element as any).repo;
  // (made once: what it said last is kept across its tries)
  const failed = failedView('this queue');
  return render(
    () => (
      <RepoContext.Provider value={hostRepo}>
        <ErrorBoundary fallback={failed}>
          <TaskQueueBrowser handle={handle} hostRepo={hostRepo} element={element} />
        </ErrorBoundary>
      </RepoContext.Provider>
    ),
    element,
  );
};

/**
 * Whether this person's browsers serve a queue, and how to change that.
 *
 * The list of queues is in the task system's tool storage on the account
 * (see helpers.ts), which is the site's, so it's read and written through the
 * site's Repo and not the tasks one. Only looking makes nothing; the first
 * change asks the frame for the storage document, from `element`, and a
 * frame that has none to give is said so to the person.
 */
function useMembership(queueUrl: AutomergeUrl, hostRepo: Repo, element: HTMLElement) {
  const [account] = useDocSignal<object>(getAccountDocUrl, { repo: hostRepo });
  const storageUrl = () => (storageUrlOf(account()) as AutomergeUrl | null) ?? undefined;
  const [storage] = useDocSignal<TasksStorage>(storageUrl, { repo: hostRepo });
  const [problem, setProblem] = createSignal<string | null>(null);
  // A change waits on the frame's provider when the account names no storage
  // yet (up to PROVIDER_WAIT_MS), so the control that asked for it says it is
  // working until it is made, and the others wait their turn.
  const [working, setWorking] = createSignal<Work | null>(null);
  const change = (work: Work, fn: (doc: TasksStorage) => void) => {
    if (working()) {
      return;
    }
    setProblem(null);
    setWorking(work);
    tasksStorage(hostRepo, element).then(
      (handle) => {
        // A change that throws is said like any other failure, and never
        // leaves the controls waiting on it.
        try {
          handle.change(fn);
        } catch (error) {
          setProblem((error as Error).message);
        } finally {
          setWorking(null);
        }
      },
      (error: Error) => {
        setWorking(null);
        setProblem(error.message);
      },
    );
  };
  return {
    /** False until the account, and the storage document it names if any, have loaded: before that there's nothing to say. */
    known: () => !!account() && (!storageUrl() || !!storage()),
    joined: () => isOnTaskQueue(storage(), queueUrl),
    /** Whether this is the person's own queue (see `ownQueue` in task-client.js). */
    own: () => ownQueueOf(storage()) === queueUrl,
    join: () => change('join', (doc) => joinTaskQueue(doc, queueUrl)),
    leave: () => change('leave', (doc) => leaveTaskQueue(doc, queueUrl)),
    /** Which change is being made, while one is. */
    working,
    /** Why the last change could not be made, for the person. */
    problem,
  };
}

/** The changes a person can make to whether this browser serves a queue. */
type Work = 'join' | 'leave';

const TaskQueueBrowser = (props: { handle: DocHandle<Queue>; hostRepo: Repo; element: HTMLElement }) => {
  const queue = makeDocSignal(props.handle) as () => Queue | undefined;
  // A queue not yet here (a frame can hand over a handle whose document is
  // still on its way) is said to be on its way, not shown as nothing.
  return (
    <Show when={queue()} fallback={<div class="tq tq-loading">Finding this queue…</div>}>
      <QueuePage handle={props.handle} hostRepo={props.hostRepo} element={props.element} queue={queue as () => Queue} />
    </Show>
  );
};

const QueuePage = (props: { handle: DocHandle<Queue>; hostRepo: Repo; element: HTMLElement; queue: () => Queue }) => {
  const repo = useRepo();
  const queue = props.queue;
  const name = useQueueName(repo, queue);
  const membership = useMembership(props.handle.url, props.hostRepo, props.element);
  const [pools, setPools] = createSignal<Serving[]>([]);
  // (with those that take no more but are finishing some of its tasks, to say who runs them)
  onCleanup(served(repo, props.handle.url, setPools, { finishing: true }));
  const taking = () => pools().filter((pool) => pool.slots > 0);
  // What this browser's pool is doing in this page, and its id: read again
  // as that changes, since the id is made when a pool first starts.
  const [here, setHere] = createSignal<PoolHostStatus>(NOT_STARTED);
  onCleanup(watchPoolHost(setHere));
  const mine = () => here().id ?? readBrowserPoolId();
  /** True while a page of this browser lends it this browser's pool, and the account doesn't list it. */
  const lent = () => !membership.joined() && (here().work?.serving.includes(props.handle.url) ?? false);
  const what = () => (name().kind ? `the ${name().kind!.toLowerCase()}` : 'the document');
  const openFor = () => {
    const url = name().for;
    if (url) props.element.dispatchEvent(openDocumentEvent(url));
  };

  return (
    <div class="tq">
      <div class="tq-page">
        <header class="tq-header">
          <h1 class="tq-title">
            {name().title}
            <Show when={membership.own()}>
              {' '}
              <span class="tq-tag tq-own">your queue</span>
            </Show>
          </h1>
          <div class="tq-stats">
            <Stat value={waitingWork(queue()).length} label="to do" />
            <Stat value={taking().length} label={taking().length === 1 ? 'pool' : 'pools'} />
          </div>
        </header>

        <Show when={name().for}>
          <p class="tq-choice-note tq-for">
            The work of {what()} “{name().title}”.{' '}
            <button class="tq-link" onClick={openFor}>
              Open it
            </button>
          </p>
        </Show>

        <Show when={membership.own()}>
          <p class="tq-choice-note tq-whose">
            {membership.joined()
              ? 'Your own queue, made for you: your browsers serve it.'
              : 'Your own queue, made for you.'}
          </p>
        </Show>

        <Show when={membership.problem()}>
          <p class="tq-error">{membership.problem()}</p>
        </Show>

        <Show when={membership.known()}>
          <Show
            when={membership.joined()}
            fallback={
              <Show
                when={lent()}
                fallback={
                  <div class="tq-callout">
                    <div class="tq-callout-text">
                      <strong>This browser doesn't serve this queue.</strong>
                      <span>Joining lends the queue this browser's pool.</span>
                    </div>
                    <button class="tq-button" disabled={!!membership.working()} onClick={membership.join}>
                      {membership.working() === 'join' ? 'Joining…' : 'Join queue'}
                    </button>
                  </div>
                }
              >
                <p class="tq-choice-note tq-lent">
                  {name().for
                    ? `This browser works on it while ${what()} is open in one of its tabs.`
                    : 'This browser works on it while the page that lent it this browser stays open.'}{' '}
                  <button class="tq-link" disabled={!!membership.working()} onClick={membership.join}>
                    {membership.working() === 'join' ? 'Joining…' : 'Keep serving it after that'}
                  </button>
                </p>
              </Show>
            }
          >
            <p class="tq-choice-note">
              <button class="tq-link" disabled={!!membership.working()} onClick={membership.leave}>
                {membership.working() === 'leave' ? 'Leaving…' : 'Leave this queue'}
              </button>
            </p>
          </Show>
        </Show>

        <JobsSection handle={props.handle} queue={queue()} pools={pools()} mine={mine()} />

        <section class="tq-section">
          <h2 class="tq-section-title">
            Serving it <span class="tq-count">{taking().length}</span>
          </h2>
          <Show when={taking().length === 0}>
            <p class="tq-empty">
              {pools().length === 0
                ? 'No pool is heard serving this queue: what is asked of it waits.'
                : 'No pool is taking new tasks from this queue just now: what is asked of it waits.'}
            </p>
          </Show>
          <Show when={pools().length > 0}>
            <ul class="tq-runs">
              <For each={pools()}>
                {(pool) => (
                  <li class="tq-run-line">
                    {pool.name || pool.pool.slice(0, 8)}
                    <Show when={pool.contact}>
                      {(contact) => (
                        <span class="tq-whose-pool">
                          <patchwork-view doc-url={contact()} tool-id="contact-inline" />
                        </span>
                      )}
                    </Show>
                    <Show when={pool.pool === mine()}>
                      <span class="tq-tag">this browser</span>
                    </Show>
                    <span class="tq-muted">
                      <Show when={pool.running}>{(n) => `running ${n()} of its tasks · `}</Show>
                      {pool.slots > 0
                        ? `${pool.busy} of ${pool.slots} slot${pool.slots === 1 ? '' : 's'} busy`
                        : 'taking no more just now'}
                    </span>
                    <Show when={labelsOf(pool).length > 0}>
                      <span class="tq-muted tq-has">has {labelsOf(pool).join(', ')}</span>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <p class="tq-choice-note tq-pool-here" data-pool-state={here().state}>
            {poolWords(here()).long}
          </p>
        </section>

        <HostManners />
      </div>
    </div>
  );
};

/** Asks the frame to open a document with whatever tool it opens it with. */
function openDocumentEvent(url: string) {
  return new CustomEvent('patchwork:open-document', { detail: { url }, bubbles: true, composed: true });
}

/** What a pool says it has, less its own `pool:<id>`: the list already names it. */
const labelsOf = (pool: Serving) => {
  const labels = pool.has.filter((label) => label !== `pool:${pool.pool}` && !label.startsWith('rules:'));
  // its memory as one label, the most it has, and not every size up to it
  const ram = Math.max(0, ...labels.filter((label) => label.startsWith('ram:')).map((label) => Number(label.slice(4)) || 0));
  return [...labels.filter((label) => !label.startsWith('ram:')), ...(ram > 0 ? [`ram:${ram}`] : [])];
};

const Stat = (props: { value: number; label: string }) => (
  <div class="tq-stat">
    <span class="tq-stat-value">{props.value.toLocaleString()}</span>
    <span class="tq-stat-label">{props.label}</span>
  </div>
);
