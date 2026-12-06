/**
 * What a session does to a brief (BRIEF.md), and what a person's view does
 * through the same functions.
 *
 * A brief is a document only the runtime writes (kernel/kernel-repo.js), so
 * these work through `ctx.briefs` — the real repo, handed to built-ins that
 * need `briefs` and to nothing else (kernel/runner.js `privileges`). The lead
 * proposes; only a person accepts. A check answers with `goal_verdict`, whose
 * call is its verdict: it writes nothing, and the driver records it in the
 * brief when the check finishes (workflow/driver.js).
 */

import { initBrief, describeBrief, propose, changeBrief, writableBrief, goalOf, checkNeeded, checkStep, goalStates, describeEdit, VERDICT, VERDICT_TOOL_ID, GOAL_STATE } from "./brief.js"
import { changePlan, runAgain, writable, PLAN } from "./plan.js"
import { drive } from "./tools.js"
import { initSession } from "../session/schema.js"
import { sessionDoc } from "../tools/sources.js"

/** The real repo these tools work through, or why they cannot work here. */
function briefs(ctx) {
  if (!ctx.briefs?.repo) throw new Error("This session cannot keep a brief here.")
  return ctx.briefs.repo
}

/** The brief this session leads, or an error saying how to get one. */
function ledBy(ctx) {
  const url = sessionDoc(ctx)?.brief?.url
  if (!url) throw new Error("This conversation leads no brief. Start one with brief_start.")
  return url
}

/** The brief's plans, as `[{ url, plan }]` in its order, each that can be opened. */
export async function plansOf(repo, brief) {
  const out = []
  for (const url of brief?.plans ?? []) {
    const plan = await repo.find(url).then((h) => h.doc(), () => null)
    if (plan) out.push({ url, plan })
  }
  return out
}

/**
 * Ask for one more check of a goal now, in the latest plan that pursues it,
 * whatever has been judged before (brief.js checkNeeded `force`). The person's
 * *Check again* and the lead's brief_check both come here. Returns the plan's
 * url; throws with why when there is nothing to check yet.
 */
export async function askCheck(repo, briefUrl, goalId) {
  const brief = writableBrief((await repo.find(briefUrl)).doc())
  const goal = goalOf(brief, goalId)
  if (!goal) throw new Error(`No goal '${goalId}' in this brief.`)
  const derived = goalStates(brief, await plansOf(repo, brief)).get(goalId)
  if (!derived?.planUrl) throw new Error(`Nothing has pursued '${goalId}' yet: there is nothing to check. Send it out with workflow_start, giving its steps goal '${goalId}'.`)
  if (derived.state === GOAL_STATE.pursuing) throw new Error(`'${goalId}' is still being worked on; it is checked when that is done.`)
  if (derived.state === GOAL_STATE.checking) throw new Error(`'${goalId}' is being checked now.`)
  const handle = await repo.find(derived.planUrl)
  writable(handle.doc())
  let added = null
  changePlan(handle, (d) => {
    const need = checkNeeded(brief, d, goalId, { force: true })
    if (!need) return
    const step = checkStep(d, goal, need)
    d.steps.push(step)
    added = step.id
    if (d.status !== PLAN.running) runAgain(d)
  })
  if (!added) throw new Error(`'${goalId}' cannot be checked now: a step pursuing it in that workflow is not done.`)
  return { planUrl: derived.planUrl, stepId: added }
}

/**
 * Make a lead session for a brief, the way a person's *Discuss* does: about
 * the brief, leading it, with Workflows on. Returns the session's handle.
 */
export async function startLead(repo, briefUrl, { title = null, config = {} } = {}) {
  const session = await repo.create2()
  session.change((d) => {
    initSession(d, { title, subject: briefUrl, config: { ...config, workflows: { ...(config.workflows ?? {}), enabled: true } } })
    d.brief = { url: briefUrl }
  })
  const brief = await repo.find(briefUrl)
  changeBrief(brief, (d) => {
    if (!d.sessionUrl) d.sessionUrl = session.url
  })
  return session
}

const EDIT_SCHEMA = {
  type: "object",
  required: ["op"],
  properties: {
    op: { type: "string", enum: ["problem", "add-goal", "revise-goal", "drop-goal", "add", "revise", "answer", "remove"] },
    id: { type: "string", description: "The item's id: short, letters, digits, - and _. New for add-goal and add; existing otherwise." },
    text: { type: "string", description: "For problem, add, revise and answer." },
    kind: { type: "string", enum: ["constraint", "non-goal", "decision", "question"], description: "For add." },
    statement: { type: "string", description: "For add-goal and revise-goal: the outcome, as something that will be true when it is met." },
    why: { type: "string", description: "For add-goal, revise-goal and decisions: why it matters." },
    criteria: {
      type: "array",
      items: { type: "string" },
      description: "For add-goal and revise-goal (the whole list): how someone who did none of the work will tell, from the documents alone, that the goal is met. Concrete and checkable — a number within bounds, a view that opens and shows something, a test that passes.",
    },
  },
}

