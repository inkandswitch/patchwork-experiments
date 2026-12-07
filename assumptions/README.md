# Assumptions

The job's sheet: what a job must meet and what it rests on. A register holds
the job's **purpose** (a paragraph: what, why, non-goals); its
**requirements**, quoted from the person's words — checked by the register
when they are quantitative, judged when they are not; its **decisions**; its
**questions for the person**; and every number its models compute with: cell
data, material properties, loads, limits, design choices, and the models' own
outputs. Every value is either a claim on a quoted source, an estimate with
its reasoning, an unknown, a decision, or computed — by a formula in the
register or by a model that records its inputs. The register says how far to
trust each result, and never blocks on uncertainty: real engineering rests on
approximations, guesses and unknowns, and the job is to show them.

Built after a review of the agent's marine-battery runs with a domain expert.
In those runs a safety case estimated vent gas from an H₂ fraction "from
memory"; a report and its notebook disagreed on a short-circuit voltage; a
"single source of truth" JSON carried values with no sources; and an audit of
one report against its sources (Run 5) found twelve discrepancies. Those twelve
are this package's acceptance test (`src/run5.test.js`).

## What's in the package

| plugin | id | what |
|---|---|---|
| datatype | `assumptions` | the register document; `asSource(doc, ext, { for })` gives the export for "py", "scad" or "json", without what the asking document writes |
| tool | `assumptions` | the view: the purpose, Needs attention, Entries, Requirements, Structure, and the entry panel |
| skill (interface) | `assumptions-register` | the datatype's interface: the manual (how to run a job from its register) and seven methods, offered to the agent as the tools below and to people in the Interface panel; its `pin` is the standing view |
| method | `assumptions_create` | start a job: make its register with its purpose, filed in and scoped to a task folder (`create`) |
| method | `assumptions_read` | purpose, summary, judgements to answer, problems, figure lines and cite strings; `view: "standing"` gives the standing view (`read`) |
| method | `assumptions_set` | add or change entries, set the purpose, answer judgements, record a person's verdicts (`change`) |
| method | `assumptions_check` | the before-you-finish call: scan the folder, verify judges' verdicts, and list everything to act on (`do`) |
| method | `assumptions_judge` | judge the requirements no check decides, by a fresh judge session through `ctx.delegate` (`do`) |
| method | `assumptions_where` | where one entry is used, in the register and the folder (`do`) |
| method | `assumptions_export` | JSON / Python / OpenSCAD `id = value` file for models to read (`do`) |

## The document

```
title, scope        scope = the task folder the entries serve
purpose             the job in a paragraph
entries: { [id]: Entry }
scan:    the last where-used scan, with each document's heads (where.js)

Entry, as written:  label, unit, note, kind (fact | decision | requirement | result),
                    basis and its field: claims (+ pick) | estimate | unknown | choice |
                    formula | model | check (+ appliesIf), about, use, judgements
Entry, written back by the register:
                    value, support, derived, confidence, outcome, stale, broken
```

An unknown with `ask: "person"` is a question only the person can answer
(`settle` holds the question); any other unknown is a research gap. A verdict
is a judgement with `on: null` and `verdict` met | unmet | unclear, with
`reads` (the entries' values and the documents' code it relied on) and, for
a judge's, `verified`. `register.js` documents every field. Ids are identifiers with at least one
underscore (`cell_vent_gas_L_per_Ah`), grouped by their first segment; the same
token appears in Python, OpenSCAD, JSON and prose, so where-used is a whole-word
search. Bounds export as `id_min` / `id_max`, so two ids that would export the
same name are refused.

## How it decides

- **A value comes from exactly one basis.** There is no free-standing value: a
  cited fact takes its value from its picked claim, a result from its formula.
- **Claims are read against their quotes.** The quote must be in the kept
  source, every stated number must be in the quote, and the quote's qualifier
  wins: "≤0.25" is an upper bound, never a nominal (`quote.js`).
- **Values are a nominal plus bounds**, either optional. A bare nominal has an
  *unstated* spread. Formulas are evaluated on nominals and on intervals;
  interval arithmetic is sound, so a check that holds over bounds holds
  everywhere (`formula.js`). A requirement holds, fails, depends or is n/a, and
  when it depends the register names the leaf that would settle it.
