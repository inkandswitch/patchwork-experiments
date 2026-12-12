# Ambsheets

A spreadsheet where one cell can hold multiple values at once, for exploring scenarios.
See the [lab notebook](https://www.inkandswitch.com/ambsheets/notebook/).

This is a port of the original Ambsheets (the `packages/ambsheet` React/Handsontable tool
on the old Patchwork) to the current Patchwork. The formula language and the UI are the
same in spirit; the evaluator is new. Sheets are now evaluated by
[amb-engine](https://github.com/inkandswitch/amb-engine), either **exhaustively** (every
scenario) or by **Monte Carlo** sampling.

Documents keep the original shape (`{ title, data: string[][] }`) and datatype id
(`ambsheet`), so old Ambsheets documents open here.

## The language

A cell holds a literal, an amb, or a formula.

| Cell text | Meaning |
|---|---|
| `{500, 1200}` | an amb: either 500 or 1200 |
| `{1 to 10}`, `{0 to 1 by 0.25}` | a range of values |
| `{true, false x 3}` | repeats: `false` is three times as likely as `true` |
| `{"Barn": 70%, "Library": 30%}` | weights: how likely each value is (new) |
| `=ambify(A1:A5)` | one choice per (non-empty) cell of a range |
| `=permutation(1, 2, 3)` | the values in every possible order, as a range; take it apart with `INDEX` (new) |
| `=combination(5, H2:H53)` | 5 of the values in no particular order, as a range: a hand of cards is one of 2,598,960, not one of 52! orders of a deck (new) |
| `=normal(100, 15)` | a normal distribution (continuous; new) |
| `=uniform(0, 10)` | a uniform distribution (continuous; new) |
| `=triangular(2, 5, 12)` | at least 2, most likely 5, at most 12 (new) |
| `=lognormal(LN(10), 0.5)` | positive with a long tail; the median is `EXP(mu)` (new) |
| `=normal(100, 15, 30)` | 30 fixed samples of a normal distribution, as in the original |
| `=deambify(B3)` | all of B3's values, collected into a range |
| `=B2 * normal(1, 0.1)`, `=100 + {1, 2, 3}` | any of the above inside a larger formula (new) |
| `=SUM(B3:B5)`, `=IF(total <= 4200, "ok", "no")` | ordinary formulas |
| `total = SUM(B3:B5)` | a formula with a name, which other formulas can use |
| `=A6:B11` | a range as a value; the cell is shown as a line chart (one line per scenario) |

Functions: `sum product count avg min max and or not concat unique countunique vlookup
index abs sqrt exp ln floor ceil round pow mod`.

The parameters of a distribution are formulas, and they may themselves be uncertain:
`=normal(B1, 2)` with B1 a distribution is a value spread around an uncertain centre.
(`src/model/distributions.ts` explains how: such a distribution is derived from a standard
draw.)

Every amb or distribution that is *written* is a separate choice, so
`=normal(0, 1) + normal(0, 1)` adds two different numbers, while `=A1 + A1` (with A1 a
normal) adds the same number twice. Either way it is an "input" with an entry of its own
in the Filters panel: a cell that is nothing but an amb is listed as the cell, and an amb
inside a larger formula as, say, "`{1, 2, 3}` in D4". The same names appear in the cell's
dependencies and as dimensions for tables.

In the model, anything that can be summarized and filtered on is a *subject*
(`CompiledSheet.subjects`): a varying cell, or an amb inside a formula. Each has a column
in every run under its id (`B7`, or `D4#1`), and filters are keyed by that id.

## Help while typing

- **Autocomplete.** In a formula, suggestions appear as you type: functions, named cells,
  and (right after the `=`) the functions that make a cell hold several values. Arrow
  keys choose, Tab or Enter inserts, Esc dismisses, and Ctrl+Space shows everything.
  Related words work too: `=rand` or `=dist` finds `normal` and `uniform`.
- **Argument hints.** Inside a call, a hint shows the function's arguments with the one
  being typed highlighted and explained.
- **Syntax errors.** When typing pauses on a formula that doesn't parse, the popup says
  what was expected and where ("Expected a value, a cell or a function at “* 2”").
- **Reference.** The Reference button at the end of the formula bar opens a searchable
  page of the whole language. Clicking an example puts it in the formula bar for the
  selected cell.
- **Examples.** The Examples button next to it shows the example sheets
  (`src/examples.ts`) in the same panel, from any sheet. The one that is picked takes the
  place of what is in the sheet, filters included (Undo brings the cells back, and the
  panel says so). The web page lists the examples next to the person's sheets instead,
  each opening as a sheet of its own, so a sheet there has no such button: that is
  `listsExamples` in `src/host.ts`.

The panels on either side of the grid (the filters, and the selected cell's details) can
be put away with the button at the grid's end of their titles, to leave the grid the
room. Each is then a strip with its name on it, which brings it back. This is remembered
in the browser, for every sheet (`src/ui/layout.ts`).

All three are generated from one table, `src/lang/reference.ts`, and a test checks that
it documents exactly the functions that exist and that every example parses. What to
suggest where is decided in `src/lang/complete.ts` (no DOM, unit-tested).

## How evaluation works

- `src/model/compile.ts` turns the sheet into an amb-engine model: each amb that is
  written becomes an amb, each cell that varies becomes a formula, and everything else is
  folded into constants (including reference cycles and syntax errors, which become error
  values).
- `src/model/run.ts` runs the model and decides how. In **Auto** mode it enumerates every
  scenario when that is cheap and samples otherwise, based on the model's cardinality (how
  many scenarios exist) and a measurement of how long one scenario takes:
  - continuous distributions → Monte Carlo (there are infinitely many scenarios);
  - no more scenarios than the sample size (100,000 by default) → exhaustive;
  - up to 250,000 scenarios → exhaustive if it is estimated to take under 3 seconds;
  - otherwise → Monte Carlo.

  The status bar says which was chosen and why, and lets you force either one. The choice
  (and the sample size) is stored in the document as `evaluation`.
- Evaluation happens in short time slices, and results are published to the UI as they
  accumulate, so during a Monte Carlo run you see values, counts and averages update as
  more scenarios are sampled. A sheet that evaluates within a few milliseconds is
  evaluated right on the UI thread; anything longer, and every focused search and exact
  count, runs in a worker (`src/model/remote.ts`, `src/model/worker.ts`). Formulas
  compile to closures, which can't cross threads, so the worker is sent the sheet's text,
  compiles it for itself, and sends back scenarios in batches. If a worker can't be
  started, everything runs on the UI thread as before (`src/ui/backend.ts`). Unfiltered per-cell summaries come from
  amb-engine's own running analysis (`sampler.getLatestAnalysisResults()`).
- `src/model/analysis.ts` computes everything that involves filters (which scenarios
  pass, filtered statistics, histograms, pivot tables) from stored scenarios.

## One scenario at a time

A cell normally shows everything it could be. The strip above the grid switches between
that ("All at once") and "One at a time", which shows the whole sheet as it *is* in a
single scenario, like an ordinary spreadsheet, with buttons (and Alt+← / Alt+→) to step
through the scenarios; Esc goes back to showing them all (`src/ui/ScenarioBar.tsx`).
The scenarios stepped through are the ones that match the filters, including ones that
focused sampling sought out, each of them once. (A sample holds a scenario as many times
as it came up, which is what makes a common one count for more. A search for something
rare comes up with the same ones over and over: of the 20,000 scenarios found for the
Ten dice example about 7,300 are different, and for the Sudoku one is.) The details panel shows the selected cell's value in the
scenario, and what each choice it depends on came out as.

## Filters that hardly anything matches

Filtering a Monte Carlo sample only helps if the sample contains scenarios that match. If
one scenario in a million does, 100,000 samples contain none. So when a finished sample
has fewer than 1,000 matches, Ambsheets goes looking for more ("Seek matches" in the
status bar turns this off):

- `src/model/focus.ts` turns each filter into a *condition*: a function that says how far
  a scenario is from passing. For a range filter that is the distance to the range.
- For a filter on a true/false cell it uses the formula's **margin**. Formulas are
  compiled twice: once to their value, and (for comparisons, `AND`, `OR`, `NOT`, `IF` and
  references to such cells) once to a number saying how far they are from flipping.
  `=total <= 4200` has margin `4200 - total`. See `compileMargin` in `compile.ts`. A
  true/false formula of any other shape, and any filter on text, can only say yes or no,
  and is found by chance or not at all.
- amb-engine's conditioned sampler (`src/engine/conditioned-sampler.ts`) then homes in:
  a population of scenarios is repeatedly culled to its closer half and re-diversified
  with MCMC moves, until all of it matches. The scenarios it goes on to produce are
  distributed like the matching scenarios really are, and the culling fractions multiply
  out to an estimate of how rare matching is ("about 1 in 7,100 scenarios").

A second opinion comes free when a sampled sheet has few enough scenarios to visit them
all (up to 10 million for each core or machine at it): the true number that match the filters is counted in the
background and shown next to the estimate ("Exactly: 1 in 7,560 scenarios"). See
`src/model/exact.ts`.

While that sample is in use, "filtered" statistics, greyed-out values and blue histogram
bars all describe it, and "all" still describes the ordinary sample. The histogram draws
the two to separate scales. The scenarios are correlated (each is a small change from
another), which the status bar's tooltip reports as the share of attempted changes that
succeeded.

## Sharing the work

An evaluation that has a lot to do gets help, in pieces. By default the help is the other
cores of your machine: a small pool of Web Workers (`src/ui/pool.ts`; cores minus two, at
most six, each let go after half a minute of nothing to do). The status bar says what they
did ("20,000 found on other cores"). Nothing leaves the machine and there is nothing to
turn on.

Where the Tasks package is installed (patchwork-base's `tasks/`, the library `tasks-next`), the status bar
also has a **Share the work** button, and with it on the pieces go to the people who have
the sheet open instead. Without the package there is no button: Ambsheets never imports
Tasks, it asks Patchwork's library registry for it (`src/ui/sharing.ts`).

Pressing the button does two things. It gives the sheet a queue of its own, named in the
document as `taskQueue` (made the first time anyone presses it). And it lends this browser
to that queue for as long as the sheet is open here: the browser's pool of workers takes
work from it, and stops when the sheet is closed. The choice is remembered per sheet, per
browser. So the people who have a sheet open and have said yes work on it together, and
nobody else's machine is touched.

What is shared is a **piece**: a bundle of scenarios that can be worked out anywhere from
plain data (`src/model/pieces.ts`). No piece lists scenarios. A piece is the sheet's cells
and then either a seed and a count (and for a search the filters), or a **pattern** that
its scenarios fit. `src/model/piece-task.ts` is the code a Tasks worker runs: it compiles
the sheet for itself, works the piece out, and returns the url of a document holding the
scenarios it found, packed (or, for a count, just its two numbers). That document is the
asker's cache, not part of the sheet, so it says `'@patchwork': { draftContent: false }`: it is
not draft content, so drafts leave it alone. The page's own pool
runs the same pieces in `src/model/worker.ts`. Nothing in amb-engine knows about any of
this.

A pattern (`src/model/patterns.ts`) says, for each amb in sheet order, which of its
choices are meant: `*` for any, or a range of places in its list. `[0, 3], [0, 1], *` over
`{1, 3, 5, 7}`, `{"church", "beach"}`, `{true, false}` is "1 to 5, church, anything": six
scenarios in one line. Patterns are how **exact counts** are shared. A sampled sheet with
few enough scenarios has the true number that match the filters counted in the background
(`src/model/exact.ts`). The scenarios are cut into blocks of at most a million, each block
a pattern; the count here goes through them from the first, and help is asked for from the
last. A block comes back as two numbers. What counts as few enough grows with the help:
10,000,000 scenarios for each core or machine at it, so 70,000,000 with a pool of six.
That is more than an evaluation will visit, because a count is cheap: it goes through the
scenarios lazily (`AmbEngine.scenarios()`), working out only the cells the filters are on
and keeping nothing. A count of more than one block is seconds of work for certain, so
help with it is asked for at once, without the second of watching described below.

Measured on a ten-core laptop (four fast cores) with `node probes/share-run.mjs --count`:
8.4 million scenarios take 13 s counted alone and 3.2 s with the page's pool or through
Tasks; nine dice (10 million) take 3 to 4 s; ten dice (60 million) take 18 s.

A count that took real work is **kept in the document** (`answers`, see
`src/model/answers.ts`), so that asking the same thing of the same sheet again, on any
machine, takes no counting. Only answers are kept, never scenarios: two numbers under a
short name, at most sixteen of them, and all of them replaced when the sheet's cells
change.

The evaluation on your own machine goes on exactly as before and is never held up.
Pieces only add to it (`src/model/share.ts`):

- A piece is asked for only when it is worth carrying. After a second of watching its own
  progress, the page asks for pieces only if one would take it at least 400 ms to work
  out itself. Plain sampling never gets there on any sheet we have tried: a scenario costs
  a few microseconds to compute and more than that to pack, send and unpack. So in
  practice it is the *search* for rare scenarios that is shared.
- A piece of a search is a whole search with a small population (250 instead of 2,000),
  which homes in about eight times sooner. Several of these run side by side, one per
  worker, each from its own seed and needing nothing from the others. What they find is
  shown as it arrives ("1,960 found by others sharing"), and their estimates of how rare matching
  is are averaged until the full search here has its own.
- Pieces are named by what they are, so several people asking for the same piece of the
  same sheet have it worked out once.
- Whoever did a piece is asked for the next the moment it is back.
- A block of a count is asked for from the far end of the list, so that it is not the one
  being counted here. If the count here gets to a block that is still out, it counts it
  anyway, and whichever answer comes first is used.
- When the sheet or its filters change, the pieces of the old question are stopped, even
  the ones being worked on, and pieces of the new one are asked for. When the page simply
  has enough, pieces still waiting are cancelled and the ones under way are left for
  whoever else wanted them.
- What is credited to others is what another machine did. This browser lends itself to the
  queue too, and is the pool its own pieces are asked nearest to, so it often does them
  itself: those are credited to this computer's cores, like the page's own pool's.

The Tasks package's pages (its tray popover, the queue's page) show what a shared sheet's
work is, as it goes on. The queue says which sheet it is for (`for`, given when it is made,
and told once to a queue made before that), so it is named by the sheet as the sheet is
called now. Each piece's task has a title saying what it does, without the sheet's name:
"Search for 2,000 scenarios where Straight flush? is true (island 1)", "Count scenarios
839,809–1,679,616 where High? is true", "Draw 8,333 scenarios at random (lot 3)" (see
`src/model/piece-words.ts`). And a piece says how far along it is as it goes: "Checked
410,000 of 839,808 scenarios", "Found 340 of 2,000 matching scenarios", or, while a
search is still finding its way, "Homing in on matches: step 12, 0.31 away", with no
fraction, since how many steps that takes can't be known. All of this is only used where
the Tasks package installed has it: an older one shares as before, and is told only how far
along a piece is, as a fraction (or, with none, the sentence), which is what it can show.