export const briefStart = {
  id: "brief_start",
  needs: ["briefs"],
  present: { verb: "start brief", detail: (i) => i.title ?? null },
  name: "Start a brief",
  description: [
    "Keep what this job is for in a brief of its own, apart from this conversation, and lead it: the problem, the goals and how each will be judged, the constraints, what is decided and what is still open. Use it for work large or long enough that its goals could drift — several deliverables, several sessions, anything you will send out to workflow steps.",
    "",
    "The brief starts empty. Propose its first contents with brief_propose; the person accepts or declines. From then on this conversation is for working out what is wanted and steering, and you send the work out to steps that pursue the brief's goals. You cannot do the work yourself here: you are offered only tools that read, the brief's, the workflow's and the web.",
  ].join("\n"),
  where: "worker",
  risk: "edit",
  input_schema: {
    type: "object",
    required: ["title"],
    properties: { title: { type: "string", description: "Short name for the job." } },
  },
  async execute(input, ctx) {
    const repo = briefs(ctx)
    const session = sessionDoc(ctx)
    if (session?.brief?.url) throw new Error(`This conversation already leads a brief: ${session.brief.url}.`)
    const handle = await repo.create2()
    handle.change((d) => initBrief(d, { title: String(input.title ?? "").trim() || null, sessionUrl: ctx.session?.url ?? null }))
    ctx.briefs.lead(handle.url)
    return {
      text: `Started the brief "${input.title}" (${handle.url}); it is beside this conversation. It is empty: propose the problem, the goals and their criteria, and what is known to be decided or constrained, with brief_propose. Workflows are on.`,
      doc: { url: handle.url, name: input.title, kind: "agent-brief" },
      facts: { brief: handle.url },
    }
  },
  summarize(input) {
    return `started brief ${input?.title ?? ""}`
  },
}

export const briefRead = {
  id: "brief_read",
  needs: ["briefs"],
  present: { verb: "read brief", detail: () => null },
  name: "Read a brief",
  description: "The brief as it stands: the problem, each goal with its state (open, pursuing, checking, met, not met, out of date…) and its criteria with the latest verdicts, the constraints, decisions and questions, and proposals waiting on the person.",
  where: "worker",
  risk: "read",
  input_schema: {
    type: "object",
    properties: { brief: { type: "string", description: "The brief's URL. Defaults to the one this conversation leads." } },
  },
  async execute(input, ctx) {
    const repo = briefs(ctx)
    const url = input.brief || ledBy(ctx)
    const brief = (await repo.find(url)).doc()
    if (brief?.["@patchwork"]?.type !== "agent-brief") throw new Error("That is not a brief.")
    return describeBrief(brief, url, await plansOf(repo, brief))
  },
  summarize() {
    return "read brief"
  },
}

export const briefPropose = {
  id: "brief_propose",
  needs: ["briefs", "lead"],
  present: { verb: "propose", detail: (i) => (i.edits ?? []).map((e) => describeEdit(e)).join("; ").slice(0, 160) || null },
  name: "Propose a change to the brief",
  description: [
    "Propose changes to the brief this conversation leads; the person accepts or declines them, whole, beside the conversation. Propose when the conversation settles something: a goal and how it will be judged, a constraint or something out of scope, a decision and why, a question that is open or answered. One proposal per coherent change, so it can be accepted or declined on its own.",
    "",
    "It changes nothing until accepted, and you are not woken when it is decided: the brief in your prompt shows what was accepted next time you speak. Carry on the conversation; do not send out work that rests on a proposal before it is accepted. Goals are outcomes, not tasks; every goal needs criteria someone who did none of the work can check from the documents alone.",
  ].join("\n"),
  where: "worker",
  risk: "edit",
  input_schema: {
    type: "object",
    required: ["edits", "why"],
    properties: {
      edits: { type: "array", items: EDIT_SCHEMA, description: "Applied in order, all or none." },
      why: { type: "string", description: "One or two sentences for the person: what in the conversation this comes from." },
    },
  },
  async execute(input, ctx) {
    const repo = briefs(ctx)
    const url = ledBy(ctx)
    const handle = await repo.find(url)
    const brief = writableBrief(handle.doc())
    const taken = new Set((brief.proposals ?? []).map((p) => p.id))
    let n = taken.size + 1
    while (taken.has(`p${n}`)) n++
    const id = `p${n}`
    const turns = sessionDoc(ctx)?.turns ?? []
    const turnId = [...turns].reverse().find((t) => t.role === "user" && (t.blocks ?? []).some((b) => b.type === "text"))?.id ?? null
    let errors = []
    changeBrief(handle, (d) => {
      errors = propose(d, { id, edits: input.edits, why: input.why, by: ctx.session?.url ?? null, turnId })
    })
    if (errors.length) throw new Error(`That cannot be proposed:\n- ${errors.join("\n- ")}`)
    return {
      text: `Proposed ${id}: ${input.edits.map(describeEdit).join("; ")}. It waits on the person beside this conversation.`,
      facts: { proposal: id, brief: url },
    }
  },
  summarize(input) {
    return `proposed ${input?.edits?.length ?? 0} change${input?.edits?.length === 1 ? "" : "s"}`
  },
}

