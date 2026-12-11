/**
 * Around a brief (BRIEF.md): what the brief's interface and a person's view
 * share (plansOf, askCheck, startLead), and the check session's one tool.
 * What anyone does to a brief is its interface (workflow/brief-interface.js).
 *
 * A check answers with `goal_verdict`, whose call is its verdict: it writes
 * nothing, and the driver records it in the brief when the check finishes
 * (workflow/driver.js).
 */

import { changeBrief, writableBrief, goalOf, checkNeeded, checkStep, goalStates, VERDICT, VERDICT_TOOL_ID, GOAL_STATE } from "./brief.js"
import { changePlan, runAgain, writable, PLAN } from "./plan.js"
import { initSession } from "../session/schema.js"
import { sessionDoc } from "../tools/sources.js"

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
  if (!derived?.planUrl) throw new Error(`Nothing has pursued '${goalId}' yet: there is nothing to check. Send it out with workflow_create (or workflow_change, op add), giving its steps goal '${goalId}'.`)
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
  const brief = await repo.find(briefUrl)
  const session = await repo.create2()
  session.change((d) => {
    initSession(d, { title, subject: briefUrl, config: { ...config, workflows: { ...(config.workflows ?? {}), enabled: true } } })
    d.brief = { url: briefUrl }
    // Woken when a person decides a proposal, as kernel/runner.js privileges `lead` does.
    d.watches = { brief: { url: briefUrl, path: ["proposals"], match: "accepted|declined", label: "the person decided a proposal", heads: [...brief.heads()], at: Date.now() } }
  })
  changeBrief(brief, (d) => {
    if (!d.sessionUrl) d.sessionUrl = session.url
  })
  return session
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

export default [goalVerdict]
