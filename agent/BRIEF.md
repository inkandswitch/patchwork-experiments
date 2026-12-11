# Briefs

A brief is what a job is for, kept apart from the conversation about it. A
session's transcript mixes three things: working out what is wanted, passing
on what is known, and steering. The brief holds what that settles — the
problem, the goals and how each will be judged, the constraints, the decisions,
what has been found out and the open questions — so the work can be measured against it, not against
the last thing said.

`workflow/brief.js` is the model, as functions over the brief as plain data.
`workflow/brief-interface.js` is the brief's interface (INTERFACES.md): what
anyone does to one. `ui/brief-view.js` shows it.

## Three roles

| | |
|---|---|
| the **lead** | the session a brief is discussed in (`session.brief`). It talks with the person, records findings, proposes changes to the brief, and sends goals out to be pursued. It does no work on the job itself: it is offered only tools that read, the brief's, the workflow's and asking the person (*The lead's tools*) |
| a **pursuer** | a workflow step that names a goal (`step.goal`). It is handed the problem, its goal, the criteria someone else will judge, the constraints, the decisions and the findings — never the conversation |
| a **checker** | a workflow step the driver adds when a goal's pursuit is done (`step.kind: "check"`). A fresh session, prompted by code from the brief alone, that judges each criterion against what was made and answers with `goal_verdict`. A pursuer never marks its own goal met |

## The brief document

| field | |
|---|---|
| `schemaVersion` | the shape it is in. Nothing writes a brief of another version (`writableBrief`) |
| `title`, `problem` | what the job is and why |
| `sessionUrl` | the lead session |
| `goals` | `[{ id, statement, why, criteria: [{ id, text }], status, version }]`; `status` is `active` or `dropped`; `version` counts changes to the statement and criteria |
| `constraints` | `[{ id, kind, text }]`; `kind` is `constraint` or `non-goal` |
| `decisions` | `[{ id, text, why }]` |
| `questions` | `[{ id, text, answer }]`; `answer` is null while it is open |
| `findings` | `[{ id, text, source }]`: what has been found out, and where from (a web page, a kept source, a document) |
| `frame` | counts changes to the constraints: a verdict judged under other constraints is out of date |
| `proposals` | `[{ id, edits, why, status, by, turnId, at, decidedAt, note }]`: what the lead asked to change; `status` is `open`, `accepted` or `declined`; `turnId`, the person's last turn in the lead session when it was made |
| `log` | `[{ by, at, edits, proposal }]`: every change applied, by a person directly or by accepting a proposal |
| `plans` | the workflow plans pursuing it |
| `evaluations` | `{ [key]: { goal, goalVersion, frame, inputs, verdicts, summary, planUrl, stepId, sessionUrl, at } }`, one per check, keyed `<plan id>/<step id>`; `verdicts` is `[{ criterion, met, evidence }]`, `met` one of `yes`, `no`, `unclear` |

A brief is one of the documents only the runtime writes (`kernel/kernel-repo.js`):
no agent edits it but through its interface. A person edits it in its view or
the Interface panel; an agent writes findings and questions and proposes the
rest; the workflow driver records verdicts.

## Edits

Every change to the brief, whoever makes it, is a list of edits applied by
`applyEdits` and by nothing else, so versions and `frame` cannot be skipped:

| op | fields | |
|---|---|---|
| `problem` | `text` | |
| `add-goal` | `id, statement, why, criteria: [text]` | version 1; each criterion one test, at most 200 characters |
| `revise-goal` | `id, statement?, why?, criteria?` | a new version when the statement or criteria change; criteria given are the whole list |
| `drop-goal` | `id` | |
| `add` | `kind, id, text, why?, source?` | `kind`: `constraint`, `non-goal`, `decision`, `question`, `finding`; a constraint or non-goal moves `frame` |
| `revise` | `id, text, why?` | likewise |
| `answer` | `id, text` | answers a question |
| `remove` | `id` | a constraint, non-goal, decision, question or finding |

`editErrors(brief, edits)` says why a list cannot apply, and a list applies
whole or not at all. Ids are the plan's: letters, digits, `-` and `_`, unique
across the brief. Criteria get ids `<goal>.<n>`, kept by their text across a
revision so a verdict still names the criterion it judged.

## Who writes what

`brief_change` takes a list of edits, checked whole. A person's apply. An
agent's are split by `agentEdits`: findings and questions (added, revised,
removed) apply at once; every other edit is proposed, one proposal per item it
touches — the problem, a goal, a constraint, non-goal or decision — so each is
accepted or declined on its own. Either all of it is written or, with the
errors saying why, none of it.

