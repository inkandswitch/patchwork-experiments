# Plans

Work that is known about and not being done yet. Each section says what is
known, so it can be picked up without finding it out again.

## Latency and throughput

A task that does nothing, asked by a Node process of a Node host on the same Mac through the sync
server (about 75 ms a round trip), takes about 650 ms from asking to the asker having the result:
median 653–655 ms, worst 726–765 ms (`probes/node-run.mjs --only 1` with its loop at 30 asks, two
runs, 2026-11-27). The browser pool on its stand-in page, asked from that page, took 11.5–11.6 ms
(worst 17.0–18.3 ms; check 1 with its loop at 40 asks, 2026-11-27) while its workers kept documents
in a database they shared with the page. Since every worker reaches documents only through the
pipe to its page's Repo, the same check reads about 210 ms (median 207.7 ms, worst 211.4 ms, ten
asks, `--no-network`, 2026-12-01; 217–225 ms when the pipe went in): a listing, a claim and an
ending each cross the pipe as a round of the Repo's sync, which it holds back by its own throttle
(traced below). Throughput, many quick tasks at once, is measured by simulation only
(`probes/burst-sim`).

### In a page: the Repo's sync throttle

Almost all of the page's 210 ms is the Repo's throttle on syncing a document: after a document's
sync, its next one waits until 100 ms have passed (`DocSynchronizer.syncDebounceRate = 100`, an
`asyncThrottle` per document). It is fixed: neither the site's Repo (`@chee/automerge-repo`
2.6.0-rabbit.1) nor automerge-repo upstream offers an option for it, as it does for saving
(`saveDebounceRate`). A do-nothing task meets it twice (traced 2026-12-08 by logging, in the page,
every change and sync of the Repo's synchronizers next to the steps of `ask` and `run`):

- **In the page.** The pool's deleting of the previous task's entry arrives and the page syncs the
  queue; the next ask's listing, a few ms later, waits out the rest of the 100 ms. Only asks that
  follow one another closely meet this, as a burst does.
- **In the pool's worker.** The run's start and its end are written a few ms apart, and the end
  goes only when the start's 100 ms are up.

Check 1 with `--no-network --latency` (30 asks), the site's Repo patched in `node_modules` for each
row and put back (2026-12-08, median / worst):

| | as it is | no throttle in workers | no throttle anywhere |
|---|---|---|---|
| asks one after another | 206 / 210 ms | 100 / 105 ms | **10.5 / 13.7 ms** |
| asks 300 ms apart | 118.5 / 122 ms | **23 / 27 ms** | |

What would remove it belongs to the Repo:

- **A Repo option for the sync throttle**, like `saveDebounceRate`. The workers' Repos, which
  webworker-lib.ts makes and whose one link is the pipe to their own page, would be made with it
  at 0: asks 300 ms apart 118 → 23 ms. A Repo without the option ignores it, so Tasks could pass it
  before the site's Repo has it. The workers load the site's Repo through the import map, so the
  gain comes only once the site's Repo has the option.
- **A throttle per link rather than per document**, so that nothing between a page and its own
  workers waits, and only links that cross the network batch: the 10 ms row.

The Node path's "end trails the claim (85–100 ms)" below is probably the same throttle; not
checked.

### Where the time goes

Every step traced on one clock, 20 tasks one at a time on a warm host (median / worst, ms):

| Step | ms | What it waits on |
|---|---|---|
| Asker makes the task, saves it, lists it, saves that | 9 / 19 | Local only |
| The listing reaches the pool | 192 / 283 | The asker's sync round (about 1.5 round trips), the server's push, and the pool's forced write of what it received |
| The pool finds the task's document | 138 / 204 | One round trip, and a forced write of what arrived |
| The claim is saved | 53 / 61 | The rule: a run's start is saved before its code is called |
| Hand-over, import, call, return | 4 / 8 | |
| The end is saved | 72 / 90 | The rule; it delays the start of the end's sync round |
| The end reaches the asker | 256 / 306 | The end's own round, which starts only once the claim's has finished |
| **Asked to taken / taken to ended / ended to the asker** | **366 / 107 / 258** | |
| **Total** | **717 / 830** | |

The deployed site's no-op ask through its own Repo (about 210 ms in most sessions, 101–104 ms in others)
has not been traced step by step.

### The floor, and what stands above it

The least this design costs with this Repo and server is about **545 ms**: the listing crossing
(160–200 ms), fetching the task's document (85–100), local work (about 20), the claim reaching the
asker (about 160), and the end trailing the claim (85–100), since one document's sync rounds run
one at a time. That is the figure with no forced writes in the pool's Repo (545 / 572 ms); two
bare Repos agree (530–560 ms).

Between today's figure and the floor:

- **Forced writes on the host.** On macOS an fsync is a full flush of the disk (F_FULLFSYNC, about
  3.6 ms, one at a time), and the Repo waits for its storage before a received change reaches the
  handle and before an outgoing change's round starts.
  - Dropping all of them in the pool's Repo gains about 170 ms. A run's start then survives a
    crashed process but not a power cut: a claim lost that way leaves code that may have written
    to the server with no run for `earlier()` to see. That is the lead's call.
  - Dropping only the writes no flush asked for (copies of what the server already holds) keeps
    every rule exactly and gains about 100 ms (615 / 700 ms, measured together with the thread
    saving only what its code changed). The forced writes sit in module-level helpers of the
    NodeFS storage adapter, so doing it here means carrying a copy of the adapter (about 600
    lines) that forces a write only while a `flush` is pending. Such a copy was measured
    (`scratch/skeptic-tasks`) and is not in this package: when a write must reach the disk is the
    Repo's storage adapter's to offer (an option such as `durability: 'flush'`), and a copy would
    fall behind each Repo release. A Repo that applied what it receives before writing it would
    make it unnecessary too.
  - The rest, about 70 ms, is the claim's and the end's own forced writes: the rule itself.
- **Below the floor is the Repo's.**
  - Every change goes to the server as a whole sync round (fingerprints, the server's answer, the
    data, the server's store, and only then its push to subscribers) where a push straight to the
    subscribed server (`addCommit`) would do: about 160 ms, measured in a patched copy
    (`scratch/repolens-overlay`, 697 → 539 ms). It belongs upstream as store, then push without
    waiting for it, with the round kept as the repair; waiting for the push inside the save ties
    every flush to the network.
  - One document's rounds run one at a time, so a run's end waits for its claim's round: about
    75–100 ms.
- **Not explained:** the claim's save takes 53–57 ms where its six or so forced writes take about
  22; the listing's crossing varies between 160 and 210 ms from one session to the next.

### A listing that arrives before its task

A listing can reach the pool before the task's document can be fetched (1 in 20 asks with a 1 MB
input made just before asking; never in 120 do-nothing asks). The refused find has asked the
server, which pushes the document when it has it, and the pool listens to the Repo's query for it
(`findWithProgress`) and takes the task once it arrives. Check 16 of `node-run.mjs`, the
document sent 300 ms after its listing: taken 509–538 ms after the listing (worst 562), 203–230 ms
after the document was sent; looking again only at the next beat took 3.6 s. A Repo without
`findWithProgress` gets the beat.

### Rejected

- **Listing only once the server has the task.** About 143 ms more on every task, to prevent a
  refusal the pool recovers from in about 250 ms.
- **Asking again on a short timer after a refusal** (50, 100, 200 ms…). About 95 ms slower at the
  median than listening for the document, and a review per timer.
- **Sending the ask or the result as a message ahead of the document** (the lead, 2026-11-25): a
  worker would act on something not yet saved, a way round the system and not a faster system.
- **Starting threads ahead of time, or handing the job over while the claim is saved.** A run's end
  waits for its claim's sync round, which hides most of what happens between taking a task and
  ending it; a fresh host's first task, with its thread's start (65–98 ms), measured the same as a
  warm one only with the pool's forced writes gone. The second loosens "saved before its code is
  called" for under 2 ms.
- **The Repo's save throttle.** Not on the path: the pool flushes its claim and its end, and
  nothing waits for the thread's saves.

### Measuring it again

`pnpm build:node`, then `node probes/node-run.mjs --only 1,16`: check 1 prints the total and its
three parts (asked to taken, taken to ended with the time in the thread, ended to the asker),
check 16 the late listing. `probes/browser-run.mjs` prints the browser pool's figure as its first
check; `pnpm build`, then `node probes/browser-run.mjs --no-network --latency` runs only that
(30 asks, about a minute). Step-by-step tracing is in scratch copies under `/Users/pvh/dev/pwx-one/scratch/`
(`skeptic-tasks`: trace points written to `$TASKS_TRACE` on the machine's clock, `probes/bb/lat.mjs`
and its drivers `arms.sh` and `late.sh`, `analyze.mjs`; `repolens-overlay`: the patched Repo).
They are not part of this package, switch experiments by environment variables, and may be gone.

## A burst of tasks on several pools

`probes/burst-sim.ts` drives the real Pool, and the real rules, in virtual time: each pool and the
asker has its own copy of every document, and a change or a message takes two crossings to reach
the others (one crossing of 100 ms is about what PLANS measures through the sync server). 500
tasks listed at once, pools that have done listening, each task's time ± 20% (simulated time;
`probes/burst-sim.results.txt` is the whole run):

