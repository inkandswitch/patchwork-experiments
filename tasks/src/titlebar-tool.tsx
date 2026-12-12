import { createEffect, createSignal, ErrorBoundary, For, onCleanup, Show } from 'solid-js';
import { Portal, render } from 'solid-js/web';
import './index.css';
import type { AutomergeUrl, DocHandle, Repo } from '@automerge/automerge-repo/slim';
import type { OpenDocumentEventDetail } from '@inkandswitch/patchwork-elements';
import type { Queue } from './datatype';
import { getAccountDocUrl, getTaskQueues } from './helpers';
import { ownQueue, ownQueueOf, storageUrlOf, type TasksStorage } from './task-client.js';
import { QUEUE_TOOL_ID } from './ids';
import { Overview } from './overview';
import { useDocSignal } from '@automerge/automerge-repo-solid-primitives';
import { waitingWork } from './task-rules.js';
import { watchPoolHost, NOT_STARTED, type PoolHostStatus } from './browser/pool-host';
import { poolWords } from './pool-words';
import { RETRY_MS, sayingOnce } from './failed-view';

// The badge: one small square in the tray, as each of the frame's other tray
// tools has, for what this person's tasks have this computer doing. It reads
// this page's pool host (browser/pool-host.ts), which hears what the pool
// does from whichever tab of the browser runs it; it watches the host and
// never starts it (the frame's background component does). Its count is the
// tasks running here; its corner mark says they are, or that the pool cannot
// take any; its words are its tooltip and its accessible name. Pressed, it
// opens a popover of what this computer is doing (overview.tsx), whose lines
// open the queues' pages.
//
// Mounted, it asks for the person's own queue (`ownQueue`), which makes it if
// there is none: nobody presses anything. Until the badge knows which queues
// are served it says it is finding them; it says it is making the person's
// queue only when their list of queues has been read and names none of their
// own. Where the page has nowhere to keep the queues, it says that. It's
// offered two ways because frames differ in where they put such things:
// title bar slots, filled from a list on the account, or a system tray.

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
    const news = sayingOnce();
    return (
      <ErrorBoundary
        fallback={(error, reset) => {
          // Mostly a document not yet arrived, which a moment mends: said as
          // waiting, with what went wrong, and in the console (once, not at every try).
          const message = error instanceof Error ? error.message : String(error);
          if (news(message)) console.warn('tasks: showing the tray square failed; trying again', error);
          const timer = setTimeout(reset, RETRY_MS);
          onCleanup(() => clearTimeout(timer));
          return (
            <TraySquare
              kind="waiting"
              role="status"
              words={`Tasks is still reading what it needs (${message}). Trying again.`}
            />
          );
        }}
      >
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

  /**
   * What the badge says while it has nothing to open and is still asking for
   * own: making it only when the list of queues has been read and names none.
   */
  const waitingWords = () =>
    known() && storage() && !own() ? 'Making your queue…' : 'Finding your task queues…';

  // what each queue this browser serves lists and has not finished, added up
  // for the words: those the account lists, and those pages lend it to. Null
  // until every one of them has been read: the words then say nothing of it.
  const counted = () =>
    [...new Set([...queueUrls(), ...((props.pool.work?.serving ?? []) as AutomergeUrl[])])];
  const [listed, setListed] = createSignal<Record<string, number | null>>({});
  const toDo = (): number | null => {
    let sum = 0;
    for (const url of counted()) {
      const n = listed()[url];
      if (n === undefined || n === null) return null;
      sum += n;
    }
    return sum;
  };

  return (
    <div class="task-titlebar-list">
      <Show
        when={!problem()}
        fallback={<TraySquare kind="problem" words={problem()!} role="alert" />}
      >
        <Show
          when={storage() && (own() || queueUrls().length > 0) ? storageUrl() : undefined}
          fallback={
            <Show when={asking()}>
              <TraySquare kind="waiting" words={waitingWords()} role="status" />
            </Show>
          }
        >
          <TasksButton
            pool={props.pool}
            toDo={toDo()}
            repo={props.hostRepo}
            storage={storage()}
            open={(url) =>
              props.element.dispatchEvent(createOpenEvent({ url, toolId: QUEUE_TOOL_ID }))
            }
          />
        </Show>
      </Show>
      <For each={counted()}>
        {(url) => (
          <Listed
            url={url}
            hostRepo={props.hostRepo}
            count={(n) => setListed((all) => (all[url] === n ? all : { ...all, [url]: n }))}
          />
        )}
      </For>
    </div>
  );
};

/** Counts what a served queue lists, for the badge's words (null: not read yet); shows nothing. */
const Listed = (props: { url: AutomergeUrl; hostRepo: Repo; count: (n: number | null) => void }) => {
  const [queue] = useDocSignal<Queue>(() => props.url, { repo: props.hostRepo });
  createEffect(() => {
    const read = queue();
    props.count(read === undefined ? null : waitingWork(read).length);
  });
  return null;
};

