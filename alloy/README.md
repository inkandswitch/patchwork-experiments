# Alloy

Alloy models and concept specifications for Patchwork, checked in the
browser. One document holds plain Alloy and Daniel Jackson-style
`concept`s side by side. Every `run` and `check` runs offline, in a worker,
with no Java and no server.

![A principle that forgets unvote, and the counterexample trace that shows why](docs/counterexample-trace.png)

## What is here

- **`src/lang/`**: the parser for an Alloy subset plus `concept` paragraphs
  (`parser.ts`), name resolution (`resolve.ts`), and a printer back to
  Alloy text (`print.ts`).
- **`src/concept/elaborate.ts`**: a concept becomes ordinary Alloy. That
  means an ordered state sig, a field per state component and per action
  (recording each firing), a pred per action and per guard, a trace fact,
  and an assertion and check per principle and invariant. The file's
  header comment gives the exact reading of `after … then … until …`. The
  view's *Generated Alloy* tab shows the result. It is meant to be valid
  Alloy 6 text, but so far only this package's parser has read it back:
  it has not yet been run through the Alloy Analyzer.
- **`src/engine/`**: the solver, after Kodkod. It bounds every relation by
  the command's scope (`translate.ts`) and builds a hash-consed AND/NOT
  circuit (`circuit.ts`). Tseitin turns that into CNF for a small CDCL SAT
  solver (`sat.ts`). Lex-leader symmetry breaking means the instances found
  are mostly not isomorphic to each other. `session.ts` gives the next
  instance by blocking the last one, and evaluates expressions in the
  current instance.
- **`src/tool.tsx`, `src/ui/`**: the view. CodeMirror on `source`, with
  errors marked where they are. Beside it: the commands, grouped by concept
  and named by their principles; the verdict; the instance as a graph
  (projected over a concept's states, with a stepper naming each action),
  as a trace, and as text; and an evaluator. A quick result re-runs as you
  type.
- **`src/run-all.ts`, `src/run-all-task.ts`, `src/results.ts`**: Run all.
  It is work for the task system (the Tasks package's `doWork`, under a
  key naming the document and a hash of its text). One of your machines
  runs every command, it goes on when the page closes, and two pages
  asking get one run. Each verdict is written into the document as it is
  found (`results`, by command key), stamped with the hash of the text it
  is for. Every tab and device shows the same marks, and a verdict for
  earlier text shows faintly, as stale. Without the Tasks package, Run all
  solves in a second worker of the page and keeps the verdicts the same
  way. A command you click is solved in the view's own worker, since you
  explore its instance there (Next, the evaluator), and its verdict is
  kept too.
- **`src/agent.ts`, `src/report.ts`**: the `run` method of the package's
  datatype interface, which an agent calls as `alloy_run` (and a person from
  the Interface panel). It runs every command, or one with its instance or
  counterexample as text. `src/SKILL.md` is the interface's manual (the
  `patchwork:skill` with `supportedDatatypes: ["alloy"]` and `methods`): it
  teaches an agent the syntax.

## The document

`{title, source, results}`. `results` maps a command key (its title and
which of that title it is, as in `check Upvote_principle_1#0`) to that
command's latest verdict, `{hash, verb, status, message?, ms, at}`. A
verdict means something only for the text whose hash it carries.

## The concept language

    concept Reservation [User, Resource]
    purpose
      manage efficient use of shared resources
    state
      available: set Resource
      reservations: User -> set Resource
    actions
      reserve (u: User, r: Resource)
        when r in available
        reservations += u -> r
        available -= r
      cancel (u: User, r: Resource)
        when r in u.reservations
        reservations -= u -> r
        available += r
      use (u: User, r: Resource)
        when r in u.reservations
    principle
      after reserve(u, r) then can use(u, r) until cancel(u, r)
    invariant
      no available & User.reservations

`purpose` is free text. `state` is Alloy field declarations, and every
component starts empty. An action has guards (`when`) and updates (`:=`,
`+=`, `-=`); whatever it does not update stays the same. A principle holds
in the state after its `after` actions (on consecutive steps), and with
`until`, in every later state until one of the named actions happens. `can
a(x)` is a's guard, and `_` matches any value. `invariant` is an extension:
each one must hold in every reachable state. `src/SKILL.md` has the details
and the supported Alloy subset.

Synchronizations between concepts (Meng and Jackson, 2025) are not here
yet. Two concepts in one document can still be related by plain Alloy over
their state sigs.

## Limits

Scopes are small (the default is 3, and concept checks use 5 states). Not
supported: `Int` atoms (only `#` and counts), `sum`, sequences, strings,
temporal operators and `var`, other library modules, and higher-order
quantifiers.

## Working on it

    pnpm install
    pnpm test          # parser, solver, relational laws, concepts, the agent's report
    pnpm build
    npx vite build -c probes/harness/vite.config.ts && node probes/view.mjs
                       # the view in headless Chrome; screenshots in probes/shots
