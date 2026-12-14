# Agent

An agentic harness that lives inside Patchwork. A session is a document, its
work runs as tasks on the person's own queue, and its tools read and write
automerge documents — including the documents that are Patchwork's own tools.

## Where it runs

One task is one burst of one session (`kernel/burst.js`): from "there is work"
until the session waits on a person, has nothing to do, is stopped, or has a
call only a page can run. Whoever writes work asks for it (`runners/ask.js`
askWork, through `runners/page.js` askFor) under the key `agent:<session>` on
their own queue, from any tab, and a pool takes it: that browser's pool, in
the run worker of whichever tab holds it, or another of the person's machines
serving the queue (a browser, or a Node host's thread). No burst runs in the
page that asks. `runners/session-task.js` is the task's entry.

- With no network it is the same: the queue and the session are written in
  this browser, its pool takes the task, and the burst runs up to its model
  request, which waits for the network (SESSION.md, `reconnecting`).
- The task client is the Tasks package's, asked of the plugin registry (the
  library `tasks`, `host/import.js`) each time it is needed, in a page
  and in a pool alike. Where the package is not installed in the browser, nothing is
  asked or followed and the line under the composer says the Tasks package is
  needed; once it arrives, the page carries on.
- Asking under a key whose task has not ended is asking once, so any number of
  views and writers may ask; a re-ask needs heads no ended task saw.
- An ask that fails (no account open, nowhere to keep the queues, the list of
  queues not on this device in time, a task that threw) is said under the
  composer, in words without urls, and asked again on the next change or when
  the network is back, within the same rule.
- The session holds no lease. A run writes only once the task system says it
  holds the task, only while its signal stands, never under a stop; it marks
  the session `burst: { run }` (SESSION.md, *The burst mark*).
- The tools a burst offers are its pool's registry's, as a page's are its
  own: a tool declared for a worker runs in the burst, whichever package
  provides it. A call that needs a page parks; a page that shows the session,
  or drives its plan, runs it and asks again (TOOLS.md, *Where a call runs*).
- Stop is a notice written into the session from any page or device, then the
  task stopped on the stopper's queue. A run hears the notice and stops.
- Closing a page does not stop a burst: the pool's run carries on, and another
  pool takes the task again if its own goes.

The model key, the search key and the fetch relay travel in the task's input,
readable by everyone who can read the person's queue (the person), and a burst
holds them only in its locals. They never enter the session.

## The contract

Six pages say what the code promises. Each describes the code as it is.