| pools × slots, task, crossing | before: × ideal, runs, of them yielded | now |
|---|---|---|
| 5×4, 1 s, 100 ms | 1.41, 1,620, 1,120 | 1.04, 509, 9 |
| 5×4, 1 s, 250 ms | 2.29, 1,937, 1,429 | 1.14, 567, 65 |
| 5×4, 5 s, 250 ms | 1.20, 1,497, 997 | 1.05, 565, 65 |
| 2×4, 100 ms, 100 ms | 1.64, 808, 18 (290 tasks ran twice) | 1.15, 559, 38 (21 ran twice) |
| 5×8, 1 s, 250 ms | 1.93, 1,472, 967 | 1.19, 604, 95 |
| 5×4, 1,000 tasks of 200 ms, 100 ms | 2.14, (not kept), 686 | 1.12, 1,065, 38 |
| 5×4, 1 s, 100 ms, code that ignores its signal | 3.67 | 1.05 |
| 5×4 started with the burst, 100 ms, 100 ms | 6.08, 2,500, 0 (every task ran on all five) | 2.84, 556, 8 |
| 5×4 started with the burst, 1 s, 100 ms | 1.67, 2,121, 1,621 | 1.19, 539, 39 |
| 5×4 started with the burst, 100 ms, no crossing | 2.01, 500, 0 | 2.88, 500, 0 |