export const briefCheck = {
  id: "brief_check",
  needs: ["briefs", "workflows"],
  present: { verb: "check goal", detail: (i) => i.goal ?? null },
  name: "Check a goal again",
  description: "Ask for a fresh check of a goal now, in the workflow that last pursued it — when its verdict is out of date, or the person asks. A check is otherwise added by itself when the steps pursuing a goal are done. It runs as a new session that sees only the brief and what was made; you are told its verdicts when it finishes.",
  where: "host",
  risk: "edit",
  input_schema: {
    type: "object",
    required: ["goal"],
    properties: { goal: { type: "string", description: "The goal's id." } },
  },
  async execute(input, ctx) {
    const repo = briefs(ctx)
    const { planUrl, stepId } = await askCheck(repo, ledBy(ctx), input.goal)
    ;(await drive(planUrl, ctx))?.kick()
    return `Asked for a check of ${input.goal}: step ${stepId} of ${planUrl}. You are told its verdicts when it finishes.`
  },
  summarize(input) {
    return `check ${input?.goal ?? ""}`
  },
}

export const goalVerdict = {
  id: VERDICT_TOOL_ID,
  needs: ["check"],
  present: { verb: "verdict", detail: (i) => (i.verdicts ?? []).map((v) => `${v.criterion} ${v.met}`).join(", ") || null },
  name: "Give the verdict",
  description: "Your verdict on the goal you were asked to check: one entry per criterion — met yes, no or unclear — with the evidence (what you looked at and what it showed, with links). Call it once, when you have checked everything; then end with a short summary.",
  where: "worker",
  // It writes nothing: the call is the verdict, read by the driver.
  risk: "read",
  upfront: true,
  input_schema: {
    type: "object",
    required: ["verdicts", "summary"],
    properties: {
      verdicts: {
        type: "array",
        description: "One per criterion in your instructions, every one of them.",
        items: {
          type: "object",
          required: ["criterion", "met", "evidence"],
          properties: {
            criterion: { type: "string", description: "The criterion's id, as your instructions give it (goal.n)." },
            met: { type: "string", enum: VERDICT },
            evidence: { type: "string", description: "What you looked at and what it showed, with links." },
          },
        },
      },
      summary: { type: "string", description: "Two or three sentences: is the goal met, and if not, what is missing." },
    },
  },
  // It writes nothing: the call is the verdict, read by the driver when the check finishes.
  async execute(input, ctx) {
    const asked = sessionDoc(ctx)?.workflow?.check
    const ids = (asked?.criteria ?? []).map((c) => c.id)
    const given = new Map((input.verdicts ?? []).map((v) => [v?.criterion, v]))
    const errors = []
    for (const id of ids) {
      const v = given.get(id)
      if (!v) errors.push(`No verdict on ${id}.`)
      else if (!VERDICT.includes(v.met)) errors.push(`${id}: met is yes, no or unclear.`)
      else if (!String(v.evidence ?? "").trim()) errors.push(`${id}: give the evidence.`)
    }
    for (const id of given.keys()) if (!ids.includes(id)) errors.push(`${id} is not one of the criteria (${ids.join(", ")}).`)
    if (!String(input.summary ?? "").trim()) errors.push("Give a summary.")
    if (errors.length) throw new Error(errors.join("\n"))
    const met = ids.filter((id) => given.get(id).met === "yes").length
    return `Verdict recorded: ${met} of ${ids.length} criteria met. End with a short summary.`
  },
  summarize(input) {
    const vs = input?.verdicts ?? []
    return `verdict · ${vs.filter((v) => v.met === "yes").length}/${vs.length} met`
  },
}

export default [briefStart, briefRead, briefPropose, briefCheck, goalVerdict]
