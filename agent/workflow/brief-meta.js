/**
 * The brief's interface, as declared (INTERFACES.md): plain data, registered
 * by the package's index.js, so it imports only what loads anywhere. Its code
 * is workflow/brief-interface.js.
 */

import { BRIEF_TYPE, KINDS } from "./constants.js"

const EDIT_SCHEMA = {
  type: "object",
  required: ["op"],
  properties: {
    op: { type: "string", enum: ["problem", "add-goal", "revise-goal", "drop-goal", "add", "revise", "answer", "remove"], description: "What the edit does." },
    id: { type: "string", description: "The item's id: short, letters, digits, - and _. New for add-goal and add; existing otherwise." },
    text: { type: "string", description: "For problem, add, revise and answer." },
    kind: { type: "string", enum: Object.keys(KINDS), description: "For add: a constraint, a non-goal (out of scope), a decision, a question, or a finding (something found out, with its source)." },
    source: { type: "string", description: "For a finding: where it comes from — a web page's URL or a kept source's or document's automerge: URL." },
    statement: { type: "string", description: "For add-goal and revise-goal: the outcome, as something that will be true when it is met." },
    why: { type: "string", description: "For add-goal, revise-goal and decisions: why it matters." },
    criteria: {
      type: "array",
      items: { type: "string" },
      description: "For add-goal and revise-goal (the whole list): each one test someone who did none of the work can make from the documents alone — a number within bounds, a view that opens and shows something, a test that passes. At most 200 characters each: a longer one is several.",
    },
  },
}

export const meta = {
  type: "patchwork:skill",
  id: "leading-a-brief",
  name: "Brief",
  description: "What a job is for, kept apart from the conversation about it: the problem, goals with criteria someone who did none of the work can check, constraints, what is out of scope, decisions, findings and open questions. Work pursuing it is judged against it by fresh checks.",
  supportedDatatypes: [BRIEF_TYPE],
  toolPrefix: "brief",
  methods: {
    create: {
      kind: "create",
      needs: ["briefs"],
      title: "Start a brief",
      description: "Start a brief for a job large or long enough that its goals could drift — several deliverables, several sessions, anything you will send out to workflow steps. Called by an agent, the conversation leads it from then on: it is for working out what is wanted and steering, and the work goes to steps that pursue the brief's goals. To lead a brief that already exists, use brief_lead instead.",
      args: { type: "object", required: ["title"], properties: { title: { type: "string", description: "Short name for the job." } } },
      present: { verb: "start brief", detail: "title" },
    },
    lead: {
      kind: "do",
      needs: ["briefs"],
      actors: ["agent"],
      title: "Lead this brief",
      description: "Lead an existing brief from this conversation: the brief a person made, opened you on or pointed you at. If another conversation led it, this one takes over. From then on you work it as its lead, and you are woken when the person accepts or declines your proposals.",
      present: { verb: "lead brief" },
    },
    read: {
      kind: "read",
      title: "Read the brief",
      description: "The brief as it stands: the problem, each goal with its state (open, pursuing, checking, met, not met, out of date…) and its criteria with the latest verdicts, the constraints, decisions, questions and findings, and proposals waiting on the person.",
      present: { verb: "read brief" },
    },
    change: {
      kind: "change",
      needs: ["briefs"],
      title: "Change the brief",
      description: "Change the brief, as one list of edits checked whole. From a person, they apply. From an agent: findings (what you found out, with its source) and questions apply at once — record findings as you learn them; every other edit is proposed, one proposal per goal, constraint, decision or the problem, for the person to accept or decline on its own. Propose when the conversation settles something. You are woken when the person decides; until then keep working — research, findings, questions — but do not send out work resting on a proposal before it is accepted.",
      args: {
        type: "object",
        required: ["edits"],
        properties: {
          edits: { type: "array", items: EDIT_SCHEMA, description: "Applied in order, all or none." },
          why: { type: "string", description: "For proposals, one or two sentences for the person: what in the conversation this comes from." },
        },
      },
      present: { verb: "change brief" },
    },
    accept: {
      kind: "change",
      actors: ["person"],
      title: "Accept a proposal",
      description: "Accept a proposal: its edits apply to the brief as it now stands, or nothing changes and you are told why.",
      args: { type: "object", required: ["proposal"], properties: { proposal: { type: "string", description: "The proposal's id, e.g. p3." }, note: { type: "string", description: "Anything the lead should know." } } },
    },
    decline: {
      kind: "change",
      actors: ["person"],
      title: "Decline a proposal",
      description: "Decline a proposal: nothing in it applies. Say why in the note, so the lead can do better.",
      args: { type: "object", required: ["proposal"], properties: { proposal: { type: "string", description: "The proposal's id, e.g. p3." }, note: { type: "string", description: "Why, for the lead." } } },
    },
    check: {
      kind: "do",
      where: "host",
      needs: ["briefs", "workflows"],
      title: "Check a goal again",
      description: "Ask for a fresh check of a goal now, in the workflow that last pursued it — when its verdict is out of date, or the person asks. A check is otherwise added by itself when the steps pursuing a goal are done. It runs as a new session that sees only the brief and what was made; its verdicts land in the brief when it finishes.",
      args: { type: "object", required: ["goal"], properties: { goal: { type: "string", description: "The goal's id." } } },
      present: { verb: "check goal", detail: "goal" },
    },
  },
}
