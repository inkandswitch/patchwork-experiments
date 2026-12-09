import { createSignal, ErrorBoundary, For, onCleanup, Show } from 'solid-js';
import { render } from 'solid-js/web';
import './index.css';
import type { AutomergeUrl, DocHandle, Repo } from '@automerge/automerge-repo/slim';
import type { OpenDocumentEventDetail } from '@inkandswitch/patchwork-elements';
import type { Queue } from './datatype';
import { getAccountDocUrl, getTaskQueues } from './helpers';
import { ownQueue, ownQueueOf, storageUrlOf, type TasksStorage } from './task-client.js';
import { QUEUE_TOOL_ID } from './ids';
import { useDocSignal } from '@automerge/automerge-repo-solid-primitives';
import { waitingWork } from './task-rules.js';
import { watchPoolHost, NOT_STARTED, type PoolHostStatus } from './browser/pool-host';
import { poolWords } from './pool-words';

// The badge for each queue this person's browsers serve: a small square in the
// tray, as the frame's other tray items are, with how many tasks the queue
// lists and what this browser's pool is doing (read from this page's pool
// host, browser/pool-host.ts, which the badge watches and never starts: the
// frame's background component starts it). The square shows a count and a
// mark; its words are its tooltip and its accessible name. Mounted, it asks
// for the person's own queue (`ownQueue`), which makes it if there is none:
// nobody presses anything. Until the badge knows which queues are served it
// says it is finding them; it says it is making the person's queue only when
// their list of queues has been read and names none of their own. Where the
// page has nowhere to keep the queues, it says that. A person who left their
// own queue is offered to open it, where it can be joined again. It's offered
// two ways because frames differ in where they put such things. Threepane has
// a title bar it fills from a list on the account; the tiling frame has no
// title bar slots but shows every system-tray component there is.

/** The badge as a title bar tool: threepane, once it's on the account's list. */
export const TitlebarTool = (_handle: DocHandle<unknown>, element: HTMLElement) =>
  mountTaskStatus(element, (element as any).repo);

/** The badge as a system-tray component: any frame with a tray. */
export const TaskTray = (element: HTMLElement, repo?: Repo) =>
  mountTaskStatus(element, repo ?? (element as any).repo ?? (window as any).repo);

function mountTaskStatus(element: HTMLElement, hostRepo: Repo) {
  return render(() => {
    const [pool, setPool] = createSignal<PoolHostStatus>(NOT_STARTED);
    onCleanup(watchPoolHost(setPool));
    // A document not yet found is asked for again every 2 s, as it was before.
    return (
      <ErrorBoundary fallback={(_, reset) => (setTimeout(reset, 2000), null)}>
        <TaskStatus element={element} hostRepo={hostRepo} pool={pool()} />
      </ErrorBoundary>
    );
  }, element);
}

const TaskStatus = (props: { element: HTMLElement; hostRepo: Repo; pool: PoolHostStatus }) => {
  const [account] = useDocSignal<object>(getAccountDocUrl, { repo: props.hostRepo });
  const storageUrl = () => (storageUrlOf(account()) as AutomergeUrl | null) ?? undefined;
  const [storage] = useDocSignal<TasksStorage>(storageUrl, { repo: props.hostRepo });
  /** Whether what is served is known: the account has loaded, and the storage it names, if any. */
  const known = () => !!account() && (!storageUrl() || !!storage());
  const queueUrls = () => Object.keys(getTaskQueues(storage())) as AutomergeUrl[];
  const own = () => ownQueueOf(storage()) as AutomergeUrl | null;

  const [asking, setAsking] = createSignal(true);
  const [problem, setProblem] = createSignal<string | null>(null);
  ownQueue(props.hostRepo, props.element).then(
    () => setAsking(false),
    (error: Error) => {
      setAsking(false);
      setProblem(error.message);
    },
  );
  const open = (url: AutomergeUrl) =>
    props.element.dispatchEvent(createOpenEvent({ url, toolId: QUEUE_TOOL_ID }));

  /**
   * What the badge says while it has no queue to show and is still asking for
   * own: making it only when the list of queues has been read and names none.
   */
  const waitingWords = () =>
    known() && storage() && !own() ? 'Making your queue…' : 'Finding your task queues…';

  return (
    <div class="task-titlebar-list">
      <For
        each={queueUrls()}
        fallback={
          <Show when={asking() && !own()}>
            <TraySquare kind="waiting" words={waitingWords()} role="status" />
          </Show>
        }
      >
        {(taskQueueUrl) => (
          <QueueBadge
            element={props.element}
            hostRepo={props.hostRepo}
            taskQueueUrl={taskQueueUrl}
            pool={props.pool}
          />
        )}
      </For>
      <Show when={known() && own() && !queueUrls().includes(own()!)}>
        <TraySquare
          kind="offer"
          words="My queue: not served here. Open it to join it again."
          onClick={() => open(own()!)}
        />
      </Show>
      <Show when={problem()}>
        <TraySquare kind="problem" words={problem()!} role="alert" />
      </Show>
    </div>
  );
};

