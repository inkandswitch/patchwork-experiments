import { createSignal, ErrorBoundary, For, Show } from 'solid-js';
import { failedView } from './failed-view';
import { render } from 'solid-js/web';
import './index.css';
import type { AutomergeUrl, DocHandle, Repo } from '@automerge/automerge-repo/slim';
import { RepoContext, useDocSignal } from '@automerge/automerge-repo-solid-primitives';
import { getAccountDocUrl } from './helpers';
import { ownQueueOf, storageUrlOf, type TasksStorage } from './task-client.js';
import type { Queue } from './datatype';
import { isQueueUrl, queuesOf, setServing, type PoolSettings } from './pool-settings';

// A pool's settings, as a person sees them (pool-settings.ts): what the pool
// is, the queues it serves, a way to stop serving each, and ways to add one,
// by pasting its url or, in one press, this person's own queue. Every change
// is to the document; the pool follows it wherever it runs.

export const PoolSettingsTool = (handle: DocHandle<PoolSettings>, element: HTMLElement) => {
  const repo: Repo = (element as any).repo;
  // (made once: what it said last is kept across its tries)
  const failed = failedView("this pool's settings");
  return render(
    () => (
      <RepoContext.Provider value={repo}>
        <ErrorBoundary fallback={failed}>
          <PoolSettingsView handle={handle} repo={repo} />
        </ErrorBoundary>
      </RepoContext.Provider>
    ),
    element,
  );
};

function PoolSettingsView(props: { handle: DocHandle<PoolSettings>; repo: Repo }) {
  const [settings] = useDocSignal<PoolSettings>(() => props.handle.url, { repo: props.repo });
  const [account] = useDocSignal<object>(getAccountDocUrl, { repo: props.repo });
  const storageUrl = () => (storageUrlOf(account()) as AutomergeUrl | null) ?? undefined;
  const [storage] = useDocSignal<TasksStorage>(storageUrl, { repo: props.repo });
  const own = () => ownQueueOf(storage()) as AutomergeUrl | null;
  const queues = () => queuesOf(settings());
  const self = () => settings()?.pool;
  const [pasted, setPasted] = createSignal('');
  const [problem, setProblem] = createSignal<string | null>(null);

  const serve = (queue: AutomergeUrl, serving: boolean) =>
    props.handle.change((doc) => setServing(doc, queue, serving));
  const add = (event: Event) => {
    event.preventDefault();
    const text = pasted().trim();
    if (!isQueueUrl(text)) {
      setProblem(`That isn't a queue's url: it starts automerge: and has nothing after the name.`);
      return;
    }
    setProblem(null);
    serve(text, true);
    setPasted('');
  };

  return (
    <div class="tq">
      <div class="tq-page">
        <header class="tq-header">
          <h1 class="tq-title">
            {settings()?.title ?? 'Task pool'}
            <Show when={self()?.where}>
              <span class="tq-tag">{self()!.where}</span>
            </Show>
          </h1>
          <Show
            when={self()}
            fallback={<p class="tq-choice-note">The pool hasn't said anything here yet: it writes what it is as it starts.</p>}
          >
            <p class="tq-choice-note">
              Runs {self()!.slots} {self()!.slots === 1 ? 'task' : 'tasks'} at once. Has {self()!.has.join(', ')}.{' '}
              <span class="tq-muted">
                Pool {self()!.id.slice(0, 8)}
                {self()!.version ? `, build ${self()!.version!.slice(0, 8)}` : ''}
              </span>
            </p>
          </Show>
        </header>

        <section class="tq-section">
          <h2 class="tq-section-title">
            Serves <span class="tq-count">{queues().length}</span>
          </h2>
          <Show when={queues().length > 0} fallback={<p class="tq-empty">It serves no queue, so it runs nothing. Add one below.</p>}>
            <ul class="tq-runs">
              <For each={queues()}>
                {(queue) => <QueueLine queue={queue} repo={props.repo} own={queue === own()} stop={() => serve(queue, false)} />}
              </For>
            </ul>
          </Show>
        </section>

        <section class="tq-section">
          <h2 class="tq-section-title">Add a queue</h2>
          <Show when={own() && !queues().includes(own()!)}>
            <div class="tq-callout">
              <div class="tq-callout-text">
                Your own queue isn't served here. Anything asked of it that needs nothing in particular may then run in this pool.
              </div>
              <button class="tq-button" onClick={() => serve(own()!, true)}>
                Serve your queue
              </button>
            </div>
          </Show>
          <form class="tq-new-actions" onSubmit={add}>
            <input
              class="tq-textarea"
              placeholder="automerge:… (a queue's url)"
              value={pasted()}
              onInput={(event) => setPasted(event.currentTarget.value)}
            />
            <button class="tq-button" type="submit" disabled={!pasted().trim()}>
              Serve it
            </button>
          </form>
          <Show when={problem()}>
            <p class="tq-error">{problem()}</p>
          </Show>
        </section>
      </div>
    </div>
  );
}

function QueueLine(props: { queue: AutomergeUrl; repo: Repo; own: boolean; stop: () => void }) {
  const [queue] = useDocSignal<Queue>(() => props.queue, { repo: props.repo });
  return (
    <li class="tq-run-line">
      <span>{queue()?.title ?? 'A queue'}</span>
      <Show when={props.own}>
        <span class="tq-tag tq-own">your queue</span>
      </Show>
      <span class="tq-muted tq-code">{props.queue.slice(0, 22)}…</span>
      <button class="tq-link" onClick={props.stop}>
        Stop serving it
      </button>
    </li>
  );
}
