# tasks

Work done for you by another machine, or by your own browser in the background, kept in
Automerge documents. There are three things:

- A **task** is a document: where its code is (`importUrl`, anything `import()` takes: a package
  file, a `data:` URL), its `input`, the `key` it was asked under, and `runs`, the list of what has
  happened to it.
- A **queue** is a document listing the tasks asked of it that have not ended, each under its key.
  Whoever can write a queue can ask it for work and stop that work; whoever serves it runs that
  work. Ask only queues whose servers you trust with the input.
- A **pool** is the one set of workers a machine has: the tab of a browser profile that holds a
  Web Lock, or a Node process. It serves the queues it is told to, and has labels saying what
  kind of machine it is (`browser`, `node`, what a Node host was told it has, and `pool:<its
  id>`); it takes only a task whose `needs` it has every one of.

Queues and tasks belong to a person, or to the app, never to the document they do work for. Each
says so in its `@patchwork`, with `draftContent: false` beside its type (`task-queue-next` for a
queue, `task-next` for a task): the mark Patchwork's drafts read (once patchwork-base's
`drafts-app-global-docs` change is deployed) so as never to fork a document, since a queue or a
task copied into a draft is one no pool reads. A queue made before queues said so is marked the
next time it is asked for work, found as someone's own (`ownQueue`), or told which document it is
for (`markQueueFor`). So, for now, is a queue made from Patchwork's list of new documents: the
queue datatype's `init` writes the mark, but core's `createDocOfDatatype2` then replaces all of
`@patchwork`, so such a queue is unmarked until its first ask outside a draft (an ask in a draft
lands in the draft's copy of it, which no pool reads). A document task code makes to hand its asker
results says the same (`'@patchwork': { draftContent: false }`); pools and readers that know
nothing of the mark read every one of these documents as before.

Only records are written: an asker lists a task under a key, or appends a stop to its `runs`; a
pool takes a task by appending a run, and later completes that run with how it went. Everything
else (who holds a task, whether it has ended, how) is read from that list and from what is heard
on the task's channel, where a pool says every two seconds that each of its runs is going on.
The promise: **at least once** (a pool that falls silent for ten seconds has its task taken
again), **a throw is final** (the task fails, once, and is not run again for it), and **a stop is
hard** (five seconds after code is told to stop, its worker is ended whatever it is doing).
A run that ends because its pool did (the pool was stopped, its tab closed, reloaded or frozen)
is recorded `interrupted`: the task is taken again, from its beginning, and that counts against
nothing. A run a pool lost without meaning to (its worker died, the tab crashed) is `lost`, and
a task's third loss fails it, unless a later run already has the task. Code that the pool which
took a task cannot load at all (a kind of url that machine cannot import, a name only a browser's
import map has) is `declined` there and waits for a pool that can load it; say what a task needs
(`needs`) so that it is not tried there in the first place. Code that fails to load for any other
reason (a file that is not there, a syntax error) fails the task as a throw does.
One more about documents: **what a task is handed can be found** (its `ctx.repo.find` waits
for a document that has not arrived yet, for about half a minute, instead of rejecting at once).
What a task writes is in its worker's Repo before its run's ending is said, and reaches the
host's Repo over the pipe (see Offline and partition), normally within milliseconds, and others as
that Repo syncs it. That is not promised by the time the work resolves, so a reader waits for it
as for any document made elsewhere (`findWhenThere`, or a handle's changes). What a worker had not
yet sent over its pipe when its host went (a tab closed, a process stopped) is lost with it:
the worker keeps nothing (PLANS, "Left to the Repo").

**Mostly once**: asked of a queue that several of a person's devices serve, a task runs on one of
them, once, unless the device running it dies part way, or two devices cannot hear each other at
the moment it is listed, and then it runs again, as at least once promises. How pools keep from
taking the same task is advice, not a rule (`src/task-advice.js`). Each pool serving a queue says,
every two seconds and whenever it changes, how many slots it has and how many are busy. A pool
ranks the pools that are taking, once, when it first sees a task: those with a free slot first,
then the full ones, the one the task's asker is next to before the rest, then in the order a hash
of the task's url and each pool's id gives, so each task has an order of its own. The pools then
take turns at the task, a second and a half each, round and round: the pool whose turn it is takes
it if it has a free slot. The turn of a pool that has said it is full for a second and a half, or
that is no longer heard, passes to the next. So one pool at a time may take a given task, and in a
burst every pool is in turn for its share of them. A pool that has served a queue for less than
two and a half seconds says it has no slots there, ranks nothing and takes nothing, and one that
stops says the same as its last word; when the pools taking change, what is not yet taken is
ranked anew. A task can still be started twice where a word about slots, or a run just taken, is
on its way as another pool decides: the later of the two runs then gives way to the earlier, which
goes on. Measured by simulation with the real pool (`probes/burst-sim.ts`). A task never fails for
want of a device: one that needs what no pool serving its queue has waits, and the queue browser
says what it waits for.

## Asking for work

Everything an asker needs is in `src/task-client.js`, with the rules it applies in
`src/task-rules.js`; another package gets both from the plugin registry, as `tasks` below (see
Using it from another package). Each function takes a Repo that can reach the queue: in a page
the site's Repo, in Node one of your own.

- `run(repo, queueUrl, { importUrl, input, key, needs, near, atOnce, title })` asks and waits: it resolves to
  the result, and rejects with the error when the task fails or is cancelled. An optional fourth
  argument hears every change on the way.
- `ask(repo, queueUrl, ask)` lists a task and returns `{ key, taskUrl }` without waiting. Asking
  under a key whose task has not ended is asking once; a key whose task has ended is asked afresh.
  `needs` is a list of plain labels a pool must have every one of to take the task (`['unix']`,
  `['ollama']`, `['pool:<id>']` for one machine in particular, such as the one that ran an
  earlier task and holds what it left on its disk); until a pool that has them serves the queue,
  the task waits. `near` is the id of a pool the asker would rather it ran on (its own browser's,
  or the one that ran a predecessor): that pool takes it at once when it can, and the others hold
  back for it. Both are copied onto the queue's entry. `atOnce` is how many runs of this code one
  machine may have going on at once: 1 for code that loads something heavy, such as a model, so
  that a machine loads it once. The rest wait for one to end, or are taken by another machine, and
  a pool hands the next run of a code to the idle worker that last ran it, which still holds what
  it loaded. Left out, a machine runs as many as it has slots for. It is written on the task, not
  the entry. `title` is a few words a person can read, saying what this task does ("Count block 3
  of 10"): the queue browser and the badge show it in place of the code's name. It is written on
  the task (trimmed, at most 200 characters; a blank one is left out), and no rule reads it. Like
  needs and `atOnce`, a task keeps the title it was first asked with.
- `watch(repo, queueUrl, key, onChange)` follows the key and calls `onChange` with its state
  (`waiting`, `running`, `stalled`, `stopping`, `succeeded`, `failed`, `cancelled`), progress,
  log lines, result and error. It returns how to stop watching.
- `cancel(repo, queueUrl, key)` stops the task under the key.
- `served(repo, queueUrl, onChange)` hears which pools serve the queue now, with what each has
  (one that began serving it less than two and a half seconds ago is not taking yet, and not
  listed); an empty list, or none that has what a task needs, means that task waits. With
  `{ local: false }` it hears only what reaches `repo` itself: in a tab that does not hold its
  browser's pool, through the site's Repo, that is nothing, since the pool's messages reach
  another tab only on the task system's own BroadcastChannel. Asking does not depend on it.
- `ownQueue(repo, element)` gives a page the url of its person's own queue, served by their
  browsers, making it the first time anything asks, with nothing pressed and nothing
  waited for on the network (see Serving a queue).

```js
const sum = await tasks.run(repo, queueUrl, {
  importUrl: tasks.inSamePackage(import.meta.url, 'dist/sum-task.js'),
  input: { numbers: [1, 2, 3] },
  key: `sum:${docUrl}`,
});
```

```js
const stop = tasks.watch(repo, queueUrl, key, (view) => {
  show(view.state, view.progress, view.logs.at(-1)?.message);
});
```

A secret a task needs (an API key) goes in its input under `keys`, which the queue browser does
not show (it reads `keys: (hidden)`, at any depth of the input). Everyone who can read the queue
can still read it, for good, so ask such work only of queues whose audience may have it.

## Writing a task

A task's code is a module whose default export is `async (input, ctx) => result` (`ctx` is also
`this`). The result is anything JSON can carry, up to 1 MB; more belongs in a document whose url
the task returns. `ctx` holds:

- `log(...)`: a line for the run's log, heard at once by watchers; the last 200 are kept.
- `progress(value)`: how far along it is, heard by watchers, not kept. Views understand three
  shapes: a fraction done, from 0 to 1 (`ctx.progress(0.3)`); a sentence saying what it is doing
  (`ctx.progress('Sampling scenario 40')`); or both, `{ fraction, says }` (either may be left
  out), or as steps, `{ step: 3, of: 10 }`, which is the fraction 0.3 and the sentence "3 of 10"
  unless it says one. A view shows the sentence, and a bar for the fraction. `progressParts(value)`
  (`src/progress.js`, in the client) reads any reported value as `{ fraction?, says? }`, leaving
  out what it cannot read, so a view need not know the shapes.
- `progressReports`: `true`, from the Tasks whose views read `{ fraction, says }` and steps. An
  older Tasks has none, and shows anything but a number as text, so code that may still be run
  by one reports only the fraction (or only the sentence) where this is missing.
- `signal`: aborted when the run must stop, with `signal.reason` `'cancelled'` (someone stopped
  the task), `'yielded'` (another run has the task, or has ended it) or `'stopping'` (the
  machine's pool is shutting down, and the task will be taken again). Code holding something
  outside its worker (a child process, a file lock) lets go of it here.
- `settled`: a promise that resolves once the pool has held the run for a beat (two seconds from
  when its taking was saved) and nothing stops it. Code awaits it before doing what cannot be
  undone (a payment, a message sent to someone). An earlier run (one before it in `runs`) makes
  this run yield instead of settling when its record, or its pool's word that it goes on, reaches
  this pool within that beat: an earlier open run counts as heard from first sight, and a pool
  says each of its runs every beat. That is so for an earlier run taken before this one by a pool
  heard within a beat, and for one taken at about the same moment (before its pool had this run's
  record) by a pool whose round trip to this one is under a beat. It resolves at most once, and
  never once `signal` has aborted: then it rejects with "the run stopped before it settled
  (<reason>)". It is not exclusivity: an earlier run heard later than that (its pool cut off for
  longer than the beat, or taken a moment after this one by a pool whose round trip to this one
  is longer than the beat) makes this run yield only after it settled, with what it did already
  done. Code that never awaits it is not held up by it.
- `repo`: the worker's own Repo, which reaches documents through its host's, the task's among them. Its `find` waits for a
  document made elsewhere a moment ago (asking again for about half a minute, as `findWhenThere`
  in `task-client.js` does), so an input the asker has just made is found, not refused; a url it
  cannot read, or a `signal` passed to `find` aborting, ends the asking at once. The run's
  ending is said as soon as the code returns (or throws); what it wrote the Repo saves and sends
  in its own time.
- `taskUrl`, `key`, and `run`, this run's id.

What a task's code may import depends on where it runs:

- On a Node host: relative and absolute paths (its own neighbours), Node's built-in modules
  (`node:fs`, `fs`), and by bare name only `@automerge/automerge`, `@automerge/automerge/slim`,
  `@automerge/automerge-repo` and `@automerge/automerge-repo/slim`, which are the host's own
  copies, the same module instances as `ctx.repo`'s, and `@inkandswitch/patchwork-plugins`, the
  thread's own registry (see below). Any other bare name fails with an error naming what it may
  import. Code of a package given with `--local` also imports the other
  dependencies in its own `node_modules`.
- In a browser's pool: relative paths and URLs, and every name in the page's import map. On the
  site that includes `@automerge/automerge`, `@automerge/automerge-repo` and their `/slim` builds
  (all mapped to the slim builds, the same modules the run worker's Repo uses), and Patchwork's
  other externals.

So code that imports Automerge by bare name (to append to a text with `splice`, say) runs
unchanged on either; `probes/append-task.js` is such a task.

**A pool has the plugin registry.** A pool is a headless Patchwork: the same documents, the same
installed packages, the same plugin registry, and no DOM. So a task's code asks the registry as
page code does, and nothing is added to `ctx` for it:

```js
import { getRegistry } from '@inkandswitch/patchwork-plugins';

export default async (input, ctx) => {
  const { module } = await getRegistry('patchwork:library').loadWhenReady('some-library');
  return module.doSomething(input);
};
```

`loadWhenReady` waits until the plugin is registered: a Node host fills its registry a quarter of
a second to a second or so after it starts, and a package that arrives while a run waits is found
then. It waits for as long as the run does where the pool has no such package. `load` answers at
once, with `undefined` for a plugin the registry does not have, and also for a load that is under
way when its package moves to a new version (core's registry drops it); asked again, it gives the
new version. A module the code already has stays the version it was.

A pool's workers find out nothing themselves. In a browser, the tab that runs the pool sends its
pool's worker its own registry, which core filled, as the pool starts and whenever any registry
changes (registry types made later too); the pool's worker hands it to each run worker, in its
settings as it starts and again on each change. What crosses is a snapshot: each installed plugin’s description and
its package URL, an HTTP(S) URL or an Automerge URL pinned to heads (`src/registry-snapshot.ts`). A run worker's registry is made to agree with the
latest snapshot before any task's code is imported, and each plugin's `load()` imports its
package in that worker with the same loader the page uses. On a Node host,
`--modules automerge:…` names a module-settings document: the host runs core's ModuleWatcher on
it, imports each package from disk (its files written by the same materialise that fetches task
code), fills its own registry, and sends its threads the same snapshot with where each package is
on disk. A host without `--modules` has only what every pool registers itself: the task client, from its own build. A plugin whose code needs the DOM is
listed like any other, and fails only when something in a pool loads it; a lookup by id gives
whichever package registered that id, in the version the pool has installed. A pool is the tasks
package, so every run worker and run thread registers the task client (`tasks-next`, see Using it
from another package) in its own registry as it starts, from its own build, before any task's
code is imported; an installed one replaces it like any other registration, and where that one
goes, the pool's own comes back.

A Node host's registry has less than a page's. It finds a package's plugins by importing its
entry as carried code, so a package whose entry imports by bare name anything but the shared
names above is missing from it, and the host logs that it failed to import it. A package that
lists its plugins in its `package.json` (`patchwork.plugins`, core's manifest) is missing too, as
is any package the settings document names by an http url, which the host's watcher still tries
to fetch (`package.json` beside it), failing with no network.

What must not happen twice guards itself. A run's id is in the task's `runs` before its code is
called, after every earlier run, so code can look there (and write its run's id beside its
effects) to know whether it is the second to try. `earlier(task, runId)` in `task-runs.js` reads
this for a long run kept in a document of its own. `src/tasks/wait.ts` is a small task to copy.

A task that writes into a document over time first puts a value of its own there, naming its
run (`ctx.run`), in one assignment, and from then on writes only inside that value, checking in
each change that the value there still names its run. Two runs' values put in one place merge to
one of them, whole, the same everywhere, and the other's writes stay in the value that lost; so a
run taken over while cut off from the sync server, which goes on writing, cannot mix its writes
with those of the run that replaced it. No tool in this tree does this yet;
`probes/append-task.js` shows the appends alone.

## Having work done from a page

A tool in a page needs three functions of the client (`tasks`, from the registry), each handed the
site's Repo. They ask the person's own queue; given `{ queue }` as an option, each asks that queue
in its place (see Sharing work, below):

- `doWork(repo, { importUrl, input, key, needs, title }, { onProgress, signal })` has the work done by
  asking the person's own queue: `ownQueue` gives it, making it if they have none, and the page
  is put in its browser's pool if nothing has put it there (`joinPool`: it appends the package's
  background component, `task-pool-next`, inside the frame's tool-storage provider). The task is
  asked as `run` asks it, near this browser's pool, at once: nothing listens for pools first, and
  work that no pool serving the queue can take yet waits there. It resolves to what the code
  returned, rejects with what it threw, `onProgress` hears every change of the task, and aborting
  `signal` stops it. It never imports the code itself. Code that can travel (a file in a package
  kept in automerge, or a `data:` URL) may run on any of the person's machines that serves the
  queue; any other url (a dev server's `http://localhost`, a `file:` url) is asked with the need
  `pool:<this browser's pool id>`, so that only this browser's pool takes it (where no pool has
  started here yet, the page makes the id under the key the pool's host keeps it under, once the
  queue is had, and the host keeps it). Where no queue can be had, it rejects, having asked and
  run nothing and kept no pool id, with one
  sentence saying why: no account open ("Task queues can only be kept from a Patchwork page with
  your account open."), nowhere to keep the list of queues ("This page has nowhere to keep your
  task queues, so nothing was changed."), or that list not on this device within about half a
  minute ("The list of your task queues could not be found, so nothing was changed."); and code
  that cannot travel is refused where this browser can keep no pool id. `poolHere()` says whether
  this page takes part in its browser's pool (the tasks package has put a pool host in it), so
  that a tool can say why work waits: where it is false, the tasks package is not installed in
  this browser, and the work waits for the person's other machines. `poolIdHere()` is this
  browser's pool id, for a view that marks this browser's pool among those serving a queue: null
  before any pool has started here, and wherever there is no browser to have one (Node, a
  worker). It only reads, and never throws.
- `watchWork(repo, key, onChange)` follows the work under the key on the person's queues (own),
  so that a page opened later, or another tab, shows work already
  going on instead of offering it again. It follows them as they change, makes nothing, and
  always says something within ten seconds: `missing` means no work under this key is known on a
  queue of theirs (no queue, nothing under the key, or own's document not had yet, which it goes
  on looking for). It returns how to stop following.
- `stopWork(repo, key)` stops the work under the key on own, if this page's Repo holds its
  document; false when there is none.

```js
const key = `fetch:${docUrl}`;
const unfollow = tasks.watchWork(repo, key, (view) => show(view.state, view.progress));

const stop = new AbortController();
const tiles = await tasks.doWork(
  repo,
  { importUrl: tasks.inSamePackage(import.meta.url, 'dist/fetch-task.js'), input: { area }, key },
  { onProgress: (view) => show(view.state, view.progress), signal: stop.signal },
);

// Cancel: this page's own work by its signal, work seen on the queue by its key
stop.abort();
await tasks.stopWork(repo, key);
```

So the work goes on when the asking page closes, as long as another tab of this browser, or
another machine serving the queue, is there to do it (closing the tab that runs the pool
interrupts its runs, and whichever pool comes next starts them again), is done once however many
pages ask under one key, a stop ends it for good, and every page of theirs, in any tab or on any machine, sees it
(`watchWork`) and can stop it (`stopWork`). A tab that does not hold its browser's pool asks
through its own site Repo all the same: what it writes reaches the tab that holds the pool
through the database and heads channel the site's Repos share, and the pool's writes come back
the same way (browser-run checks 41 and 42).

## Serving a queue

**In a browser.** Install the package through module settings (`pnpm build`, then `pnpm push` and
`pnpm register`). A page takes part in its browser's pool through the package's component
`task-pool-next` (`src/pool-starter.ts`), which draws nothing and is tagged `background`. A frame
mounts every `patchwork:component` tagged `background` once, inside its providers (so such a
component can ask for tool storage), with no chrome, for as long as the frame lives, and shows
every `system-tray` component in its tray, naming no package for either. The tiling frame does
both. Threepane does once patchwork-base's branch `threepane-background-and-tray` is deployed;
until then, in a threepane page, Tasks fits itself in (`src/threepane-fit.ts`): it starts the
pool as the component would, and adds its square to the end of the person's threepane tray (the
`tray` of their threepane config) once per browser. It never adds it where the config's
`trayRemoved` names it, and on that branch `trayRemoved` wins over `tray`, so a person who takes
it out keeps it out. Mounted, the
component starts the page's pool host (one per page, however many mount it); let go, the last
one lets the pool go (it takes nothing new, its runs end, and the lock passes on). Of the tabs taking part, the one
that holds the Web Lock `patchwork-tasks-pool` runs the pool, in a worker that runs tasks in run
workers it can end, and the others wait to take over. That tab pipes the site's Repo to the
pool's worker and to each run worker (see Offline and partition). A browser's pool has `browser` and
`pool:<its id>`, so a task that needs anything else is left for a machine that has it. A frame
that mounts no background components takes part once a page in it asks for work: `doWork`
mounts the component itself (`joinPool`), and where the tasks package is not installed that
mounts nothing, and the work waits on the queue for the person's other machines.
Which queues it serves is kept in the account's tool storage for this package
(`account.toolStorage['tasks-next']`, a document Patchwork's frame makes the first time it is
needed). Its root is the list: each served queue is a key of its own, the queue's url, holding
`true`; and `own` names one's own queue, which is served too. With nothing to make before writing,
changes made at once on devices that have not synced all keep: two joins both stand. `servedOf`,
`ownQueueOf`, `setServed` and `ownQueue` in `src/task-client.js` are the only code that knows this.
To serve a queue, open it in the Task Queue Browser and press Join queue; there you can also Leave.
A tool does the same with `joinQueue(repo, queueUrl)` and `leaveQueue(repo, queueUrl)`.

**Sharing work.** Whoever serves a queue runs the code its tasks name, so serving someone else's
queue is a person's choice, and there are two ways to make it. To join it is to serve it from
every browser of theirs, from then on: it is written in their account. To lend to it is to serve
it from this browser for as long as a page there says so: `lend(queueUrl)` returns how to stop,
and stops by itself when its page goes. The page holds a shared Web Lock named for the queue,
which the tab that runs the pool reads (and looks for again every lapse, since a closed tab says
nothing), so it works from any tab, writes nothing to any document, and leaves the person's
other browsers alone. This is for work that the people who have one document open want done
together: the document keeps a queue's url (`makeQueue(repo, title, { for: docUrl })` makes one,
which nothing serves or names until someone does), each page asks that queue
(`doWork(repo, request, { queue })`, with `watchWork` and `stopWork` given the same option) and
lends while it is shown, once its person has said yes. Whichever pool has a free slot takes the
next piece, so nothing is divided among people ahead of time, and a key that is the same for
everyone makes a piece asked by five pages run once.

A queue made for a document says so: `for` is that document's automerge url, written by
`makeQueue` when it is given one (and left out when it is not a document's url). It is advice for
people, which no rule reads: the queue browser and the badge name such a queue by its document
as it is titled now, and not by the title it was made with, which goes stale when the document is
renamed. `queueFor(queueDoc)` reads it (null where a queue names none). A queue made before
queues could say it is told with `markQueueFor(repo, queueUrl, docUrl)`, which finds the queue
and writes `for` only if it names no document yet; it rejects, writing nothing, for a `docUrl`
that is not a document's url. A tool that keeps a queue's url in its document calls it once it
has the queue, and harms nothing by calling it again.

`doWork` and `run` also take `until`, a signal that stops the waiting and nothing else: the task
goes on, and can be followed again under its key.

**Being a good guest.** A browser that serves a queue is lending someone's computer, and whoever
is sitting at it comes first. Each browser has a mode, chosen in the queue browser and kept in
that browser alone (localStorage; a computer's manners are its own, not the account's): *never*
takes none, for a machine that should sit out; *always* takes tasks whenever there are any, and
is what a browser does until told otherwise; *when I'm not
busy* pauses for 30 seconds after any typing, clicking or scrolling in a Patchwork tab and, in
Chrome and Edge, while the CPU is under serious load (read only while a Patchwork tab has focus);
*only when I'm away* waits until the browser says the person has left the computer alone for a
minute or locked the screen (Idle Detection: Chrome and Edge, with the person's permission). Every
tab that takes part in the pool says what it sees (`src/browser/host-activity.ts`), and the
pool's worker decides once a second (`src/browser/availability-watch.ts`, by
`src/availability.ts`). A pool that is paused says it has no slots, as one still listening does,
so no other pool holds back for it and work goes to machines that are taking; the runs it has go
on to their end. It cannot tell that its person is busy in another app: only the last mode covers
that. A Node host has no modes.

**What a machine has.** A task's `needs` are labels, and a pool takes it only if it has every
one. Each of a person's machines is a pool of its own, so this is also how work is kept to the
right one of their own machines. A pool has, by itself: `browser` or `node`; `pool:<its id>`, for
work that must run on that machine in particular; its memory, as `ram:<gigabytes>` for every size
up to its own (so `needs: ['ram:16']` runs on a machine with 32; a browser says a rounded amount
with a ceiling, 16 in Chrome, and nothing in Safari or Firefox; a Node host says what the system
has); and, above the first, the number of its rules (below). The rest its person gives it, for
what only they know (that it is near a database, has a GPU, has a program installed): a Node
host with `--has`, a browser in the queue browser under "This browser has", kept in that browser
alone. The labels a pool gives itself cannot be given by hand, so no machine claims to be
another. Labels are what a machine says of itself: they send work to the right place, and they
protect nothing. Data a machine must not see has to be kept from it by what gives out documents.
A browser that should take no tasks at all, whatever the account's other browsers serve, is set
to *never* (see Being a good guest).

**Whose machine.** A pool says whose it is with everything else it says of itself: the url of
that person's contact document, which a browser's pool reads from the account open in the page
and a Node host is told with `--contact`. The queue browser shows it beside each pool serving a
queue, and `served()` gives it as `contact`. It is for people; no rule reads it.

**Builds that differ.** People load new builds at different times, so tabs of one browser, and
machines serving one queue, run different builds as a matter of course. Most builds change nothing
another could misread, and work together with nothing said.

- *In one browser* the tab that holds the pool's lock runs the build it loaded. A tab that wants
  the pool says so with a shared Web Lock named for its build, and a tab stands aside while a tab
  of a newer build wants the pool: a pool it runs finishes its runs, takes nothing new and lets
  the lock go. When no newer tab wants the pool any more (it was closed, it serves nothing, its
  pool will not start) the older one takes the pool again. Nothing has to be reloaded for the
  browser to have a pool; a reloaded tab has the newer build.
- *Between machines* there is one number, `RULES` in `src/task-rules.js`, raised only by a build
  that changes what is written, or what a record means, in a way a build without the change would
  get wrong. A task asked under rules above the first needs a pool that has them, by `needs`
  (`rules:2`; a pool has every number up to its own), so a pool on older rules leaves it and it
  waits, and the queue browser says it was asked with a newer version than any pool serving has.
  And each pool says its number as it says it serves: a pool that hears one on newer rules
  serving a queue takes nothing from that queue while it does, says no slots there, and tells its
  person (the badge reads "needs a newer version"; a Node host logs it). The pool on the newer
  rules carries on. The number is 1 today.

What a task's own code needs of a machine (a version of a library, a program) is said the same
way, as a label the task needs and the machine was said to have.

**One's own queue.** A person always has one: whatever first needs it makes it (a page asking for
work, the background component as it mounts, the badge as it mounts), and nobody presses
anything. When the storage document names no `own`, `ownQueue` makes the queue and writes `own`
and the queue's url key (serving it) in one change; nothing rewrites `own` after. Making waits on
nothing: it writes in the page's Repo and is done, with no network too. Several things in one page
asking at once share one making, and a making's change reads `own` again before it writes. When
the storage document names an `own` whose document this Repo does not have yet (made on another
device, not yet arrived), `ownQueue` waits for the document, up to about half a minute, and makes
nothing. The tool storage comes from the frame's tool-storage provider
(`patchwork-tool-storage-provider`, which threepane and the tiling frame mount), asked from the
element that asks, or else from the first such provider in the page: where none answers within
five seconds, the badge says "This page has nowhere to keep your task queues, so nothing was
changed." and nothing is written.

One gap is accepted. Two first uses that have not met (two devices or tabs, offline from each
other) each make a storage document, or each make an own queue; one wins on every replica, and what
was written into the other is not seen. This is an open problem for the Automerge team (the
write-up "Concurrent First Creation"); nothing here repairs it.

What a person sees of it, each read from what is (this page's pool host, the storage document,
the queue's document, what is heard on the queue's channel), and never starting anything:

- **The badge** (a title bar tool, and the same as a `system-tray` component) shows, for each
  served queue, how many tasks it lists and what this browser's pool is doing: running here
  (with how many runs), served by another tab, finishing up (handing over to a newer build, or
  let go), or not running here, with why in its tooltip (nothing on the page has started it;
  this browser serves none of the person's queues; this browser cannot keep its tabs to one pool;
  the pool could not start, with what it said and when it tries again). It opens the queue
  browser. As it mounts it asks for own, saying "Making your queue…" until that is done (at once,
  unless the frame's provider has to make the storage); a person who left their own queue is
  offered it to open and join again.
- **The queue browser** (the Task Queue Browser tool) shows the pools heard serving the queue
  (name, slots, busy, what each has; this browser's marked), a line saying what this browser's
  pool is doing in this page and why, whether this person's browsers serve the queue, whether it
  is their own ("your queue": made for them, served by their browsers), and each
  listed task (and when this browser takes tasks, with what its pool has decided just now and
  why): its state (waiting, with what it needs when no pool heard has it; stalled, with
  since when this view has seen it so), its records (which pool took it, when, how it went; a
  stop as a stop), its log, its input (with `keys` hidden), and a Stop while it has not ended.
  Opened, a task also says where its code is (which file of which package, or that it is written
  into the task as a `data:` URL), links to the file when a browser can open it, and has Show
  code, which loads the source (a `data:` URL decoded where it stands, anything else with
  `fetch`, which the site's service worker answers for a package's files) and shows up to about
  200 KB of it. Nothing is loaded until a person asks, and once per opening. Under what is
  listed, **Recent** shows the last 20 tasks the queue stopped listing, latest first, each as
  it stands in its own document: how it ended, its result or what went wrong, its records and
  its log. A queue keeps no list of what has ended; these are read from the history of the
  queue's document (`src/queue-history.js`), which has every entry that was ever deleted or
  written over. Reading them costs about 10 ms on a history of 10,000 changes, so it is done at
  most twice a second while the queue changes.

**On a machine.** `pnpm build:node`, then `node dist-node/host.mjs` with:

- `--queue automerge:…` a queue to serve; repeat for more.
- `--new-queue "title"` make a queue, print its url, and serve it.
- `--local automerge:<package>=<dir>` run that package's code from this directory instead of
  fetching it from automerge, whichever version a task names. For a
  machine with the package checked out and installed beside the programs its code drives (a
  solver). This is task code only: on a host given `--modules`, the package's plugins come from
  the copy the host writes from automerge, not from this directory.
- `--workers 1` how many tasks run at once, each in a worker thread.
- `--max-heap-mb 4096` the most each thread's heap may grow to; a task that needs more loses its
  run, not the host.
- `--data-dir ~/.patchwork-tasks` where everything is kept: the documents (`pool/`),
  fetched code (`code/`), the pool's id (`pool-id`) and the pid
  (`host.pid`). The id is what lets a restarted host record the runs it lost; one host to a
  directory.
- `--code-dir <dir>` where fetched code goes, if not under the data directory.
- `--name <name>` what views call this pool (the machine's hostname).
- `--modules automerge:…` a module-settings document: the packages installed on this host, whose
  plugins its registry has (see Writing a task).
- `--contact automerge:…` whose machine this is: the url of their contact document, shown with
  the pool wherever pools are listed.
- `--has unix,ollama` what this machine has, as plain labels: a task that needs a label runs only
  on a pool that has it. Repeat it, or separate labels with commas. A host always has `node` and
  `pool:<its id>`, and prints what it has as it starts.
- `--sync wss://…` the sync server (`PATCHWORK_SYNC`, or Ink & Switch's).
- `--verbose` say more.

A host needs at least one `--queue` or `--new-queue`. SIGINT or SIGTERM stops it: its runs are
told `stopping`, their threads ended at most five seconds later, and each run recorded
`interrupted`, to be taken again. What a run that has ended wrote reaches the sync server as the host's Repo syncs it.

**On Cloudflare** (`src/cloudflare/`, a spike). `pnpm build:cloudflare`, then `wrangler dev` or
`wrangler deploy` in `cloudflare/` (Dynamic Workers need the Workers Paid plan; set `POOL_KEY`
with `wrangler secret put POOL_KEY`, or in `cloudflare/.dev.vars`). Each `/pools/<name>` is a
pool of its own: a Durable Object running the same `Pool` with a Repo of its own (memory only;
its id, settings url and last queues in the object's storage, an alarm every 30 s bringing it back after the
runtime lets it go). Each task's code runs in a Durable Object facet loaded from a Dynamic
Worker made of `run-worker.ts`, Automerge's and Subduction's wasm, and exactly the modules the
task's code imports, with no network at all: its Repo's pipe, bridged over RPC, is the only thing
it reaches. A Dynamic Worker can't load code once it runs, so the pool links the code first
(`src/cloudflare/link.ts`), as a bundler would: from the task's import URL it follows every import
written down (relative, another package's file by its service worker URL, `import()` of a literal),
reading each file through its Repo, and loads one Worker per set of files. Bare names resolve as on
a Node host (Automerge, its Repo, the plugin registry); code that imports anything else (a name only
a page's import map has, a URL on the web) is declined, so its task waits for a pool that can load
it. Its plugin registry lists nothing installed: code reaches another package by importing it. It has `cloudflare`, `isolate` and `pool:<its id>`, and four slots
(`SLOTS`). What it serves is a document, its settings (`src/pool-settings.ts`, opened in
Patchwork with the Task Pool Settings tool): it makes the document as it first starts and serves
whatever queues it lists, a key each, from then on; whoever has the document's url configures the
pool. It writes what it is (where, labels, slots, build) into the same document. `GET
/pools/<name>`, with `Authorization: Bearer <POOL_KEY>`, says where that document is, and `DELETE` forgets the pool (it stops, keeps nothing and wakes no more); there is no
other route. It keeps the queues the document last listed, so it serves them as it starts, before
or without reaching the sync server, and an alarm wakes it every 30 s so it is always there to hear
the document change. A stop aborts the facet (never from inside the facet's own call to
the pool, which crashes workerd), which ends code that is waiting on something but not a loop that
never yields. `probes/cloudflare-run.mjs`
checks it end to end.

## Offline and partition

A browser's pool and its run workers start with nothing fetched from the network. Their code, and
es-module-shims, through which they resolve a task's bare imports by the page's import map, are
files of this package (the shim is a dependency, built in beside the workers); the Repo's modules
and wasm they load are the ones the page's import map names and its origin serves, the same files
the page itself loads. A sync server that cannot be reached holds nothing up: the Repos go on
trying, and work from what this browser keeps.

**The pipe** (`src/pipe.ts`). Every worker, browser or Node, pool worker or run worker, reaches
documents only through a pipe to its host's Repo: its Repo has no storage and no socket, and the
pipe is its one network adapter. Only the host's Repo has storage and a network: in a browser the
site's Repo in the tab that runs the pool, in Node the host process's Repo with its directory and
its socket. The host joins its Repo to the pool's worker, and to each run worker, by a
MessageChannel each (a worker_threads one for each Node thread): its end is the MessageChannel
network adapter of the site's import map, added to the host's Repo as core adds its public reader,
and the other is the worker Repo's. A pool is started only from a site Repo, so a browser pool
always has its pipe. A job goes to its run worker with the task's document as the pool has it saved
(null where the pool cannot export it, and the worker then finds it through its pipe), and the worker
imports it before the code runs. A run worker's pipe is taken out when that run worker ends, and every pipe of
a pool when its worker ends. The host's Repo offers a worker's Repo none of its documents (its
share setting `announce` is false for a peer whose id starts with `task-worker-`; by default a new
peer is sent every document the Repo has open), and gives it what it asks for, as the Repo's own
access rule says. Code fetched from automerge reaches a Node thread the same way, from the host's
Repo, so a host with no network runs the code it has kept.

| On one device with no network | |
|---|---|
| Making your own queue; the pool starting | works: making writes in the page's Repo and waits on nothing, and the pool starts and serves it |
| A tool's work (`doWork`), run by this browser's pool, its progress and result | works: asked of the person's own queue through the site's Repo and run by this browser's pool, from the tab that runs the pool (by the pipe) and from any other tab of the browser (its site Repo shares a database and a heads channel with that tab's; the pool's messages reach it on the task system's own BroadcastChannel, not through its site Repo) |
| The queue browser and the badge | work: they read and write through the Repo the site hands the tool, the one the pool is piped to, so they show what the pool does and what runs wrote |
| What a pool-run task writes into a document the page has open | reaches the site's Repo in the tab that runs the pool over the pipe, within milliseconds of the run's ending (browser-run check 27); the site's other tabs have it as they have that tab's own changes (check 41). A page reloaded before its Repo saved it, or closed before its Repo sent it, is the Repo's to answer (PLANS, "Left to the Repo") |
| Work that needs a device this browser is not (`needs: ['node']`, another browser's `pool:` id) | waits in the queue until one of the person's machines that has it can be reached, and the queue browser says what it waits for; where this browser does not have the list of the person's queues (the account names a storage document that has not arrived), `doWork` looks for it as `findWhenThere` does, about half a minute, and then rejects with "The list of your task queues could not be found, so nothing was changed.", having asked nothing |
| Getting the task client | works: a lookup in the realm's own registry (a page's, a run worker's, a run thread's); a pool always has its own build's; a Node program that is not a pool imports `dist-node/task-client.mjs` from disk. Where the tasks package is not installed in this browser, a tool that asks finds none, says so in a sentence of its own, does nothing else, and carries on when the package arrives |
| Stopping work | works for work in this browser, from any of its tabs: `stopWork`, a tool's signal, or the queue browser's Stop writes a stop the pool reads |
| Task code asking the pool's plugin registry | works: the page's registry reaches the pool's workers by local messages only, and a plugin's package loads from what this browser keeps (browser-run checks 43 to 50 with `--no-network`); a Node host restarted with no network fills its registry from the settings document and packages kept in its data directory, and its threads load them from disk (node-run check 27). Waits: a package this device has never had is missing from the registry until it arrives, and a Node host whose settings document never arrived has an empty registry until it arrives (core's watcher does not look again for a settings document its first look failed to find, so then until the host is restarted with it within reach). Breaks: a plugin whose package imports another package's files that this device has never had fails to load, as it does on the page; a package a Node host's settings document names by an http url is fetched by the host's watcher, which fails and tries again (such a package is not in a pool's registry with the network either) |

| When a partition heals | |
|---|---|
| Two devices each made a queue | one becomes own everywhere (Automerge's winner among the pointer writes); both stay served, so what either lists runs |
| A task was listed on both for a while | one list of runs; a second run yields when it hears the first |
| A run finished while cut off | its record and what it wrote arrive; if another machine took the task meanwhile, its run, still going, gives way once it has the finished run's record, whichever of the two is first in the list, and what it wrote meanwhile is the task code's to guard (as before) |
| Two devices each had the storage document made | the account keeps one, and what the other lists is not seen (see One's own queue) |

A task's code imports by bare name with no network as it does online. `probes/browser-run.mjs
--no-network` shows this with every host name unresolvable: a fresh profile gets its own queue, a
pool and a finished task (check 18), tasks run, and its check 25 shows, from every request DevTools
sees each page and each worker make, that none leaves the machine but the Repos' sockets to the
sync server. Its checks 26 to 30 show the pipe with a site Repo that shares no storage with the
task system's: a tool's `doWork` through it is run by the pool, what the task writes reaches that
Repo, liveness and progress arrive, a run worker ended in the middle of writing leaves that Repo
working, and the pool handed over to another tab pipes that tab's Repo. Its checks 41 and 42 show
a second tab that does not hold the pool: its `doWork` through its own site Repo is run by the
first tab's pool, what the task wrote reaches its site Repo, and `watchWork` and `stopWork` work
from it. The unit tests show the rest: real Repos joined by the pipe, with nothing offered and
what is asked and written crossing (`pipe.test.ts`); two replicas that each made a queue
apart agree on own when they meet, and both queues stay served; a replica that sees a pointer
to a queue it does not have waits for it and makes none; a run that finished while its
pool was cut off arrives with what it wrote, and a run another pool took meanwhile gives way to
it. What none of them shows yet is said at the end of Tests and probes.

## Using it from another package

A package never imports this one and carries no copy of its files: it asks the plugin registry
for the library `tasks-next` (type `patchwork:library`; `TASKS_LIBRARY` in `src/ids.ts`). Its
module, `src/client.js`, is everything `src/task-client.js`, `src/task-rules.js`,
`src/task-advice.js`, `src/messages.js`, `src/task-runs.js` and `src/progress.js` export, and
`poolIdHere()`. The lookup is in the realm's own registry and crosses no network. It is not pinned: it
gives whichever package registered `tasks-next`, in the version installed where the code runs.

A tool in a page gets the module as it mounts and keeps it until it closes. Where the tasks
package is not installed in this browser, it says so in one sentence of its own and does nothing
else until `loadWhenReady` resolves, when the package arrives:

```js
const libraries = getRegistry('patchwork:library');
if (!libraries.has('tasks-next')) element.textContent = 'This needs the Tasks package, which is not installed here.';
let open = true;
libraries.loadWhenReady('tasks-next').then(({ module: tasks }) => open && showFetch(tasks)); // tasks.doWork(element.repo, …)
return () => (open = false);
```

Task code gets it when it runs. Every pool has it: the installed package's where the pool has one
(in a browser the page's, on a Node host one its `--modules` list names), otherwise the build of
the pool that runs the code. Nothing is added to `ctx`:

```js
export default async (input, ctx) => {
  const { module: tasks } = await getRegistry('patchwork:library').loadWhenReady('tasks-next');
  return fetchTiles((await tasks.findWhenThere(ctx.repo, input.area)).doc());
};
```

A Node program that is not a pool (a probe, a script) has no registry. It imports the Node build
of the same module, `dist-node/task-client.mjs` (`pnpm build:node`), beside the host a machine
runs (`TASKS_HOST`), or `../tasks/dist-node` in this tree:

```js
const tasks = await import(pathToFileURL(join(dirname(process.env.TASKS_HOST), 'task-client.mjs')).href);
```

## The rules, and what is not here

Read in this order. `src/task-rules.js` is what the system means: its header is the contract, and
its functions the only place the rules are written down. `src/task-advice.js` is how pools that
may take the same task try not to (ranking and turns): no rule, and nothing in a document reads
differently with or without it. `src/messages.js` is how machines hear of each other between
documents. Everything else applies these.

The header of `src/task-rules.js` is the contract: what is written, what is read, when a pool
takes, stops or gives way, and what ends a task. Its functions are the only place those rules are
written down. What is deliberately not here yet (confining code, a worker per run, queues one
only asks of) is in `PLANS.md`, each with what it waits on.

## Tests and probes

`pnpm test` runs the unit tests (rules, client, pool, workers, views), and `pnpm typecheck` checks
the types of everything in `src/`, the JavaScript files included (`tsc`, as `tsconfig.json`
says). The probes run real
processes and say what they saw, one line per check or measurement:

- `probes/node-run.mjs` (after `pnpm build:node`; `--only 1,16` runs only the checks named):
  Node hosts through the real sync server, 27 checks. 1, latency of ten do-nothing tasks on a
  host alone that has served the queue for two and a half seconds, none taken as late as the
  hold (and how long the first task, asked as the host started, waited); 2,
  logs and progress heard while running and kept; 3, a throw fails once; 4, a spin cancelled,
  its thread ended within the grace; 5, a child process gone on cancel; 6, SIGTERM records the
  run interrupted and exits in time, a restart runs it again, and a guarded task fails rather than run
  twice; 7, kill -9 and a restart take it again; 8, two hosts fail over; 9, two hosts share four
  tasks listed at once, one run each and none yielded; 10, `served()` lists a host, and drops it
  within a second of its stopping, on its last word that it has no slots; 11, a second host on one data directory refuses; 13, 1 MB written by a task is found by the asker within 30 s; 16, a task whose document reaches the
  server after its listing is taken within 1.5 s; 17, ten tasks needing a label only one of two
  hosts has all run there, once each; 18, a task needing a label no host has stays listed,
  untaken, until a third host with it starts and runs it; 19, a task asked `near` a host runs on
  that host; 20, four tasks asked at once near a host with two slots run two there and two on
  the other host, each once and none yielded (when each run started is printed, not checked:
  the other host takes its two at once if it heard the first full before it saw them, and
  otherwise a hold later); 21, a task awaiting `ctx.settled` has it resolve no sooner than a beat
  after its run was recorded, and one stopped within the beat has it reject, `cancelled`; 22 to 27,
  a host given `--modules` (a settings document and scratch packages the probe makes in
  automerge): task code given as a `data:` URL asks the registry for a library and gets its module
  (22), a package added (23), updated (24) and removed (25) is seen by task code asked afterwards,
  a thread started later has the registry at once (26), and the host restarted with its sync
  server unreachable, given a task written straight into its storage, fills its registry from what
  it kept and runs the task (27); task code given as a `data:` URL gets the task client through
  the registry and uses it (finds a document the asker made, reads a rules constant), the pool's
  own build on a host with no `--modules` (28), and a copy of this package (its package.json and
  dist/, made in automerge) on a host whose module list names it (29). Checks 9, 17 and 19 print when each run started, too.
- `probes/write-path.mjs` (after `pnpm build:node`): measures, and checks nothing, how a
  document travels between a task on a Node host and its asker through the sync server, per
  size: written by the task (`out`), made by the asker for the task (`in`), twenty at once
  (`many`), with the task waiting for the server (`ack`), and from a host stopped the moment
  the asker reads succeeded (`term`). `probes/write-path/browser.mjs` (after `pnpm build`) measures `out`, `in` and `ack` for a browser's run worker.
- `probes/browser-run.mjs` (after `pnpm build`; one browser probe at a time): the built package on a
  stand-in page in a throwaway Chrome profile, with no sync server but for checks 24, 22, 26
  to 30, 41 and 42, 40 checks. The page mounts
  what a frame does: the components the package tags `background`, found by tag in its plugin
  list (nothing registers the package itself there), and the titlebar tool. One pool per profile across tabs; a
  closed, navigated, frozen or hidden holder tab; a newer build taking over; cancel of spinning
  code, also code that read and wrote through `ctx.repo`; two run workers at once; a pool worker
  that errors or dies; `served()` and the queue browser; (52) a queue no account lists is served only while a page
  lends this browser to it, from a tab that does not hold the pool; (51) in polite mode a key pressed in a tab that does not
  hold the pool pauses the pool, a task asked then waits, and back in always mode it runs; (15, 19) what a task writes reaches the
  page's Repo through the pipe; (18) on a fresh account, the badge and the background component make own as
  they mount, with nothing pressed, it is served, the pool starts, and a task asked of it runs,
  then Join; with only the badge mounted no pool runs and the badge and queue browser say why; the
  background component mounted later starts it, and let go lets the lock go; and (22) a run
  worker runs `probes/append-task.js` unchanged, through the page's import map and the real
  sync server (`--sync`, `PATCHWORK_SYNC`, or Ink & Switch's), and the page sees the text it
  appends to grow piece by piece; (23) `ctx.settled` in a run worker resolves no sooner than a
  beat after the run was recorded, and rejects, `cancelled`, for a run stopped within the beat;
  and (24) in a context whose Repos name the real sync server, the pool starts, a do-nothing task
  runs, and `probes/append-task.js` runs unchanged on a text its run worker made, needing no sync
  server; and (25) of every request a page or a worker made, as DevTools saw it (each worker held
  at its start until its requests are watched), none left the machine, failed or not, but the
  Repos' sockets to the sync server they are given; and (26 to 30) on pages whose site Repo has a
  database of its own (`?site`), so that only the pipe joins it to the pool, a tool's `doWork`
  through it is run by the pool, which is heard through it; a task's change to a document the page
  made, and a document it made, reach that Repo within 2 s of `doWork` resolving; progress and the
  pool's progress messages reach it; a run worker ended while it writes a document of the page's
  takes its pipe out and leaves the page and the next task working; (41, 42) a second tab of the
  profile, whose site Repo is joined to the first's by their one database and heads channel
  (as the site's tabs are; the stand-in's Repos are plain ones of the site's version, not
  keyhive's) and, in the run with the network, by the sync server both are given too, so that
  only `--no-network` shows the database and heads channel alone, has its `doWork` run by the first tab's pool, with the result, and the task's change to
  a document it has open and the document the task made reach its own site Repo within 2 s, and
  it follows and stops its work with
  `watchWork` and `stopWork`; and (30) closing the tab that runs the pool, that second tab's pool
  is linked to its own site Repo and runs its next work; and (43 to 47) in a context of its own,
  the page's registry (core's registry module, in the stand-in's import map) given a scratch
  package as core's page registers one, its files served at the service worker's paths: task code
  given as a `data:` URL gets the library's module in a run worker (43), a package installed (44),
  updated (45) and removed (46) is seen by task code asked afterwards, and a run worker started
  later has the registry at once (47); then the task client through the registry, used by task
  code given as a `data:` URL (it finds a document the page made and reads a rules constant): the
  pool's own build in a run worker with nothing installed (48), the same library through the
  page's registry (49), and a copy of this package (its package.json and dist/) installed as a
  package kept in automerge replacing the pool's own in a run worker, the pool's own back once it
  is removed (50). With `--no-network` Chrome resolves no host
  but the probe's own 127.0.0.1, and every check runs but 22, which needs the sync server and is
  skipped, saying so. With `--lifetimes` (about ten minutes more) it runs checks 31 to 38 too, on
  the same `?site` pages, each counting the holder's links after (one for the pool and one per
  live run worker): two minutes of a change every 3 s each way through the pipe, none slower
  than 2 s (31); a 5 MB document a task makes reaches the site's Repo within 10 s of `doWork`
  resolving (32);
  the holder hidden behind another tab keeps its pool and links, and nothing stalls (33); the
  holder frozen, the other tab's pool is linked to its own site Repo and runs its work, and the
  frozen tab resumed has no link left and has that work's writes (34; it fails when the tab was
  frozen holding the database the two tabs' site Repos share: the other tab's site Repo then saves
  nothing until the frozen tab resumes, and its `doWork` waits too, since asking saves the task
  before listing it: so in four runs with `--no-network` and one of three with the network);
  the holder navigated away,
  the waiting tab takes the pool, linked (35); the page reloaded takes the pool again, linked,
  with what a run wrote 2 s before (36); and, with
  the network only, a page cut off by DevTools' network emulation has what a task wrote reach
  the sync server once it is mended, the task run once (37), and a page of another context, given
  the account, hears this browser's pool serving through the server alone (38).
- `probes/real-run.mjs <automerge:package url>` (one browser probe at a time): a published copy of the
  package (a staging package will do) in the real Patchwork, https://patchwork.inkandswitch.com/,
  in a throwaway profile, 19 checks, the last two that neither the page nor the task system's
  workers logged an error of the task system's. It installs the package through the profile's
  module settings and records what the site's frame does with it; mounts a
  `patchwork-tool-storage-provider` of its own on the account and, inside it, the background
  component and the badge, as a frame mounts them (it does not rely on the site's frame to), and
  sees that under the site's provider own exists within 30 s, its url key is `true`, and the
  pool serves it (whether or not the site's frame made it first).
  Then: the pool worker and the run workers load from the package through the site's service
  worker; ten do-nothing tasks are asked through the site's own (keyhive) Repo; the package's
  own task module, a throw, a spin cancelled and its run worker gone, `served()`, and the queue browser's and badge's
  lines; documents tasks write reach the site's Repo within 30 s;
  `doWork`, `watchWork` and `stopWork` from the page.
- `probes/append-run.mjs` (after `pnpm build:node`): a Node host, through the real sync server,
  runs `probes/append-task.js` as a `--local` file and as a `data:` URL; the asker sees the text
  grow piece by piece, and its history is one append at the end per piece.
  `probes/append-check.js` is how this probe and browser-run's check 22 read the text.
- `probes/solve-task.mjs`: a task that runs a child process, used by `node-run.mjs`
  (`probes/solve-task-lib.mjs`, a neighbour it imports, shows that a task's code can be more
  than one file).
- `probes/burst-sim.ts` (the command is at its top; no network, about ten minutes): what a burst of
  tasks costs on several pools, in virtual time, with the real Pool and rules: each pool has its
  own copy of every document, and changes and messages take time to cross. It prints, for 500
  tasks on one, two and five pools at four task lengths and four crossing delays, how long the
  burst took against the ideal, how many runs were started and how many gave way, how evenly the
  work spread, and what the pools' own reviewing cost. `probes/burst-sim.results.txt` is one whole
  run; PLANS, "A burst of tasks on several pools", says what it showed.
- `probes/page-load.mjs` (after `pnpm build`; one browser probe at a time; about four minutes):
  what tasks cost the page that holds the pool. It samples that page's main thread (frame gaps,
  timer lag, long tasks) while tasks compute, write many small changes, write and read 5 MB
  documents, and while the page does the same writes itself. PLANS, "What tasks cost the page".
- `probes/worker-kinds.mjs` (no build needed): what a browser lets a shared worker do that a pool
  living in one would need. Headless Chrome by default; `--open Safari` for another browser.
  PLANS, "A pool that outlives its tab".
- `probes/cdp.mjs` and `probes/chrome-guard.mjs`: how the browser probes start, drive and always
  close a throwaway Chrome.

Not shown yet, of Offline and partition:

- The pipe on the deployed site, whose Repo is keyhive's, with no network, by a probe of this
  package. `real-run.mjs` checks it there with the network only.
- A partition healed through a real sync server. Every "When a partition heals" row is shown by
  unit tests that merge the documents by hand (`task-client.test.ts`, and `pool.test.ts` for a run
  finished while cut off). One probe cuts one browser page off and lets it back (`browser-run.mjs --lifetimes`, check
  37); none does so to a Node host, or to two devices that each wrote while apart.
- A cold start whose storage is slow. `task-client.test.ts` shows own waited for while this browser's
  storage reads it, on both Repo kinds, with a storage adapter of the test's own; no probe times a
  real IndexedDB.
