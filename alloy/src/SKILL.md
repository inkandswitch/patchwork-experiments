# Alloy models and concepts

An Alloy document (datatype `alloy`) holds one text field, `source`: an Alloy
model, concept specifications, or both. Every `run` and `check` in it, and
every command a concept generates, runs in the browser with a bounded
solver. Run them with the `alloy_run` tool: give the document's `url` alone
to run every command, or a `command` (its title, as listed) to see its
instance or counterexample, with `evaluate` expressions to ask about it.

The document also keeps each command's latest verdict in `results` (by
command key, e.g. `check Upvote_principle_1#0`), stamped with a hash of
the text it was found for. Run the commands rather than trusting a verdict
for text you have changed since.

A `check` that finds a COUNTEREXAMPLE means the assertion is false within the
scope; "no counterexample within scope" means it holds for every instance up
to that size, not that it is proved. A `run` that finds no instance usually
means the facts contradict each other or the scope is too small.

## Concepts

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

- The type parameters become sigs unless the document declares them.
- `state` declares components as Alloy fields. A set component (`set
  Resource`) or a relation (`User -> set Resource`). All start empty.
- An action takes single values. `when F` is its guard (any number of
  them). `f += e`, `f -= e` and `f := e` set the component's next value;
  components it does not mention stay the same.
- `principle`: `after a(x), b(y) then F until c(x) or d(_)`. Whenever the
  `after` actions happen on consecutive steps, F holds in the next state,
  and with `until`, in every state after that until one of those actions
  happens. `can a(x)` says a's guard holds. `_` is any value. Each
  principle becomes a check.
- `invariant`: formulas that must hold in every reachable state. Each
  becomes a check.
- Each action also gets a run showing it can happen.

A concept named `C` elaborates into `sig CState` (ordered, alias `COrd`,
so `COrd/first`, `s.COrd/next`), with a field per state component and per
action (the arguments it fired with from that state), preds `C_action[s,
s', args]` and `C_can_action[s, args]`, a fact `C_traces`, and assertions
`C_principle_N` and `C_invariant_N`. Plain Alloy in the same document can
use all of these names.

## The Alloy subset

Supported: `sig` (abstract, one/lone/some, extends, `in A + B`), fields with
multiplicities (`one`, `lone`, `some`, `set`, and on arrows `A -> lone B`),
sig facts, `fact`, `pred`, `fun`, `assert`, `run`, `check` with `for N but
M Sig, exactly K Sig`, `expect`, labels (`name: run ...`), `let`,
quantifiers (`all some no lone one`, `disj`), comprehensions, `+ - & ++ .
-> <: :> ~ ^ * []`, `in = != not in`, `#` with integer comparisons and
`+ -` between counts, and `open util/ordering[S] (as X)` with `first last
next prev nexts prevs lt gt lte gte min max`.

Not supported: other library modules, `Int` atoms and arithmetic beyond
counts, `sum`, sequences, strings, Alloy 6 temporal operators and `var`,
higher-order quantifiers, `enum`, `private`, and modules split across files.