Some of the examples ask about something rare, to try this with: **Ten dice** (a total of
54 or more), **Poker hands** (a straight flush), **Will the money last?** (broke by 80 on
the 4% rule), **Kitchen renovation** (a third over budget) and **Sudoku** (below). Each
opens with its filter already on, so that the first thing seen is the search at work;
"Clear" at the top of the filters shows the sheet without it. `probes/share-run.mjs` runs the whole thing in a
throwaway Chrome with the built Tasks package, alone and then shared, and prints the times.
One browser's pool stands in for several people there.

Two things the search wants from a sheet, which the poker example shows. A filter on a
true/false cell can only be climbed towards if the formula says how far off a scenario is
(see the margins above), and `AND(straight, flush)` says little: a hand one card from a
straight flush and a hand four cards from one are both just "no". The example has a cell
that counts how far a hand is from a straight flush, and asks whether that is 0. With it
the estimate lands within a factor of two of the true 1 in 64,974; with the `AND` it
ranged from 1 in 30,000 to 1 in 1,000,000 over five runs.

The **Sudoku** example takes this as far as it goes: a full-size puzzle, where one way
of filling it in out of 2.4 × 10^23 is right. It is written to suit the search. Each row
is a `permutation` of the digits it lacks, so rows are right from the start and a move
of the search swaps two squares of a row. And the columns and boxes say how far off they
are: `9 - COUNTUNIQUE(A3:A11)` is the number of digits a column still lacks (`UNIQUE`
would only say that it lacks some). The filter on "Solved?" then finds the solution in
about 7 seconds with six other cores at it, and in about 40 without them (one run each,
on a ten-core laptop). The searches that the cores do are small (250 scenarios each),
and about one in three of those gets stuck a digit or two short and gives up, which is
why several of them at once is what makes it quick. The estimate of how rare a solution
is came out at 1 in 2.8 × 10^23 from the one big search, and between 1 in 4 × 10^22 and
1 in 6 × 10^22 from the small ones.