"Before" is the pool as it was at 4b29d6742: each ranked pool had one turn at a task, and once
all had had theirs every pool took whatever it saw unheld, so past `pools × HOLD_MS` into a burst
nearly every task was started by three to five pools. "Now" is turns that go round, a full pool's
turn passing on, ranking only once a pool has done listening, and ranking anew when the pools
taking change (`src/task-advice.js`). With no crossing delay nothing was ever started twice, before
or now: every duplicate comes from latency.

What it still shows:

- **Short tasks on slow links.** A task shorter than two crossings is not yielded in time and runs
  to its end twice (5×4, 100 ms tasks, 250 ms crossings: 114 of 500).
- **A small burst waits on turns.** 20 tasks of 5 s on 20 free slots take 1.6 times the ideal: the
  hash gives one pool more firsts than it has slots, and the extra ones wait a HOLD_MS for its
  turn to pass.
- **Pools that all start as a burst is listed** lose the 2.5 s of listening, and then two more
  seconds than warm pools do; the last row is the one case that got slower.
- **The pool's own work is quadratic in what is listed.** Every review walks every listed entry,
  and a review runs on every change, message and ending: 500 tasks on 5×4 are 27,000 reviews and
  7 million entries walked, 2.8 s of real CPU, which the simulation does not charge for. A pool
  that reviewed only what changed would not do that. Waits on a queue that long.