const QueueBadge = (props: {
  element: HTMLElement;
  hostRepo: Repo;
  taskQueueUrl: AutomergeUrl;
  pool: PoolHostStatus;
}) => {
  const [queue] = useDocSignal<Queue>(() => props.taskQueueUrl, { repo: props.hostRepo });
  return (
    <Show
      when={queue()}
      fallback={<TraySquare kind="waiting" words="Opening a task queue…" role="status" />}
    >
      {(doc) => {
        const name = () => doc().title ?? 'Tasks';
        // what the queue lists: tasks that have not ended
        const listed = () => waitingWork(doc()).length;
        const words = () => poolWords(props.pool);
        return (
          <TraySquare
            kind="queue"
            words={`${name()}: ${listed()} listed · ${words().short}`}
            title={`${name()}: ${listed()} listed. ${words().long}`}
            count={listed()}
            mark={markOf(props.pool)}
            poolState={props.pool.state}
            onClick={() =>
              props.element.dispatchEvent(
                createOpenEvent({ url: props.taskQueueUrl, toolId: QUEUE_TOOL_ID }),
              )
            }
          />
        );
      }}
    </Show>
  );
};

/**
 * The corner mark on a queue's square, for what wants noticing: this tab
 * running tasks, or a pool that cannot take them as things stand. Being
 * served by another tab, or by no tab here, is ordinary and gets none.
 */
function markOf(pool: PoolHostStatus): 'running' | 'attention' | null {
  if (pool.outdated || pool.state === 'unavailable') return 'attention';
  if ((pool.state === 'running' || pool.state === 'starting') && pool.busy > 0) return 'running';
  return null;
}

/**
 * One square in the tray: a line icon, and for a queue the number of tasks it
 * lists. `words` are its accessible name, read out in place of the icon;
 * `title` is its tooltip, `words` unless given.
 */
const TraySquare = (props: {
  kind: 'queue' | 'waiting' | 'offer' | 'problem';
  words: string;
  title?: string;
  count?: number;
  mark?: 'running' | 'attention' | null;
  poolState?: string;
  role?: 'status' | 'alert';
  onClick?: () => void;
}) => {
  const inner = (
    <>
      <TasksIcon />
      <Show when={props.count}>
        <span class="task-titlebar-count" aria-hidden="true">
          {props.count! > 99 ? '99+' : props.count}
        </span>
      </Show>
      <Show when={props.mark}>
        <span class="task-titlebar-mark" data-mark={props.mark} aria-hidden="true" />
      </Show>
      <span class="task-titlebar-words">{props.words}</span>
    </>
  );
  const title = () => props.title ?? props.words;
  return props.onClick ? (
    <button
      class={`task-titlebar task-titlebar--${props.kind}`}
      title={title()}
      type="button"
      data-pool-state={props.poolState}
      data-offer={props.kind === 'offer' ? 'open' : undefined}
      onClick={() => props.onClick!()}
    >
      {inner}
    </button>
  ) : (
    <span
      class={`task-titlebar task-titlebar--${props.kind}`}
      title={title()}
      role={props.role}
      aria-busy={props.kind === 'waiting' ? 'true' : undefined}
    >
      {inner}
    </span>
  );
};

/** A short list, ticked, ticked and to do: the tray's 14px line icon for tasks. */
const TasksIcon = () => (
  <svg
    class="task-titlebar-icon"
    viewBox="0 0 16 16"
    width="14"
    height="14"
    fill="none"
    stroke="currentColor"
    stroke-width="1.25"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M2 3.75l1.25 1.25 2.25-2.5" />
    <path d="M8 3.75h6" />
    <path d="M2 8l1.25 1.25 2.25-2.5" />
    <path d="M8 8h6" />
    <circle cx="3.75" cy="12.5" r="1.25" />
    <path d="M8 12.5h6" />
  </svg>
);

function createOpenEvent(detail: OpenDocumentEventDetail) {
  const openEvent = new CustomEvent('patchwork:open-document', {
    detail,
    bubbles: true,
    composed: true,
  });
  return openEvent;
}
