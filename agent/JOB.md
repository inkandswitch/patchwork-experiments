# The job

A job's transcript mixes working out what is wanted, passing on what is known
and steering. What that settles — what the job is for, what it must meet,
what it rests on and what was decided — is kept in a document of its own, the
job's sheet, so the work is measured against it and not against the last
thing said. The sheet is a datatype of another package: the assumptions
register (`assumptions/README.md`) is the one built for it. This package knows
it only through its interface (INTERFACES.md), so any datatype can be one.

Three things here make that work, each general:

| | |
|---|---|
| the subject's standing view | a session is shown what its subject stands for, and what changes in it |
| delegation | a fresh session, run to completion inside a burst, answering in a shape it was given |
| a session as a source | what people said in a session, as a document another can quote |

## The subject's standing view

A datatype's interface may declare `pin: { method, args }`: one of its read
methods, called with those arguments, that says in a few kilobytes what a
document of its kind stands for (`kernel/standing.js`). The register's says
the job's purpose, its requirements with where each came from and one word for
its outcome, its decisions, and its questions for the person.

Before each request the loop is making anyway, the session's subject's view is
read; if it differs from the last one shown, it is shown in the transcript as
an `event` from `standing` in a user turn: the whole view the first time or for
a new subject, after that only its lines removed and added. The block keeps
the whole text (`standing: { url, full }`) to diff the next against; the
model is sent only its `text`. So the system prompt never changes with the
job, and the prompt cache holds; the model has what was agreed in view, and
sees what a person changed in it. A research step is never shown one.

A session about nothing takes, as its subject, the first document it makes
whose interface pins a view. A person makes a document the subject by opening
the agent from it; the pop-out shows the subject beside the transcript.

## Delegation

`ctx.delegate(specs)` (`kernel/delegate.js`), on every tool of a burst of a
full session that is not itself a delegate:

    [{ title, task, role?, tools?, answer?, about?, attach?, budget?, subject? }] → [{ session, answer, text, error, cost }]

Each spec is a child session, made in one change through the real repo:
`delegation: { parent, role, schema, about, answer, at }`; the parent's provider,
model, params and grants; its own budget (by role: a judge $1, a delegate $2);
`tools.where: "worker"`, never `ask_user` or `delegate`, and when `tools` is
given only those and `delegation_answer`, whose input schema is `answer`; the
parent's folder for what it makes; not filed in the session folder itself.
`attach` adds documents to its first message.

The children run at once, each as a nested burst of the same task run
(`kernel/burst.js` `delegateFor`): the parent's loop signal, its options, its
own-change hashes counted as the parent's. A child's spend is added to the
parent's `usage.delegated`, which the parent's budget counts. One left with
work it cannot do here, or cut off when the parent's run ends, is stopped
(`halted`), so nothing runs it later, and its result says why. A research
step's context never has `ctx.delegate`, and a delegate's has none (depth
one). Any tool of such a session may call it, a package's too: exposed, to be
narrowed with the rest of a package's reach by the isolation work.

The `delegate` tool hands up to four subtasks out at once and waits for what
each said. `delegation.answer` is written only by the runtime (sessions are
`KERNEL_TYPES`), so whoever reads a child later can trust what it answered.

## Judging

The register judges its qualitative requirements this way
(`assumptions_judge`): it builds a judge's task from the register alone —
never the calling conversation — and asks `ctx.delegate` for one child with
read tools only and an answer schema of verdicts. It records each verdict with
the judge's session, what was read and the words judged; its check counts an
agent's verdict only once it finds, in an agent session that judged
(`delegation.role`), that verdict in its `answer`, given about this register and
these words (`delegation.about`); a verdict whose words have since changed is
stale. A session
cannot mark its own work met through any tool's write to a session, because
none can write one. A tool can still write the register itself — a
judgement claiming to be a person's, say — which only protected paths in the
register, part of the isolation work, would close.

## A session as a source

The agent session datatype's `asSource(doc, "txt")` is the words people said
in it: each user turn's text, a paragraph each; never the agent's replies,
results, events or notices; nothing for a workflow step or a delegate, whose
user turns are another session's (`session/datatype.js` `personText`). Every
full session's prompt names its own URL (`assembly/prompt.js`
`conversationSection`), so a requirement can cite the person's exact words in
it, and the register checks the quote as it checks any other. In a worker,
where there is no importmap, the runner hands the datatype registry to tools
as `ctx.datatypes`.