/**
 * The square for the person's tasks (what runs here, what is to do, and the
 * pool's state) and the popover it opens. The popover grows out of the
 * square, above or below it, wherever there is more room, and takes the
 * focus, as it sits at the end of the page; Escape closes it and gives the
 * focus back, and a press anywhere else, or opening a queue from it, closes it.
 */
const TasksButton = (props: {
  pool: PoolHostStatus;
  /** What the queues served here list and have not finished (null: not all read yet). */
  toDo: number | null;
  repo: Repo;
  storage: TasksStorage | undefined;
  open: (queueUrl: AutomergeUrl) => void;
}) => {
  const running = () => props.pool.work?.runs.length ?? 0;
  const toDo = () =>
    props.toDo === null ? '' : ` · ${props.toDo > 0 ? `${props.toDo} to do` : 'nothing waiting'}`;
  const words = () =>
    `Tasks: ${
      running() > 0
        ? `${running()} running here`
        : props.pool.state === 'out of sight'
          ? "can't see what runs here"
          : 'nothing running here'
    }${toDo()}`;
  const [at, setAt] = createSignal<Place | null>(null);
  let button!: HTMLButtonElement;
  let popover: HTMLDivElement | undefined;

  const close = (refocus = false) => {
    setAt(null);
    if (refocus) button.focus();
  };
  const onPress = (event: Event) => {
    const path = event.composedPath();
    if (at() && !path.includes(button) && !(popover && path.includes(popover))) close();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && at()) close(true);
  };
  document.addEventListener('pointerdown', onPress, true);
  document.addEventListener('keydown', onKey);
  onCleanup(() => {
    document.removeEventListener('pointerdown', onPress, true);
    document.removeEventListener('keydown', onKey);
  });

  return (
    <>
      <TraySquare
        ref={(el) => (button = el as HTMLButtonElement)}
        kind="tasks"
        words={words()}
        title={`${words()}. ${poolWords(props.pool).long}`}
        count={running()}
        mark={markOf(props.pool)}
        poolState={props.pool.state}
        expanded={!!at()}
        onClick={() => (at() ? close() : setAt(placeFor(button)))}
      />
      <Show when={at()}>
        {(place) => (
          <Portal mount={document.body}>
            <div
              ref={(el) => {
                popover = el;
                queueMicrotask(() => el.focus({ preventScroll: true }));
              }}
              tabIndex={-1}
              class="tq tq-popover"
              role="dialog"
              aria-label="What this computer is doing"
              data-side={place().above ? 'above' : 'below'}
              style={{
                left: `${place().left}px`,
                top: `${place().top}px`,
                'max-height': `${place().maxHeight}px`,
                transform: place().above ? 'translateY(-100%)' : undefined,
              }}
            >
              <Overview
                repo={props.repo}
                storage={props.storage}
                pool={props.pool}
                open={(url) => {
                  close();
                  props.open(url);
                }}
              />
            </div>
          </Portal>
        )}
      </Show>
    </>
  );
};

/** Where the popover goes: its left edge, its top (its bottom, above the square), how tall it may be, and which side. */
type Place = { left: number; top: number; maxHeight: number; above: boolean };

/** The popover's width, as index.css gives it, in px: for keeping it in the window. */
const POPOVER_WIDTH = 352;

function placeFor(button: HTMLElement): Place {
  const r = button.getBoundingClientRect();
  const room = { above: r.top - 12, below: window.innerHeight - r.bottom - 12 };
  const above = room.above > room.below;
  return {
    left: Math.max(8, Math.min(r.left, window.innerWidth - POPOVER_WIDTH - 8)),
    top: above ? r.top - 6 : r.bottom + 6,
    maxHeight: Math.min(window.innerHeight * 0.8, Math.max(160, above ? room.above : room.below)),
    above,
  };
}

/**
 * The square's corner mark, for what wants noticing: this browser running
 * tasks (in this tab or another), or a pool that cannot take them as things
 * stand. Being served by another tab, or by none, is ordinary and gets none.
 */
function markOf(pool: PoolHostStatus): 'running' | 'attention' | null {
  if (pool.outdated || pool.state === 'unavailable') return 'attention';
  if ((pool.work?.runs.length ?? 0) > 0) return 'running';
  return null;
}

/**
 * One square in the tray: a line icon, and for a queue the number of tasks it
 * lists. `words` are its accessible name, read out in place of the icon;
 * `title` is its tooltip, `words` unless given.
 */
const TraySquare = (props: {
  ref?: (el: HTMLElement) => void;
  expanded?: boolean;
  kind: 'tasks' | 'waiting' | 'problem';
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
      ref={props.ref}
      class={`task-titlebar task-titlebar--${props.kind}`}
      // no tooltip over the popover it opened
      title={props.expanded ? undefined : title()}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={props.expanded ? 'true' : 'false'}
      data-pool-state={props.poolState}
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