- **Support is computed, never approved** (`support.js`): corroborated,
  supported, weak or none, from the claims' kinds, verification and origins.
  A person adds claims or judgements; a judgement that disagrees makes the
  value conflicting until it's resolved, and the agent answers it. A result's
  support is its weakest leaf, and its confidence says what makes it wide.
- **Results are stored as computed** with what they were computed from, in the
  same change as the edit, so a consumer can read them without this package and
  tell when one is out of date (`consistency.js`, self-contained). The view
  checks and repairs stored results when it loads. Results are shown to the
  precision a hand calculation keeps: decimal places through sums, significant
  figures through products.
- **Version control is Automerge's.** History is the document's own: every
  change carries the why as its message, and the agent's changes name its
  session. Model results keep the heads they read the register at, with each
  value read; judgements and scans record heads. What-ifs are Patchwork drafts.
- **Models read the register live.** A notebook (the `jupyter-linked`
  package) or an OpenSCAD model that links the register asks its datatype for
  `asSource(doc, "py" | "scad" | "json", { for: its own URL })` and gets the
  export as the register is now, so nothing is pasted, without what that model
  writes: its results and every formula and check computed from them (its
  *write set*). So an import never reads its own writes, and an included
  `id = value` can't shadow the model's own assignment.
- **A model result is judged by what its run read, not by the register's
  version.** Its *read set* is what the run read of the register, per entry,
  with the value read: from a linked notebook's run record (`model.reads`:
  an import or the json view's root reads the whole export, a path reads
  one entry), else the inputs the result declares. It is stale exactly when a
  value it read is now different beyond the model's tolerance, or the code of
  a document it read changed. A write anywhere else — the model's own
  results, a note, another entry — can't make it stale. Comparing values is
  the whole test: a value at the heads it was read at that differs from the
  value now means that path changed in between, so Automerge's `diffPath`
  over it is non-empty whenever the register says stale, and a value moved
  away and back again is not stale. The values are kept with the read, so
  judging a run needs no history: one read at heads the register no longer
  has (a shallow copy) is judged the same way.
- **A run that reads what it writes is a cycle.** When a result's read set
  meets its write set (a raw read of its own result, or a declared input
  computed from it), the check reports CYCLE and never counts that read as a
  reason to re-run. An input that is a result of the same run was given by
  it, not read: it can't close a cycle, and the result is stale if it moves.
- **A check writes only what changes a value or a verdict.** A run read again
  with the same result, values read and code is the run already recorded,
  and a document whose heads, run times or run fingerprint moved with nothing
  else new is the document already scanned: neither writes. So a model that
  re-renders on every change to the register and the register's check on
  every change to the model go quiet after one round.
- **Requirements cite the person.** A requirement's claim may cite the agent
  session the person said it in, quoting their words. A source's text is what
  its datatype gives as `asSource(doc, "txt")` when the plugin registry has
  one (an agent session gives the person's words), else its readable fields
  (`registry.js`), so those quotes are checked like any other. What the
  agent inferred is an estimate.
- **Requirements no check decides are judged** (`judged.js`). A requirement
  with no check whose value is words takes its outcome from the latest
  verdict that counts: met, unmet or unclear, else unjudged, stale or
  unverified. A person's verdict counts as given; an agent's counts only when
  the check finds it in an agent session that judged — `delegation.role:
  "judge"`, asked about this register and these words of the requirement
  (`delegation.about`), its answer holding the verdict — all written by the
  agent runtime, which no tool can write, so no session can mark its own
  work met through a session. (A tool that writes the register itself can
  still forge a person's verdict: closing that is the isolation work's.)
  `assumptions_set` refuses verdicts from anyone but a person;
  `assumptions_judge` builds one judge's task from the register alone
  (purpose, requirements with their words, the evidence, images named for it
  to read) and records what it answers with the words it judged. A verdict
  is stale exactly when something it read moved: the requirement's words, an
  entry's value, or the code of a document it read, as the scan sees it —
  the same rule as a model's read set. Only documents with code are
  recorded, so a verdict never goes stale on a write to a session or a
  register.
- **The standing view is the job at a glance**: title, purpose,
  requirements (where each comes from, one outcome word), decisions and
  questions for the person, at most 4 kB. It holds no times, heads or values
  of facts or results, entries in id order, so it changes only when the job
  does; the agent is shown it whenever it changes, as a diff.
- **Use is intended against observed**: model, reference or unused, against
  what the scan sees. Five of the nine combinations are flagged; an entry kept
  unused says why (`uses.js`). Prose that cites an id without its number is
  flagged (`prose.js`), and the register's cite string passes by construction.

## Presentation

One content model, two renderings (`text.js`): each entry becomes ordered parts
(id, value with its qualifier, bounds, status, evidence, judgements, uses,
flags, cite), joined into a figure line for the agent and rendered as table
cells for people, and a test asserts they read the same. Output for the agent
is bounded: an unfiltered read is a summary, the judgements and problems, and
one line per group. In the view, colour appears only where something needs a
person; evidence is a glyph's fill (● corroborated, ◐ supported, ○ weak,
◌ none, ◆ chosen), always with its word. The purpose sits at the top of the
view and a person edits it there; Needs attention starts with the questions
for the person, each answered as a decision or an estimate; the Requirements
lens lists the judged requirements after the checks, with who judged each
and why, and Met / Unmet / Unclear for a person to judge.