## Proposals

A proposal changes nothing until decided. A person accepts or declines it in
the view or with `accept` / `decline` (a person's only), whole; accepting applies its edits, checked again
against the brief as it now stands, and a proposal that no longer applies says
why and stays open. A proposal is decided once (`decideProposal`); two people
deciding at once in a crossing may both apply it, and `applyEdits` of the same
edits twice is refused by the ids it adds, or changes nothing.

## Goal state is derived

Only `status` and the evaluations are stored. `goalStates(brief, plans)` works
out each goal's state from the brief and its plans:

| state | |
|---|---|
| `dropped` | |
| `open` | nothing has pursued it |
| `pursuing` | a step pursuing it is pending or running |
| `failed` | a step pursuing it failed, and nothing has replaced it |
| `checking` | its pursuit is done and a check is pending or running |
| `met` | the latest check, of its current version, under the current frame, of the pursuit as it now stands, found every criterion met |
| `unmet` | that check found a criterion not met or unclear |
| `unchecked` | its pursuit is done and nothing has checked it, or the last check failed |
| `stale` | the latest check was of an earlier version of the goal, another frame, or a pursuit that has changed since |

## Checks

`decide` (WORKFLOW.md, *The driver*) adds a check step for a goal of the plan's
brief when every step pursuing it in that plan is done and no check of that
plan already judged this exact pursuit — the steps and their versions, the
goal's version and the frame (`checkNeeded`). A failed check is not retried on
its own. So each distinct thing to judge is checked at most once
automatically, and a check is only added by a step finishing or the brief
changing: there is no loop. A person (the goal's *Check again*) or the lead
(`brief_check`) asks for one more by hand.

A check step is `check-<goal>-<n>`, `deep`, on a worker, after the goal's
pursuing steps, not counted toward the plan's step limit. It is added on one
tick and started on a later one; two pages adding the same one in a crossing
leave two steps of one id, and the next tick keeps the first and drops the
rest (`dropDuplicates`); a burst on a dropped one ends at `not-the-step`, as
the plan names the first.

Its session is told it is a check (`session.workflow.check = { goal,
criteria }`), which offers it `goal_verdict` and nothing else extra. Its
prompt (`checkPrompt`) holds the problem, the goal, its criteria by id, the
constraints and non-goals — not the findings: it judges from the work — the documents the pursuing steps made or named, and
their results marked as claims to check, not evidence. When the step finishes,
the driver reads its last `goal_verdict` call and records the evaluation in
the brief, set only if unset; a check that ends without one is recorded with
every criterion `unclear`.

## The interface

| method | kind | |
|---|---|---|
| `brief_create` | create | make a brief; from an agent, its conversation leads it |
| `brief_lead` | do, an agent's | lead an existing brief from this conversation, taking it over from another |
| `brief_read` | read | the brief as it stands, with each goal's state and latest verdicts |
| `brief_change` | change | edits, with why (*Who writes what*) |
| `accept`, `decline` | change, a person's | decide a proposal |
| `brief_check` | do | check a goal again now |

`url` defaults to the brief the conversation leads, else its subject. Leading
(`ctx.briefs.lead`) makes the brief the session's subject, turns Workflows
on, and writes a watch on the brief's proposals that wakes the lead when a
person accepts or declines one (`session.watches.brief`); *Discuss* writes the
same (`startLead`). Steps take goals through `workflow_create` and
`workflow_change`.

A lead session (`session.brief`) is offered only tools whose `risk` is `read` or
`self`, those that need `briefs` or `workflows`, and the `web` group. It reads
and asks; the work goes to steps.

A brief's text is in the lead's system prompt on every run (`briefSection`),
so it always works from the brief as it stands, including what the person
accepted or edited since it last spoke.

A person reaches all of it in the view: edit any part, accept or decline
proposals, *Check again*, and *Discuss*, which opens the lead session or makes
one.
