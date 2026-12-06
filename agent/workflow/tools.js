/**
 * What the workflow's interface (workflow/workflow-interface.js) and the
 * driver share: the step schema, the plan as text, a plan's driver here; and
 * a step's one tool, workflow_request.
 *
 * Only offered when the session's Workflows switch is on (`needs:
 * ["workflows"]`): a workflow is many sessions and real cost, so it is
 * something a person turns on, not something the agent reaches for unasked.
 */

import { STEP_SCHEMA } from "./workflow-meta.js"
import { validateSteps, states, STATE, STEP, budgetOf, stepBudget, staleInputs, openRequests, requestErrors } from "./plan.js"
import { dollars } from "../session/usage.js"
import { activeGoals } from "./brief.js"
import { ensureDriver, getDriver, keptCounts, sessionHolder } from "./driver.js"
import { truncate } from "../documents/format.js"
import { sessionDoc } from "../tools/sources.js"

export { STEP_SCHEMA } from "./workflow-meta.js"

/**
 * Why these steps' goals do not fit the brief: each names an active goal of
 * the brief at `briefUrl`, and there is one. Empty when they fit.
 */
export async function goalErrors(repo, briefUrl, steps) {
  const named = (steps ?? []).filter((s) => s?.goal)
  if (!named.length) return []
  if (!briefUrl) return [`${named.map((s) => `'${s.id}'`).join(", ")} name${named.length === 1 ? "s" : ""} a goal, but this workflow pursues no brief. Start one with brief_create, or leave 'goal' out.`]
  const brief = await repo.find(briefUrl).then((h) => h.doc(), () => null)
  if (!brief) return ["The brief this workflow pursues cannot be opened here."]
  const active = new Set(activeGoals(brief).map((g) => g.id))
  return named.filter((s) => !active.has(s.goal)).map((s) => `'${s.id}': no goal '${s.goal}' in the brief${(brief.goals ?? []).some((g) => g.id === s.goal) ? " (it was dropped)" : ""}. Goals: ${[...active].join(", ") || "none yet — draft some with brief_change and wait for the person to merge them"}.`)
}

/** What these tools work through, or why they cannot work here. */
function workflows(ctx) {
  if (!ctx.workflows?.repo) throw new Error("This session cannot run workflows here.")
  return ctx.workflows
}

/**
 * The plan's driver here: the one already at it, or one started with what
 * this page hands these tools, held for the calling session until its page
 * stops following it (driver.js `sessionHolder`). Null in a burst (a pool's
 * worker), which is handed no way of asking for a step's work: the plan is
 * then driven from a page that has it open, which hears every change to it
 * and asks for every running step whose session has work.
 */
export async function drive(url, ctx) {
  const { repo, startSession, follow, tools } = workflows(ctx)
  if (!startSession) return getDriver(url)
  const events = ctx.events ?? null
  return ensureDriver(url, {
    repo,
    holder: sessionHolder(ctx.session?.url),
    startSession,
    follow: follow ?? null,
    tools,
    // News goes to the orchestrating session, through the calling tool's own events.
    notify: events ? (planUrl, title) => events.open(planUrl, { label: `workflow: ${title}` }) : null,
  })
}

/** The last workflow this session started, or null. */
export function lastPlanUrl(ctx) {
  const made = sessionDoc(ctx)?.made ?? []
  return [...made].reverse().find((m) => m.kind === "agent-workflow")?.url ?? null
}

/** The workflow's money: steps and orchestrator together against the cap. */
export function budgetLine(plan) {
  const b = budgetOf(plan)
  const parts = b.orchestrator > 0 ? ` (steps ${dollars(b.steps)} + you ${dollars(b.orchestrator)})` : ""
  const left = b.remaining > 0 ? ` — ${dollars(b.remaining)} left to give steps` : " — the cap is reached"
  return `Budget: ${dollars(b.spent)} of ${dollars(b.limit)} spent${parts}${left}${plan.paused ? "; paused: only the person can raise the cap (they are offered Resume)" : ""}`
}

/** The plan at `url` as it now stands, with what its research steps kept and its steps' sessions, as describePlan says it. */
export async function described(repo, url) {
  const plan = (await repo.find(url)).doc()
  const read = (docUrl) => (docUrl ? repo.find(docUrl).then((h) => h.doc(), () => null) : null)
  const ledger = await read(plan.ledgerUrl)
  const sessions = {}
  for (const step of plan.steps ?? []) if (step.sessionUrl) sessions[step.sessionUrl] = await read(step.sessionUrl)
  return describePlan(plan, url, { ledger, sessions })
}

/**
 * The step table every workflow tool answers with. `ledger` is the plan's
 * ledger document, when it has one; `sessions` its steps' session documents
 * by URL, whose budgets are the steps'.
 */
