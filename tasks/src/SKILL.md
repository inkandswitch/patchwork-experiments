---
name: running-tasks
description: How to have work done as a task with the Tasks package (tasks-next) - sending one yourself with task_run, asking from a tool with doWork, and writing the task's code (a data: URL or a module in a package). Read before making anything that runs in the background, outlives its page, or needs another machine.
---

# Running work as a task

A **task** is work done in the background by the person's **pool**: a worker
of their browser, or a Node machine of theirs. It is asked for under a **key**,
runs even after the page that asked closes, can be watched and stopped from any
page, and its code is a module that any of their machines can import.

Use a task for work that is slow (seconds or more), heavy (a model, a solver),
should go on after its page closes, or must run on a particular kind of machine
(`node`, `ollama`). Quick work belongs in the page, with no task.

## Sending a task yourself: task_run

To run something as a task now, call **`task_run`**. That is the whole of it:
no queue to make, no document to write, no view to drive.

    task_run({
      code: "export default async (input, ctx) => ({ gpu: !!navigator.gpu, scope: self.constructor.name })",
      key: "webgpu-in-worker",
    })

- `code` is the module's source. It is sent as a `data:` URL, so there is no
  file to write. It can import bare names (see Imports below) but not relative
  files, since it has no base url.
- `input`, `key` and `needs` are as described below. Use `importUrl` in place of
  `code` for a module that lives in a package.
- The call waits up to `waitMs` (default 2 minutes) and returns the result, or
  the error, with the task's log. If the task is still going, it says so, and
  calling again with the same `key` waits for that same task.
- It runs in a page, so a session with no page open waits for one.
- Your own queue already exists. `task_run` finds it.

## Having a tool you write ask for work

A tool asks by calling the client. Its task's code (`importUrl`) is either:

- **a `data:` URL, for one-off code:**
  `"data:text/javascript," + encodeURIComponent(code)`. Use
  `encodeURIComponent`, not `btoa`, which breaks on non-ASCII text.
- **a file in the tool's package, for work it does again and again:**

      my-tool/
        tool.js     asks for the work: tasks.doWork(...)
        task.js     does the work: export default async (input, ctx) => result

  Use a file once the code is more than a few lines, imports neighbouring
  files, or is something you will want to read and fix later.

**Do not:**
- create a `task-queue-next` document, or write into a queue's or a task's
  document. Only the client writes them.
- import the Tasks package's files, or copy them into your package. The client
  comes from the plugin registry (below).
- use the older task system the site also ships (`@patchwork/tasks`,
  `@awarth/tasklib`, ids without `next`). Everything here is `tasks-next`.
- make up a queue url, or make a queue. The person already has their own queue,
  and `task_run` and `doWork` find it.
- type into the queue browser's "New task" form. That form is for people; use
  `task_run`.

## Getting the client

The client is the plugin-registry library `tasks-next`. Get it in `tool.js`,
inside the render function, never in `index.js` (the entry module may not import
anything by bare name):

    import { getRegistry } from "@inkandswitch/patchwork-plugins"

    const libraries = getRegistry("patchwork:library")
    if (!libraries.has("tasks-next")) element.textContent = "This needs the Tasks package, which is not installed here."
    libraries.loadWhenReady("tasks-next").then(({ module: tasks }) => { /* use tasks */ })

`loadWhenReady` resolves when the package arrives, so a tool opened before Tasks
was installed starts working once it is installed. Say plainly when it is missing.
Do not fail silently, and do not run the work in the page in its place unless the
tool already had an in-page path.

## Asking for work from a tool

Use three functions. Each takes the page's Repo, `window.repo`:

- `tasks.doWork(repo, { importUrl, input, key, needs, title }, { onProgress, signal })`
  asks the person's own queue and resolves to what the task returned. It
  rejects with what the task threw, or with "The task was cancelled".
  Give every task a `title`: a few words a person can read, saying what this
  task does, e.g. "Count block 3 of 10". The Tasks badge and queue browser show
  it; without one they can only show the code's file name.