- Not modelled: sync rounds (one document's run one at a time, so a claim is exposed longer), a
  save that takes time (50 ms a flush takes 100 ms tasks from 1.33 to 2.43 times ideal), loss,
  worker starts.

## What tasks cost the page

Every document a browser's task reads or writes goes through the Repo of the page that holds the
pool, on that page's main thread. `probes/page-load.mjs` measures what that does to the page (a
stand-in page that draws nothing, headless Chrome 158, an M5 Mac, no network, 20 s per load,
2026-12-01; two runs agreed):

| load on the pool | frames over 50 ms | over 100 ms | worst gap | page busy |
|---|---|---|---|---|
| none | 0 | 0 | 17–33 ms | 0.1 s |
| 8 tasks burning CPU, no documents | 0 | 0 | 17 ms | 0.1 s |
| 4 tasks, 4,800 changes of 1 KB in all | 0 | 0 | 17 ms | 1.5 s |
| 4 tasks, 600 changes of 100 KB in all | 7–8 | 0 | 83 ms | 3.5 s |
| 4 tasks, twelve 5 MB documents made | 24–26 | 12–14 | 200 ms | 3.6 s |
| 4 tasks, twelve 5 MB documents read | 11 | 2–3 | 170–200 ms | 1.5 s |
| the page making the twelve 5 MB documents itself | 13 | 10 | 300–320 ms | 2.6 s |

So work that computes, and work that writes little and often, costs the page nothing a person
would see. A document of megabytes written or read by a task stalls the page for 100 to 200 ms
each time, about as the page writing it itself would, and for big documents a third more in
all. A profile says where: about three quarters is the page's Repo saving the document, twice
(its classic storage and Subduction's), and the rest is the pipe's receiving. One 5 MB write is
one frame of about 170 ms. Not measured: a page that draws, input delay, a sync server (which
would add the upload, and keyhive its encrypting), anything over 5 MB.

What would spare the page: workers that reach documents without the page's Repo (a socket of
their own, as the router-based system had; or, on a Patchwork where one worker holds the
origin's only node, a port to that worker). Waits on which Patchwork this is built for.

## Deferred, with what each waits on

Each of these was met while building the pool and left out on purpose. None is needed for a queue
that one machine serves.

- **What is left of the preferred pool and of needs.** A pool asks an entry's package and needs
  before the task's, but still follows (fetches) every task its queues list, so a browser on a
  queue full of work for other machines fetches each of those tasks. Following only what it might
  take would save that, at the cost of its own runs of such tasks, after a restart with fewer
  labels, waiting out the lapse instead of being recorded lost. The hold (HOLD_MS, 1.5 s) is two
  crossings as measured on one Mac through the sync server; between devices on slower links a
  crossing may take longer, and a hold too short costs one yielded run, as before. A task listed
  again by its asker after a lapse keeps its needs, which its document holds, but not the first
  asking's `near`, which only the entry did. Two crossings still start a task twice: a pool's word
  about its slots, and a run just taken, each still on its way as another pool decides whose turn
  it is. `probes/burst-sim.ts` counts them. Pools that all start at the same moment as a burst
  each hear nobody taking when they have done listening, and take the head of the queue together,
  once; they rank the rest anew as they hear each other.
- **Left to the Repo.** Three things the task system does not do, because they are a Repo's:
  - *Sending what was stored but not sent.* A Repo sends a document only while it has it open,
    and loads a stored one only when something asks for it. So what a page or a host wrote but
    had not sent before a reload or a restart (with no network) is not sent until something opens
    it. A design bug is being logged with Subduction.
  - *Holding a run's ending until others have its writes.* A run is reported when its code
    returns; its worker's Repo saves and sends what it wrote in its own time (each throttled, by
    default to at most 100 ms after a change). A worker kept for the next run keeps its Repo and
    sends it on. One ended right after its report loses what its host's Repo did not have yet over
    the pipe: a stopping run that returns is ended at once, idle workers are ended when the pool
    stops, and the pool's worker with its page. With no network, a page reloaded the instant a run
    ends may also lack the run's writes. Saving before a worker ends is the Repo's to hold.
  - *Deciding what a worker may be given.* The pipe carries what the site's Repo shares with a
    peer; what a worker may have is the Repo's and keyhive's to decide.