export function describePlan(plan, url, { ledger = null, sessions = {} } = {}) {
  const derived = states(plan)
  const lines = [
    `${plan.title} — ${plan.status} (${url})`,
    `Goal: ${plan.goal}`,
    budgetLine(plan),
  ]
  const kept = keptCounts(ledger)
  if (kept.sources + kept.findings) lines.push(`Research kept: ${kept.sources} sources, ${kept.findings} findings — Sources: ${plan.sourcesFolderUrl}`)
  lines.push("")
  for (const step of plan.steps ?? []) {
    const state = derived.get(step.id)
    lines.push(`- [${state}] ${step.id} — ${step.title} · ${step.where}${step.access === "web" ? " (web only)" : ""} · ${step.tier} · ${dollars(stepBudget(step, sessions[step.sessionUrl]))} budget${step.after?.length ? ` · after ${step.after.join(", ")}` : ""}`)
    if (step.subject) lines.push(`  document: ${step.subject}`)
    if (step.tools?.length) lines.push(`  needs: ${step.tools.join(", ")}`)
    if (step.moved) lines.push(`  ${step.moved}`)
    if (step.sessionUrl) lines.push(`  session: ${step.sessionUrl}`)
    if ((state === STATE.done || state === STATE.stale) && step.result) lines.push(`  result: ${truncate(step.result.replace(/\s+/g, " "), 400)}`)
    if (state === STATE.stale) lines.push(`  out of date: built on ${staleInputs(plan, step).join(", ")} as it was before — reopen or keep it`)
    if ((state === STATE.failed || state === STATE.cancelled) && step.error) lines.push(`  error: ${step.error}`)
    if (step.reopen) lines.push(`  reopened: ${truncate(String(step.reopen.note).replace(/\s+/g, " "), 200)}`)
    if (step.previous?.length) lines.push(`  ran ${step.previous.length + (step.status === STEP.pending ? 0 : 1)} times`)
    if (state === STATE.needsInput) lines.push("  waiting on a person in its session")
  }
  const open = openRequests(plan)
  if (open.length) {
    lines.push("", "Open requests (workflow_decide):")
    for (const r of open) {
      const asks = [r.add?.length ? `add ${r.add.map((x) => x.id).join(", ")}` : null, r.reopen?.length ? `reopen ${r.reopen.join(", ")}` : null].filter(Boolean)
      lines.push(`- ${r.id} from ${r.stepId}: ${asks.join(" and ")} — ${truncate(r.why.replace(/\s+/g, " "), 300)}`)
    }
  }
  return lines.join("\n")
}

/**
 * A step's one way to ask for more work. It writes nothing: the call itself,
 * in the step's own session, is the request, and the driver copies it into the
 * plan for the orchestrator to decide (workflow/driver.js requestCalls). So a
 * step — a research step too — still cannot change the plan, and a request a
 * hostile page talked it into reaches nothing but the orchestrator's judgement.
 */
export const workflowRequest = {
  id: "workflow_request",
  present: {
    verb: "ask the orchestrator",
    detail: (i) =>
      [i.add_steps?.length ? `${i.add_steps.length} more step${i.add_steps.length === 1 ? "" : "s"}` : null, i.reopen?.length ? `reopen ${i.reopen.join(", ")}` : null].filter(Boolean).join(" and ") || null,
  },
  needs: ["step"],
  scoped: true,
  name: "Ask the orchestrator for more work",
  target: "none",
  description: [
    "Ask the workflow's orchestrator for more work when what you find calls for it: steps to add (each as workflow_change's add op takes them: id, title, a prompt that stands alone, where, tier, why, after), and/or earlier steps to reopen because their result is wrong or incomplete. Say `why` — what you found. The orchestrator decides; you are not told the answer.",
    "",
    "Then carry on with your own step. Do not wait, and do not do the asked-for work yourself.",
  ].join("\n"),
  where: "worker",
  risk: "read",
  input_schema: {
    type: "object",
    required: ["why"],
    properties: {
      why: { type: "string", description: "What you found that calls for this, concretely, with the URLs it rests on." },
      add_steps: { type: "array", items: STEP_SCHEMA, description: "Steps to add. They may depend on any step of the workflow by id." },
      reopen: { type: "array", items: { type: "string" }, description: "Ids of earlier steps to reopen." },
    },
  },
  async execute(input) {
    const errors = requestErrors(input)
    if (errors.length) throw new Error(`Not asked:\n- ${errors.join("\n- ")}`)
    return "Asked. The orchestrator decides; carry on with your own step."
  },
  summarize(input) {
    const asks = [input?.add_steps?.length ? `${input.add_steps.length} step${input.add_steps.length === 1 ? "" : "s"}` : null, input?.reopen?.length ? `reopening ${input.reopen.join(", ")}` : null].filter(Boolean)
    return `asked for ${asks.join(" and ") || "more work"}`
  },
}

export default [workflowRequest]