- `tasks.watchWork(repo, key, onChange)` follows the work under a key, including
  work asked by another tab, another device, or before this page opened. It
  returns how to stop following. Its state is one of `missing`, `waiting`,
  `running`, `stalled`, `stopping`, `succeeded`, `failed`, `cancelled`.
- `tasks.stopWork(repo, key)` stops the work under a key.

`doWork` also takes `until`, an AbortSignal that stops the waiting and leaves
the task going (it rejects with "The task is no longer waited for; it goes
on"); `signal` stops the task itself.

`importUrl` says where the task's code is: a `data:` URL (above), or, for a
file in your own package, `tasks.inSamePackage(import.meta.url, "task.js")`. The
path is relative to the package root, not to the module calling it. It names the
file by the package's automerge url, so any of the person's machines can load
it. Never put a page's own `https://…` origin, a `blob:` url or a `localhost`
url in it: work asked with one runs only in this browser.

A complete tool, in plain JavaScript:

    import { getRegistry } from "@inkandswitch/patchwork-plugins"

    export default function Tool(handle, element) {
      const root = document.createElement("div")
      element.append(root)
      const repo = window.repo
      const key = `word-count:${handle.url}`   // one piece of work per document
      let tasks = null, view = { state: "missing" }, stopFollowing = () => {}, open = true

      function render() {
        root.replaceChildren()
        if (!tasks) { root.textContent = "This needs the Tasks package, which is not installed here."; return }
        const busy = ["waiting", "running", "stalled", "stopping"].includes(view.state)
        const button = document.createElement("button")
        button.textContent = busy ? "Stop" : "Count words"
        button.onclick = () => busy ? tasks.stopWork(repo, key) : start()
        const status = document.createElement("div")
        const { fraction, says } = tasks.progressParts(view.progress)
        status.textContent = view.state === "succeeded" ? `Words: ${view.result}`
          : view.state === "failed" ? `Failed: ${view.error}`
          : busy ? [view.state, says, fraction != null && `${Math.round(fraction * 100)}%`].filter(Boolean).join(" · ") : ""
        root.append(button, status)
      }

      function start() {
        tasks.doWork(repo, {
          importUrl: tasks.inSamePackage(import.meta.url, "task.js"),
          input: { docUrl: handle.url },   // urls and small values; never the document's contents
          key,
          title: "Count the words",
        }).catch(() => {})   // the outcome arrives through watchWork too
      }

      getRegistry("patchwork:library").loadWhenReady("tasks-next").then(({ module }) => {
        if (!open) return
        tasks = module
        stopFollowing = tasks.watchWork(repo, key, (v) => { view = v; render() })
      })
      render()
      return () => { open = false; stopFollowing(); root.remove() }
    }

Because the tool follows the key with `watchWork` and does not keep the promise,
reopening the page shows work already under way instead of offering it again.

## Choosing the key

The key decides what counts as the same piece of work. While the task under a key
has not ended, asking again under that key returns the same task: nothing new
runs, however many pages or tabs ask. Once that task has ended, asking again
under the key runs the work again.

- Put in the key everything that makes the result different: the document url,
  and a hash of its text or its heads if a changed document needs a new run.
  For example: `` `my-tool:${docUrl}:${hash}` ``.
- Start the key with your tool's id, so it cannot collide with another tool's.
- Leaving the key out gives each ask a fresh key. You then lose the dedupe and
  `watchWork`.

## Writing the task module

    // task.js: runs in a worker, never in the page
    export default async function (input, ctx) {
      const handle = await ctx.repo.find(input.docUrl)
      const text = String(handle.doc()?.content ?? "")
      ctx.log(`counting ${text.length} characters`)
      let words = 0
      const parts = text.split(/\s+/)
      for (let i = 0; i < parts.length; i++) {
        if (i % 10000 === 0) { ctx.signal.throwIfAborted(); ctx.progress({ step: i, of: parts.length }) }
        if (parts[i]) words++
      }
      return words
    }

- **Default export `async (input, ctx) => result`.** The result must be
  JSON-serializable and at most 1 MB. Anything larger goes in a document: create
  it with `await ctx.repo.create2(initialValue)` and return its url. Such a
  document is the asker's, not part of any document a person edits: put
  `'@patchwork': { draftContent: false }` in its initial value: it says the
  document is not draft content, so drafts leave it alone.
- **`ctx`** provides:
  - `repo`: the worker's own Repo. Its `find` waits up to about 30 s for a
    document made elsewhere a moment ago.
  - `log(...)`: lines watchers see. The last 200 are kept.
  - `progress(value)`: how far along it is. Not kept. Give a fraction from 0 to
    1 (`ctx.progress(0.3)`), a sentence (`ctx.progress("Sampling scenario 40")`),
    both (`{ fraction: 0.3, says: "Sampling scenario 40" }`), or steps
    (`{ step: 3, of: 10 }`, shown as "3 of 10" and a bar at 30%). Views show the
    sentence, and a bar for the fraction. A tool showing progress itself reads
    any of these with `tasks.progressParts(view.progress)`, which gives
    `{ fraction?, says? }`.
  - `signal`: aborted with `reason` `cancelled`, `yielded` or `stopping`. Check it
    in loops (`ctx.signal.throwIfAborted()`). Five seconds after an abort, the
    worker is ended.
  - `settled`: await it before anything that cannot be undone, such as sending a
    message or a payment.
  - `taskUrl`, `key`, `run`: the task's document url, its key, and this run's id.
- **There is no DOM.** No `document`, `window`, `HTMLElement` or `localStorage`.
  `fetch`, timers, `crypto`, WebAssembly and `import()` are available.
- **Imports.** Relative files of your package, full urls, and in a browser's pool
  every name in Patchwork's import map (`@automerge/automerge`,
  `@automerge/automerge-repo`, `@inkandswitch/patchwork-plugins`, ...). A Node
  machine allows fewer bare names (only Automerge's and the plugin registry), so
  keep `task.js` and what it imports free of other packages if it may run there.
  A Node machine handed code it cannot load for being what it is (a bare name it
  lacks, a url that is not a package file or a `data:` URL) declines the task,
  which then waits for another pool; say `needs: ["browser"]` and it is never
  tried there.
  Do not import your `tool.js` or anything that touches the DOM. Put shared logic
  in a third file that both import.
- **Pass urls, not contents.** Give the task document urls and small values,
  and let it read the documents through `ctx.repo`. Input travels inside the
  queue's document.
- **Assume it can run twice.** A run on a machine that goes silent is taken again
  elsewhere (at least once). Write results so that a second run is harmless:
  overwrite one value, keyed by `ctx.run`, rather than appending to a list. A
  throw is final: the task fails once and is not retried. Closing or reloading
  the tab that runs the pool stops its runs, and the next pool starts them again
  from the beginning: nothing is kept of a run that did not finish.
- **Secrets** (an API key) go in the input under `keys` (`input.keys.openai`).
  The queue browser hides them, but anyone who can read the queue can read them.

## Choosing where it runs

- Leave out `needs` and any of the person's machines serving their queue may run
  it. In practice that is usually the browser that asked.
- `needs: ["browser"]`: the task uses something only a browser has (WebGPU, the
  browser's wasm build of a model).
- `needs: ["node"]`, or a label a machine was started with (`["ollama"]`,
  `["unix"]`): a Node machine of theirs (`node dist-node/host.mjs --has …`).
  Until one is serving, the work waits on the queue, and the queue browser shows
  what it is waiting for. Tell the person so. Do not treat waiting as failure.
- `atOnce: 1`: code that loads something heavy (a model) that a machine should
  hold once. A machine then runs one of these at a time, in the worker that
  already has it loaded, and the rest wait or go to another machine. Do not
  queue asks yourself to get this: ask them all, each with `atOnce`.
- `needs: ["ram:16"]`: a machine with at least that much memory, in gigabytes.
  A pool has `ram:<n>` for every size up to its own; a browser says a rounded
  amount with a ceiling (16 in Chrome), so more than that means a Node machine.
- A label the person gave one of their machines, for what only they know about
  it (`["gpu"]`, `["near-the-database"]`): in the queue browser under "This
  browser has", or `--has` on a Node machine.
- To ask a queue other than the person's own, give all three its url as
  `queue`: `tasks.doWork(repo, request, { queue })`,
  `tasks.watchWork(repo, key, onChange, { queue })`,
  `tasks.stopWork(repo, key, { queue })`. Only do this when the person gave you
  that queue, or for work shared among the people who have one document open
  (below).

## Sharing work among the people who have a document open

Work that several people want done together (every scenario of a model, each
person's machine computing some) goes to a queue of its own, whose url the
shared document keeps. Make it with
`tasks.makeQueueFor(repo, handle.url)`: the queue names the document the work
is for and keeps no title of its own, so the Tasks views name it by that
document as it is titled now. (`tasks.makeQueue(repo, title, { for: handle.url })`
does the same but keeps `title` too, for a Tasks package from before `makeQueueFor`.)
For a queue made without `for`, `tasks.markQueueFor(repo, queueUrl, handle.url)`
writes it once (it keeps one already there). Each page showing the document
asks that queue, and lends its browser to it while it is open:

    const stopLending = tasks.lend(queueUrl)       // this browser serves the queue from now on
    tasks.doWork(repo, request, { queue: queueUrl })
    // when the tool closes:
    stopLending()

- Lending lasts until `stopLending()` is called or the page goes. Nothing is
  written to the person's account, and their other browsers are not involved.
- **Ask the person first.** A browser that serves a queue runs whatever code
  those who can write the queue put there. Lend only after they have said yes,
  in the tool's own words ("Lend this browser to this sheet's work?").
- Work is taken by whichever pool has a free slot, so a machine that finishes
  quickly takes more. Nothing has to be divided among people ahead of time.
- Give each piece of work a key that is the same for everyone
  (`` `my-tool:${docUrl}:scenario-${n}` ``): asked by five pages, it runs once.
- Keep what was computed in the shared document (the task writes it there
  through `ctx.repo`, or returns it and the tool writes it). The queue forgets
  a task once it has ended.

## Checking it

0. **The code alone, quickly**: `task_run` with the module as `code` and a
   sample `input`.
1. **The task alone**, with `package_test`. Import `task.js` and call it with a
   stub `ctx`:

       const ctx = { log() {}, progress() {}, signal: new AbortController().signal,
                     settled: Promise.resolve(), taskUrl: "t", key: "k", run: "r", repo }

   Run it with `in: "worker"` so that any DOM use fails as it would in a pool. A
   test that needs `repo` can use `new Repo()` from `@automerge/automerge-repo`
   with `in: "page"`.
2. **The tool**, with `tool_check`, then `view_mount` and `view_interact`: press
   the button and read the status as it moves from waiting to running to
   succeeded.
3. **The queue**: when the work sits in `waiting`, or fails with no clear
   reason, open the person's own queue in the Task Queue Browser, using the
   Tasks badge in the title bar. It shows every task with its state, log, input,
   error, what it waits for, and which pools serve the queue.

## When it goes wrong

| What you see | Why |
|---|---|
| `document is not defined` / `HTMLElement` in the task | `task.js` or something it imports touches the DOM. Move that code out of the task's import graph. |
| "Failed to resolve module specifier" when the package loads | A bare import in `index.js`. Get the client inside the tool's render function. |
| Stays `waiting` | No pool serving the queue has the `needs`; or Tasks is not installed in this browser (`tasks.poolHere()` is false); or this browser is set not to take tasks just now (the queue browser's "This browser takes tasks" says so, and why). |
| Only ever runs in this browser, or fails with "…only on this machine…" | `importUrl` is not a package url (an `http`, `blob` or `file` url can't reach the person's other machines). Use a `data:` URL or `tasks.inSamePackage(import.meta.url, "task.js")`. |
| `inSamePackage` returns null | The module was not loaded from a package. Check that the tool is installed from its folder document. |
| A second click does nothing | The first task under that key has not ended. That is the dedupe working. Stop it, or put what changed into the key. |