This works for a puzzle of the easy kind, and it is not how to solve a sudoku. The
search only ever moves downhill or sideways, and a hard puzzle has many fillings that are
nearly right and nowhere near the answer: on two hard ones (a 17-clue puzzle and "AI
Escargot") it got to within a digit or two after 100 seconds, from four million tries,
and gave up there. A solver that reasons about which digits a square can still hold does
any of them in milliseconds.

## What changed from the original

- A cell's values are its *distinct* values across scenarios, with counts (or, when
  sampling, shares). The original listed one value per combination of upstream choices.
- A cell with more than 25 distinct values is summarized (min … max, average) instead of
  listed, and is filtered with a range slider. (25 is amb-engine's limit for histograms.)
- Filters are saved in the document (as `filters`), so they survive a reload and are
  shared: everyone looking at the sheet sees it narrowed down the same way. (In the
  original they were local to a view and lost on reload.) Hovering over a chart or table
  still only previews a filter for you.
- Rows and columns are inserted and deleted from a right-click menu (on a cell, or on a
  row or column header; it acts on the selected rows/columns). Unlike the original, this
  rewrites the formulas that refer to cells that moved (`src/lang/rewrite.ts`): `B7`
  becomes `B8`, `SUM(B3:B5)` grows or shrinks, and a reference to something deleted
  becomes `#REF!`. A sheet has at most 26 columns (they are named by a single letter), so
  inserting a column into a full sheet needs its last column to be empty.
- Copying a formula to another cell moves its references along with it, as in other
  spreadsheets: `=B6 * 2` pasted one row down reads `=B7 * 2`. A `$` pins a column or a
  row (`$B$6`, `B$6`, `$B6`). This applies to paste (of something copied from the same
  sheet; cut and paste moves cells unchanged), to Fill down (Cmd/Ctrl+D) and Fill right
  (in the right-click menu), and to dragging the small square at the corner of the
  selection. A copy doesn't keep the original's name. See `moveRefs` in
  `src/lang/rewrite.ts`. (The original pasted formula text unchanged.)
- Undo and redo (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z or Ctrl+Y, and buttons in the formula bar)
  cover cell changes and inserting/deleting rows and columns. The history is local: your
  own changes in this session (`src/model/history.ts`). Undoing a change to a cell leaves
  it alone if someone else has changed it since.
- The line chart viewer draws one line per combination of the choices a range-valued cell
  depends on; with continuous inputs it draws a sample of 150 lines.

## On a web page, without Patchwork

Patchwork is where Ambsheets lives, and the plugin is the real thing. `standalone/` is the
same sheet on a web page of its own, for people who don't have Patchwork. `pnpm build:site`
builds it into `static-dist/`, a folder that any static file server can serve, from any
path. (The folder is listed in `.pushworkignore`: `pnpm sync` publishes the plugin, never
the page.)

It is one source with two builds, not two programs. Both show a sheet with
`src/mount.tsx`, on an Automerge document, and all of `src/` is common to them. What a
sheet needs from its surroundings besides the document is named in one place,
`src/host.ts`, and each build supplies it: `src/tool.tsx` for Patchwork,
`standalone/main.tsx` for the page. Nothing else in `src/` asks where it is running. And
nothing in `standalone/` can be reached from `src/index.ts`, so the plugin carries none of
it.

What the page does in Patchwork's place:

- **It keeps the documents** (`standalone/library.ts`). Sheets are Automerge documents in
  the browser's IndexedDB, with a list of them ("Your sheets"), and New, Duplicate and
  Delete. Nothing is sent anywhere: there is no server. Two tabs of the same browser keep
  each other up to date. The Sheets button at the top puts the list (and the examples
  under it) away and brings it back.
- **Every sheet has an address**: the page's, then `#` and the sheet's id. `#example=poker-hands`
  (an example's name, in lower case with dashes) opens that example, as a sheet of your
  own. A first visit opens the first example.
- **A sheet is passed on as a link or as a file.** *Copy link* puts a snapshot of the sheet
  (its cells, filters and settings: `standalone/snapshot.ts`) after the `#` of a link, where
  it never reaches the server; the examples come to between 200 and 1,700 characters.
  Opening the link makes a sheet of the receiver's own. *Download* saves the document
  itself, with its history and under its own id. Opened in a browser that already has that
  sheet, the file is merged into it, so a sheet can go back and forth between two people
  who both change it.
- **Help with the work comes from the machine's other cores, and from nowhere else.**
  The page has no Tasks package, so its host supplies only the pool of workers
  (`src/ui/pool.ts`), which is the same one the Patchwork tool uses until a sheet's work
  is shared with other people. The pool is the machine's cores less two, and six at most
  (so none at all on a two-core machine, where the sheet is simply worked out alone).
  `src/model/share.ts` decides when a piece is worth asking for, exactly as in Patchwork,
  so it is the search for rare scenarios, and the exact count of them, that gain. With six
  workers on a ten-core laptop that was busy with other things, from the start of the
  search to 20,000 matching scenarios (`?cores=0` before the `#` turns the pool off, to
  compare; alone is one run, with the pool two or three):

  | Example | Alone | With the pool |
  |---|---|---|
  | Poker hands (a straight flush) | 9.7 s | 3.3 to 3.4 s |
  | Will the money last? (broke by 80) | 11.2 s | 5.0 to 5.7 s |
  | Kitchen renovation (a third over budget) | 9.1 s | 4.2 to 7.4 s |

  Nothing leaves the machine, so there is no switch for it.

There is no live collaboration: two people don't see each other type. That needs a sync
server, which is a websocket adapter added to the `Repo` in `standalone/main.tsx` and a
decision about whose server it is.

On a screen as narrow as a phone's, the sheet's three columns are stacked (the end of
`src/ui/styles.css`, so this holds in Patchwork too) and the list of sheets is a drawer
that the Sheets button opens. It is for looking and filtering more than for typing formulas.

## Development

```sh
pnpm install
pnpm test        # the language and the evaluation model (vitest, no DOM)
pnpm dev         # the tool on an in-memory Automerge doc; add ?example=0..9 to the URL
                 # (4 to 8 have a rare true/false cell to filter on)
pnpm build       # dist/index.js + lazy chunks
pnpm dev:site    # the web page (standalone/), with sheets kept in the browser
pnpm build:site  # the web page, built into static-dist/
pnpm sync        # build, then pushwork sync
```

`dev/dist-check.html` smoke-tests the built bundle the way Patchwork loads it (add
`?noworker` to check that it carries on when a worker can't be started).

`src/engine/` is a working copy of amb-engine with conditioned sampling added (see the README
next to it).