- **What the pipe still lacks.**
  - *Workers reach documents only through their pipe.* Every worker's Repo has no storage and no
    socket, and its one network adapter is the pipe to its host's Repo (`src/pipe.ts`). A Repo
    asks its classic peers for a document only once its Subduction source has given up, and one
    whose server cannot be reached keeps trying, so a worker with a socket beside its pipe would
    never ask its host with no network. A Repo that asked its classic peers beside Subduction (or
    a Subduction transport over the port) would let a worker keep its own socket. Waits on the Repo.
  - *Another tab than the pool's.* Its site Repo shares a database and a heads channel with the
    holder's, so its `doWork` is run by the pool, with or without the network (browser-run checks
    41 and 42). The site's Repos do not carry the pool's ephemeral messages between tabs: those
    reach another tab only on the task system's own BroadcastChannel, so what listens there with
    `local: false` hears no pool. Waits on something that needs them.
  - *A frozen holder that held the site's database.* On the stand-in page, when the holder tab is
    frozen holding the database the two tabs' site Repos share, the other tab's site Repo saves
    nothing until it resumes, and its `doWork` waits with it (`ask` saves the task before listing
    it; browser-run `--lifetimes` check 34). DevTools' freeze may hold a transaction a browser's
    own freezing would not. Waits on the lead's call.
  - *Not shown on the deployed site* (keyhive's Repo) with no network by a probe: only on a
    stand-in page and in unit tests.
- **A new worker for every run.** A worker is reused after a run that ended by itself, so code one
  task leaves running shares a thread with the next. Confining task code (an opaque-origin worker in
  a browser) requires fresh workers, and so does treating tasks as strangers to each other. This
  waits on confinement, on the first of "Left to the Repo", and on what a fresh worker costs: its
  start, and on a Node host its Repo's first connection to the server (not measured on their own).
- **Finding queues.** A page with no document that names a queue asks its person's own queue
  (`ownQueue`). Queues one only asks of, and does not serve, have no place to be kept: the task
  storage could keep them as root keys of their own whose setting serves nothing, and tools pick
  from those. Waits on the first tool that asks a queue it does not serve.
- **Node hosts following own.** A host serves the queues it was given (`--queue`), so work needing
  `node` or `unix` asked through `doWork` waits until the host is given own. Waits on a host that
  reads account storage.
- **Two pool ids made at once.** Where no pool has ever started in a profile, two tabs asking at
  the same moment for code that cannot travel can each find no pool id and make one; the later
  write is kept, and the task asked under the other id waits for a pool that will never be. It
  concerns only code served from a dev server. Making the id under a Web Lock would close it.
  Waits on a case that needs it.
- **The base provider's storage map made twice.** Patchwork's tool-storage provider writes
  `toolStorage = {}` when its copy of the account has none, so two devices doing so apart keep one
  map, and every other tool's storage linked in the other is lost from the account. That is
  base's to fix, and was reported.
- **What the pool's registry exposes, for the isolation work.** A pool's workers have the
  plugin registry (README, "A pool has the plugin registry"). So plugin code of every installed
  package can be loaded by any task's code in a pool: in a browser, in a run worker of the site's
  origin, beside the run's input and keys; on a Node host, in a thread with its user's privileges
  (their files, environment, processes and network), and a host's main thread imports every
  listed package's entry to describe it. A lookup by id is not pinned to a package or a version:
  whichever installed package last registered that id answers, in the version installed. A pool
  runs whatever code its served queues' tasks name, with no per-package choice; on a Node host
  that is its user's privileges. These are the isolation work's to answer, with trust as a whole.
- **What package management will own.** Two devices with different versions of a package
  installed run different code for the same task. A plugin whose package imports another
  package's files by automerge url loads only where that package is on the device. Packages the
  site serves over http (its own list, beside the account's) reach a browser pool's registry
  like any other (the snapshot carries their urls); a Node host cannot import https at all, and
  what a headless host's equivalent of the site's list is has not been decided. A host imports
  each new version of a package and never unloads the old one, so a long-lived host grows with
  every update. A Node host materialises only the entry's top-level directory, so a plugin whose
  code reaches above it (`dist/` importing `../src/`) fails there. A Node host finds a package's
  plugins by importing its entry as carried code, so a package whose entry imports by bare name
  anything but the shared names, or one that lists its plugins in its `package.json` (core's
  manifest, which a page reads without importing), is missing from a host's registry, and an http
  url in the host's settings document is fetched and then left out. A package that needs the
  tasks package (its client, `tasks-next`) and does not find it in a browser's registry says so
  and waits for it; nothing else is done about it. Each is package management's to answer.
- **What ending with one's pool still costs.** A run whose pool ended on purpose is recorded
  `interrupted` and its task taken again from the beginning: nothing is kept of what the code had
  done, and a task that takes longer than its tab stays open never finishes in a browser. A page
  that is left notes so in localStorage for the next pool; where that cannot be written, or the
  tab crashed, the run reads `lost` and counts toward the three. A pool that sleeps (a laptop's
  lid) and wakes after another took its task still makes the later run give way, since the
  earlier run in the list has the task: a pool that sees its own beat arrive a lapse late could
  give its runs up instead. Waits on the next item, and on a case for the second.
- **A pool that outlives its tab.** Tried 2026-12-01 with `probes/worker-kinds.mjs` in Chrome 158
  and Safari 27 (Firefox not tried). In both, a shared worker has no `Worker` to construct: it
  can start no dedicated worker and so end none, and a pool that lived in a shared worker could
  not own run workers it can end. What both allow: a shared worker talks directly to a dedicated
  worker a page started, over a port the page hands both; the page ends that worker while it
  spins; and the shared worker sees a worker gone, ended or its page gone, by a Web Lock the
  worker held (0.1 s after its page went; 0.3 s in Safari and 2.1 s in Chrome after a spinning
  one was ended). The port's `close` event was not seen in either. So a pool's bookkeeping (the
  documents, the beat, the ranking) could live in a shared worker while pages own the run
  workers: closing a tab would then cost the runs whose workers that tab owned, recorded at once
  by a pool that is still there, and not every run and a new pool. It needs pages to offer their
  run workers to the shared pool, a way to documents for a shared worker (it has no page's Repo
  to pipe to), and one pool per profile kept by the shared worker's name and not by a lock.
  Waits on which Patchwork this is built for.
- **Builds that were made before the rules had a number.** A pool built before `RULES` says no
  number, and so counts as the first: it does not stand aside for a pool on newer rules, since
  it has no code to. Tasks asked under newer rules are still safe from it (it lacks the label
  they need), but work asked under the first rules on a queue both serve is read by each its own
  way. Raising `RULES` to 2 for the first time should come with a word to whoever still runs such
  a build. Nothing else to do: it mends itself as those builds are replaced.
- **Code no pool can load.** A pool declines only what it knows it cannot load whatever the code
  is (a url of a kind it cannot import, a bare name a Node host does not share). Code that needs
  a browser's globals as it is imported, or as it runs, still fails for good on a Node host that
  takes it: only `needs` keeps it off that host. A task every serving pool has declined waits,
  listed, with those records to say why, until a pool that can load it serves the queue or
  someone stops it.
- **A stop for a task that is not here.** `cancel` waits about a lapse for the task's document and
  then leaves the entry, returning false: a stop is a record in the task's document, and there is
  nowhere else to write one. So an entry naming a document that will never arrive cannot be
  taken off by `cancel` (`ask` under its key lists over it after the same wait), and pools go on
  looking for it each beat. A stop written on the entry, which the task's pool then records,
  would close it. Waits on a case that needs it.
- **Slots count threads, not kinds of work.** A run waiting on the network holds a slot a build
  could use. Waits on the first long-waiting work moving here.
