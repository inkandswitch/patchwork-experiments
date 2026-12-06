/**
 * The workflow's interface, as declared (INTERFACES.md): plain data,
 * registered by the package's index.js, so it imports only what loads
 * anywhere. Its code is workflow/workflow-interface.js.
 */

import { TIERS, DEFAULT_STEP_BUDGETS, EDITABLE } from "./constants.js"

export const STEP_SCHEMA = {
  type: "object",
  required: ["id", "title", "prompt", "where", "tier", "why"],
  properties: {
    id: { type: "string", description: "Short and unique in the plan: letters, digits, - and _." },
    title: { type: "string", description: "What the step does, in a few words. Shown in the workflow view." },
    prompt: {
      type: "string",
      description: "Everything the step needs to do its job. It does not see this conversation — only this, the goal, and the results of the steps in `after`.",
    },
    after: { type: "array", items: { type: "string" }, description: "Ids of steps that must finish first. Their results are handed to this one." },
    where: {
      type: "string",
      enum: ["worker", "host"],
      description: "'worker' unless the step needs the page: mounting or driving a view (view_mount, view_interact, view_inspect), screenshots, package_test, doc_create, registry_list or plugin_source. A worker step has every other tool, the tools of installed packages included (an assumptions register's, say) unless a package declares one needs the page. Worker steps run side by side; host steps take turns on the page, one at a time. A worker step whose `tools` or prompt names a tool that needs the page is moved to the page when it starts.",
    },
    tier: {
      type: "string",
      enum: TIERS,
      description: "'deep' for planning, judgement, hard reasoning and checking others' work; 'standard' for most writing and editing; 'fast' for searching, reading and simple mechanical work.",
    },
    why: { type: "string", description: "One line on why this tier and placement. Shown beside the step." },
    budget: {
      type: "number",
      description: `Dollars the step may spend before it stops and waits for you to decide (workflow_change's budget op, workflow_stop). Defaults by tier: ${Object.entries(DEFAULT_STEP_BUDGETS).map(([tier, dollars]) => `${tier} $${dollars}`).join(", ")}. Give a step more when it has more to do; a step going round in circles then wastes only its own.`,
    },
    tools: {
      type: "array",
      items: { type: "string" },
      description: "The tools this step needs by id, e.g. [\"doc_read\", \"assumptions_set\"]. Checked when it starts: a tool no installed package provides fails it at once (\"Not installed: …\"), and a worker step listing a tool that needs the page moves there. The step still gets its whole toolset; this says what it cannot do without.",
    },
    subject: {
      type: "string",
      description: "The step's main document, as its automerge: URL: the report it writes, the model it edits. The step's session is attached to it, so doc_read, doc_edit and doc_watch work on it without a url. Without one, the step passes a url on every call. Not for research steps.",
    },
    goal: {
      type: "string",
      description: "The id of the goal in this conversation's brief that this step pursues, when there is a brief. The step is handed the brief's problem, that goal, its criteria, the constraints and the decisions. When every step pursuing a goal is done, a fresh session checks the goal's criteria against what they made; you do not check it yourself.",
    },
    access: {
      type: "string",
      enum: ["full", "web"],
      description: "'web' for a research step that only needs the web: it gets web_search, web_fetch, http_request (GET and HEAD), source_read, source_list, finding_write and session_recall — and installed packages' tools that declare they work within those limits, such as web_capture from the Web snapshot package — and none of the person's documents, so it fetches without asking. Everything it fetches and every finding it writes is kept, shared with the workflow's other research steps and filed in its Sources folder. It is never handed the result of a step that had the person's documents: write what it needs into its prompt, and no document URLs. Default 'full'.",
    },
  },
}

const EDIT_SCHEMA = {
  type: "object",
  required: ["id"],
  properties: Object.fromEntries([["id", { type: "string", description: "The step to change." }], ...EDITABLE.map((k) => [k, STEP_SCHEMA.properties[k]])]),
}

const OP_SCHEMA = {
  type: "object",
  required: ["op"],
  properties: {
    op: { type: "string", enum: ["add", "edit", "keep", "budget"], description: "add: new steps. edit: steps that have not started. keep: out-of-date steps whose results still stand. budget: give one step more to spend." },
    steps: { type: "array", items: { type: "object" }, description: "add: whole steps (id, title, prompt, where, tier, why, and after, budget, tools, subject, goal, access as needed). edit: per step its id and only the fields that change (after, prompt, title, tier, where, why, budget, tools, subject, goal). keep: not used — give `ids`." },
    ids: { type: "array", items: { type: "string" }, description: "keep: the ids of out-of-date steps whose results still stand." },
    step: { type: "string", description: "budget: the step's id." },
    add: { type: "number", description: "budget: dollars to add to what it may spend." },
    why: { type: "string", description: "budget: what the step has done and what is left; shown beside it and, past the cap, to the person." },
  },
}