## Not yet

- **Prose drift direction.** The scan records heads, but doesn't yet say
  whether the value or the line moved since they last agreed.
- **No solver for coupled loops.** A loop through several models' results is
  settled by rerunning them until nothing is stale; a loop within one model
  is a CYCLE, reported and left to a person or the agent.
- **Point-of-use hints** (register values beside ids in the markdown and code
  editors) are a later slice.
- **Unit algebra.** Ids carry their unit; a claim's factor is explicit.

## Tests

`pnpm test`. The same files run in Patchwork through the agent's
`package_test`, in a page, or in a worker for all but the two that declare
`// @vitest-environment happy-dom` (view and morph). So tests import nothing
from `node:`, and read package files with `fetch(new URL(…, import.meta.url))`
(`vitest.setup.js` lets Node's `fetch` read them). Each invariant is pinned
over a finite space of cases:

- **values.test.js**: figure reading, the qualifier surviving a render, the
  cite string passing the prose check (and failing without its qualifier).
- **formula.test.js**: interval soundness for every operator over every
  interval shape; checks never say holds where a point fails.
- **register.test.js**: cycles over all 4096 graphs on 4 nodes; pick rules;
  support over every combination of up to two claims and a judgement;
  staleness with tolerance; stored results, consistency and repair.
- **reads.test.js**: a run is stale exactly when a value it read moved
  beyond its tolerance, over every combination of what it read, what was
  written after, how, a note edited, the history kept or gone, and a run
  record or declared inputs (2048 cases), checked against `diffPath`; cycles
  are exactly reads of the write set, and the write set is what an export
  leaves out (over every formula graph on a model and three formulas); a
  check writes only for a new result, value read or code (every combination
  of seven moves) and saves a scan only for what a document says (every
  combination of twelve); a model that writes on every register change and
  the register's check go quiet.
- **judged.test.js**: which requirements are judged (every kind × basis ×
  value shape); a verdict is stale exactly when something it read moved (288
  combinations of what moved, the document's state and the scan's age); the
  outcome is the latest verdict that counts (every sequence of up to three
  verdicts of four kinds); an agent's verdict is verified exactly when its
  session is a judge's whose answer holds it (every session shape × what was
  recorded before).
- **job.test.js**: the purpose; questions for the person; the person's words
  read through a session's datatype (a fake registry); verdicts refused from
  an agent and recorded from a person; the standing view's exact text, its
  stillness under every combination of seven writes it doesn't show, its
  change with each thing it shows, and its bound; assumptions_judge without
  `ctx.delegate`, and with a fake one: the task, the reads, verification by
  the check, staleness when the judged code moves.
- **agent-tools.test.js**: the tools against an in-memory repo — refusals,
  model inputs, change messages, people's marks, incremental scans, exports.
- **run5.test.js**: Run 5's discrepancies, the presentation rules, and bounded output.
- **view.test.js**: rows read as figure lines, no meaning by colour alone,
  the requirements scale, navigation, keyboard, judgements and claims, repair;
  the purpose edited in place, questions for the person answered, judged
  requirements judged by a person.