| | |
|---|---|
| [SESSION.md](SESSION.md) | the session document: its fields, turns and blocks, a call's life, status, stops, the burst mark, approval |
| [TOOLS.md](TOOLS.md) | a tool: what it declares, what it is handed, what it returns, and how a package contributes one |
| [WORKFLOW.md](WORKFLOW.md) | the plan document: steps, their states and transitions, what the orchestrator is told, the driver, money, research steps |
| [JOB.md](JOB.md) | the job: its sheet (a datatype's standing view, shown when it changes), delegation to fresh sessions, judging, a session as a source |
| [INTERFACES.md](INTERFACES.md) | a datatype's interface: its manual and methods, declared once, used as an agent's tools, an object in code and a panel for people |
| [HISTORY.md](HISTORY.md) | how it came to be this way. Append-only; nothing in it is a promise |

## Layers are directories

## Model providers

A session's `config.providerId` names who runs it. The header's provider menu
switches it in one step, and each provider's last model comes back with it
(`config.models`); the settings dialog (the header's model button) keeps each
provider's credential where it belongs, never in the session.

- **OpenRouter** (`providers/openrouter.js`): every lab's models for an API
  key, kept with the account's LLM settings. A reasoning model's
  `reasoning_details` (signed or encrypted thinking) are kept as the turn's
  `carry` and sent back with it to the same model while the turn still says
  what the reply said; a request the upstream refuses over them goes again
  without.
- **ChatGPT plan** (`providers/chatgpt.js`): OpenAI's Responses API, paid for
  by the person's ChatGPT plan through Sign in with ChatGPT
  (`providers/chatgpt-auth.js`). The sign-in's callback is a 127.0.0.1 address
  no page can serve, so the person pastes it back; the page exchanges the code
  itself. Tokens stay on the device (refresh tokens rotate, and two devices
  refreshing one would end it); the registration (client id, account) is kept
  with the account so other devices sign in to it. The page renews the hour-long
  token when it asks for a run; a run whose token runs out ends for a fresh
  one. Each reply's encrypted reasoning and message phases go back with it
  (the turn's `carry`), the system prompt goes first as a developer message, and a
  feature the plan route refuses is dropped and the request sent again. The
  plan route answers no page (a real reply carries no CORS headers, though its
  refusals do), so in a browser replies and the model list go through the
  fetch relay's lanes (`net/relay.js` `throughRelay`); with no relay set the
  run says so at once. Node reaches it directly.

A module imports from its own directory and the directories below it, and from
nowhere else. `boundary.test.js` holds the order and fails on anything that
breaks it, tests included: a test lives in the lowest layer that holds what it
imports, so `vitest run kernel/` needs the kernel and what is under it.

Lowest first:

| | |
|---|---|
| `host/` | Patchwork's modules and context, wherever this is running: a page, a run worker, Node; the task client, from the plugin registry |
| `net/` | where a request may go (`guard.js`), the fetch relay, and what an interruption is |
| `documents/` | what documents hold, read and written with no session in sight: URLs, values, edits, history, files, images, PDFs, citations |
| `session/` | the session document as plain data: its shape, blocks, calls, status, stops, debris, approval, the request sent to a model |
| `kernel/` | running a session: the store, the loop, a burst, tools as the loop sees them, which tools a session is offered, research confinement |
| `providers/` | model providers, which turn the kernel's request into theirs, and how this browser pays for them: keys, a ChatGPT sign-in |
| `tools/` | tool definitions |
| `knowledge/` | notes, usage guides and skills: tools, and what they add to the prompt |
| `workflow/` | plans, and the driver, in every page that has a plan open, that asks for their steps as sessions |
| `assembly/` | the agent put together: the built-in tools, plugin loading, the prompt's sections |
| `runners/` | the session's task entry, asking for its work, and what a page does for a session it shows or drives |
| `ui/` | views: the session, the workflow, the pop-over, the panel |

`index.js` at the root registers the plugins and is above them all.
`fixtures/` holds what tests share; `probes/` drives the real thing in a
browser or in node; `scripts/` vendors the two bundled engines.

## Running it

```sh
pnpm install
pnpm test                                    # every unit and mount test, no network
npx vitest run kernel/                       # one layer and what is under it
node probes/session-task-node.mjs            # bursts on Node hosts, with and without --modules, a stand-in model (needs TASKS_HOST)
node probes/session-task-browser.mjs         # bursts in a browser pool's run worker, a package's tools among them (needs TASKS_HOST, with probes)
node probes/session-task-second-tab.mjs      # askWork from a tab not holding the pool, no network (needs TASKS_HOST, with probes)
node probes/session-view.mjs                 # the session view in headless Chrome: clicks, typing, redraws
OPENROUTER_KEY_FILE=… node probes/patchwork-e2e.mjs    # the whole thing, in real Patchwork
```

Tests run on Node 24. The probes that open a browser use the Chrome installed
on the machine and take one at a time.

The Tasks package is patchwork-base's `tasks/`. `TASKS_HOST` names its built
Node host (`tasks/dist-node/host.mjs`, after `pnpm build && pnpm build:node`
there). The browser probes also serve that package's stand-in page, which
patchwork-base's copy does not carry: for them `TASKS_HOST` names a built
checkout of `tasks/` from patchwork-experiments' `aw-tasks` branch.

Without a browser open, a Node host serving the person's queue runs their
bursts (the tasks package's README):

```sh
node $TASKS_HOST --queue <own queue> --workers 4
```

It gives a burst `nodeFetch` (every name resolved and checked, redirects
followed by hand, the sync servers refused) and Brave search with the input's
key. Its plugin registry is what the burst offers beyond the built-in tools:
given `--modules <module settings>`, the agent tools of those packages, each
declared for a worker run there; with no module list, none (TOOLS.md, *A
package's tool*). Page tools' calls park until a page takes them.

## Installing

```sh
pushwork sync        # publishes the package; prints its automerge: URL
pushwork url
```

Add that URL to your account's module settings (the Packages tool, or
`pw-modules add "$MODULE_SETTINGS_DOC_URL" "$(pushwork url)"`).

A model key is kept in the account's settings (or the browser's storage) and
put in each task's input by the page that asks; it never enters a session.
Work is asked through the Tasks package, which must be installed too, of the
person's own queue, which it makes on first need, and runs in that browser's pool or on another of their machines
serving it. `web_search` needs a Brave Search
API key and, in a browser, the fetch relay (`fetch-relay/` beside this
package).