export const meta = {
  type: "patchwork:skill",
  id: "running-workflows",
  name: "Workflow",
  description: "A large job broken into steps that other agent sessions carry out — in parallel where they can, in order where one needs another's result — each on its own model, with a budget, watched in the workflow view.",
  supportedDatatypes: ["agent-workflow"],
  toolPrefix: "workflow",
  methods: {
    create: {
      kind: "create",
      where: "host",
      needs: ["workflows"],
      actors: ["agent"],
      title: "Start a workflow",
      description: [
        "Break a large job into steps that other agent sessions carry out — in parallel where they can, in order where one needs another's result — and start it. Read the 'running-workflows' skill first.",
        "",
        "Each step is its own session on its own model: pick each step's `tier` (deep / standard / fast) for what it needs and say `why`. Steps do not see this conversation, so each `prompt` must stand alone. Results of the steps in `after` are handed on automatically.",
        "",
        "It returns at once. You will be woken as steps finish, with their results; extend the plan with workflow_change when results call for more work (one check per finding, say), and bring it all together when it is over. The person can watch it in the workflow view.",
      ].join("\n"),
      args: {
        type: "object",
        required: ["title", "goal", "steps"],
        properties: {
          title: { type: "string", description: "Short name for the workflow." },
          goal: { type: "string", description: "What should the person be able to do, decide or rely on when this succeeds? Every step receives this goal." },
          steps: { type: "array", items: STEP_SCHEMA, description: "The steps. Order matters only as a tiebreak: anything whose `after` is satisfied may start." },
        },
      },
      present: { verb: "orchestrate", detail: "title" },
    },
    status: {
      kind: "read",
      title: "Where it stands",
      description: "Where a workflow stands: every step's state, model tier, session and result so far, its budget, and the requests waiting on you.",
      present: { verb: "check workflow" },
    },
    change: {
      kind: "change",
      where: "host",
      needs: ["workflows"],
      title: "Change the plan",
      description: [
        "Change the plan while it runs, as one list of ops checked whole: all apply or none.",
        "- add: steps — typically one per thing an earlier step found. They may depend on finished steps (and receive their results), on each other, or on a failed or cancelled step, which holds them until it is reopened. A workflow that had finished or was stopped starts again to run them.",
        "- edit: steps that have not started — what they depend on (`after`), their prompt, title, tier, placement, budget, tools or main document. Give only what changes. A reopened step waiting to continue takes `after` only. To change a step that has started, reopen it (workflow_reopen).",
        "- keep: out-of-date steps whose results still stand — something they were built on was reopened and has finished again, and you judged the change does not affect them.",
        "- budget: give one step more to spend, out of the workflow's remaining budget. You may extend within the remainder without asking: look at what the step was doing first and say in `why` what it achieved and what is left. One going round in circles is better stopped or replaced. Past the remainder nothing is extended: the request goes to the person, who is offered Resume, and you are told when they raise the cap.",
      ].join("\n"),
      args: { type: "object", required: ["ops"], properties: { ops: { type: "array", items: OP_SCHEMA, description: "Applied in order, all or none." } } },
      present: { verb: "change workflow" },
    },
    answer: {
      kind: "do",
      needs: ["workflows"],
      actors: ["agent"],
      title: "Answer a step",
      description: "Answer the question a workflow step is asking. Steps work for you, so when the answer follows from the goal or from what you already know, give it. When it is the person's call, ask them (ask_user) and pass on what they say. This cannot grant a step permission to use a tool: only the person can, in the workflow view or the step's session.",
      args: { type: "object", required: ["step", "answer"], properties: { step: { type: "string", description: "The id of the step that asked." }, answer: { type: "string", description: "The answer, as the step will read it." } } },
      present: { verb: "answer step", detail: "step" },
    },
    stop: {
      kind: "do",
      where: "host",
      needs: ["workflows"],
      actors: ["agent"],
      title: "Stop",
      description: "Cancel some steps, or with no `steps` the whole workflow. Running steps are interrupted; their sessions keep what they did. People stop a workflow from its view.",
      args: { type: "object", properties: { steps: { type: "array", items: { type: "string" }, description: "Step ids to cancel. Omit to stop everything." } } },
      present: { verb: "stop" },
    },
    reopen: {
      kind: "do",
      where: "host",
      needs: ["workflows"],
      actors: ["agent"],
      title: "Reopen steps",
      description: [
        "Reopen closed steps: resume one that failed or was cancelled, or send one that finished back to work because something learned since shows its result is wrong or incomplete. Each continues in its own session, from where it was, told your `note` and handed what it depends on as that now stands. Its result replaces the old one when it finishes. A workflow that had finished or was stopped runs again.",
        "",
        "`cascade` decides what happens to the steps built on a reopened one. true: every step that depends on it, directly or further down, and has finished or is running is reopened too — a running one is stopped first. false: they are left as they are, and once the reopened step finishes they are out of date; you are told, and reopen or keep each (workflow_change, op keep). Choose false when you expect the change not to matter to them.",
      ].join("\n"),
      args: {
        type: "object",
        required: ["steps", "note", "cascade"],
        properties: {
          steps: { type: "array", items: { type: "string" }, description: "Ids of the steps to reopen: done, failed or cancelled." },
          note: { type: "string", description: "Why, as the step will read it: what was learned, and what to do about it. For a failed step, what to do differently." },
          cascade: { type: "boolean", description: "Reopen what is built on these steps too (true), or leave it to go out of date and decide each one later (false)." },
        },
      },
      present: { verb: "reopen" },
    },
    decide: {
      kind: "do",
      where: "host",
      needs: ["workflows"],
      actors: ["agent"],
      title: "Decide a step's request",
      description: "Accept or decline what a step asked for with workflow_request: steps to add, steps to reopen, or both. Accepting does exactly what it asks, checked against the plan as it is now; if that no longer fits — an id taken, a step that is running — decline it and do what is right yourself with workflow_change or workflow_reopen. A step can only see its own work, and a research step reads the open web, so weigh the request against the goal before accepting. The workflow does not finish while a request is open.",
      args: {
        type: "object",
        required: ["request", "accept"],
        properties: {
          request: { type: "string", description: "The request's id, as the news gave it." },
          accept: { type: "boolean", description: "Do what it asks (true), or not (false)." },
          note: { type: "string", description: "Why, kept with the request; when it reopens steps, added to what they are told." },
          cascade: { type: "boolean", description: "When it reopens steps: reopen what is built on them too. Required then; see workflow_reopen." },
        },
      },
      present: { verb: "decide request", detail: "request" },
    },
  },
}
