/**
 * The workflow's interface (INTERFACES.md, WORKFLOW.md): what an orchestrator
 * does to a plan, declared once. Its manual is the built-in skill
 * `running-workflows`.
 *
 * Plans and step sessions are documents only the runtime writes
 * (kernel/kernel-repo.js), so an agent's calls work through `ctx.workflows` —
 * the real repo and this host's way of starting a step's session — which only
 * built-ins that need `workflows` are handed (kernel/runner.js privileges).
 * Only `status` and `change` work without it, for a person: the page that
 * has the plan open drives it on.
 */

import { initPlan, newStep, validateSteps, STEP, DEFAULT_LIMITS, tierModelsFor, budgetOf, canExtend, askForBudget, startBudget, requestOf, decideRequest, reopenErrors, reopenSteps, keepSteps, editSteps, runAgain, writable, changePlan } from "./plan.js"
import { liftBudget, dollars } from "../session/usage.js"
import { changeBrief, linkPlan } from "./brief.js"
import { goalErrors, drive, described, describePlan, budgetLine, lastPlanUrl } from "./tools.js"
import { meta } from "./workflow-meta.js"

export { meta }
import { truncate } from "../documents/format.js"
import { createFolder } from "../documents/tree.js"
import { answerQuestion } from "../kernel/loop.js"
import { handleStore } from "../kernel/store.js"
import { waitingIn } from "./waiting.js"
import { sessionDoc } from "../tools/sources.js"
import { isMoneyStop, stopOf } from "../session/status.js"
import { interfaceTools } from "../interfaces/tools.js"

/** The repo plans are written through: an agent's privileged one, else the caller's own. */
const repoOf = (ctx) => ctx.workflows?.repo ?? ctx.repo
/** The plan's driver here, when this caller can drive one; else null, and the page with the plan open drives it on. */
const driverOf = async (url, ctx) => (ctx.workflows ? drive(url, ctx) : null)

/** Why `ops` cannot all apply to `plan`, rehearsed on a copy; empty when they can. */
async function opErrors(plan, ops, repo) {
  if (!Array.isArray(ops) || !ops.length) return ["Give at least one op."]
  const scratch = JSON.parse(JSON.stringify(plan))
  const errors = []
  for (const [i, op] of ops.entries()) {
    const at = `op ${i + 1} (${op?.op ?? "?"})`
    try {
      if (op?.op === "add") {
        const bad = [...validateSteps(scratch, op.steps), ...(await goalErrors(repo, scratch.briefUrl ?? null, op.steps))]
        if (bad.length) throw new Error(bad.join("; "))
        for (const step of op.steps) scratch.steps.push(newStep(step))
      } else if (op?.op === "edit") {
        const goals = await goalErrors(repo, scratch.briefUrl ?? null, (op.steps ?? []).filter((s) => s?.goal))
        if (goals.length) throw new Error(goals.join("; "))
        editSteps(scratch, op.steps)
      } else if (op?.op === "keep") keepSteps(scratch, op.ids)
      else if (op?.op === "budget") {
        const add = Number(op.add)
        if (!Number.isFinite(add) || add <= 0) throw new Error("`add`: a positive number of dollars.")
        if (typeof op.why !== "string" || !op.why.trim()) throw new Error("`why`: what the step has done and what is left, so the extension is on record.")
        const step = scratch.steps.find((s) => s.id === op.step)
        if (!step) throw new Error(`no step '${op.step}' in this workflow.`)
        if (step.status !== STEP.pending && step.status !== STEP.running) throw new Error(`step '${op.step}' is ${step.status}; only a step still to run or running can be given more.`)
      } else throw new Error("op is one of add, edit, keep, budget.")
    } catch (err) {
      errors.push(`${at}: ${err.message}`)
    }
  }
  return errors
}

/** A budget op, after the plan's own ops: within the remainder it is given; past it the person is asked. */
async function giveBudget(planHandle, op, repo) {
  const add = Number(op.add)
  const step = planHandle.doc().steps.find((s) => s.id === op.step)
  if (!canExtend(planHandle.doc(), add)) {
    const b = budgetOf(planHandle.doc())
    changePlan(planHandle, (d) => askForBudget(d, step, add, op.why))
    return { line: `Not given to '${op.step}': ${dollars(add)} is more than the ${dollars(b.remaining)} left under the workflow's cap (${dollars(b.spent)} of ${dollars(b.limit)} spent, you included). Only the person can go past the cap. They have been asked, with your reason; nothing more starts until they resume it. A smaller add (at most ${dollars(b.remaining)}) would go through now.`, resumed: false }
  }
  let limit = Math.round((startBudget(step) + add) * 100) / 100
  let resumed = false
  if (step.sessionUrl) {
    const session = await repo.find(step.sessionUrl)
    resumed = isMoneyStop(stopOf(session.doc()))
    session.change((d) => {
      limit = liftBudget(d, add)
    })
  }
  changePlan(planHandle, (d) => {
    const s = d.steps.find((x) => x.id === step.id)
    if (!s) return
    if (!step.sessionUrl) s.budget = limit
    if (!s.budgetLog) s.budgetLog = []
    s.budgetLog.push({ add, limit, why: String(op.why), at: Date.now() })
  })
  return { line: `Step '${op.step}' may now spend ${dollars(limit)}${resumed ? "; it carries on from where it stopped" : ""}. ${budgetLine(planHandle.doc())}.`, resumed }
}

export const methods = {
  async create(args, ctx) {
    const session = sessionDoc(ctx)
    const settings = session?.config?.workflows ?? {}
    if (!settings.enabled) throw new Error("Workflows are switched off for this session. The person can turn them on in the agent's settings.")
    const limits = { ...DEFAULT_LIMITS, ...Object.fromEntries(Object.entries({ parallel: settings.parallel, steps: settings.steps, cost: settings.cost }).filter(([, v]) => v != null)) }
    const repo = repoOf(ctx)
    // A conversation that leads a brief pursues it: its steps may name goals.
    const briefUrl = session?.brief?.url ?? null
    const errors = [...validateSteps({ steps: [], limits }, args.steps), ...(await goalErrors(repo, briefUrl, args.steps))]
    if (errors.length) throw new Error(`The plan cannot run:\n- ${errors.join("\n- ")}`)
    // Where the research steps' kept sources and findings are filed for the
    // person. Made here, once: two tabs driving one plan could each make one.
    const folderTitle = `Sources · ${args.title}`
    const folder = await createFolder(repo, folderTitle)
    const handle = await repo.create2()
    handle.change((d) =>
      initPlan(d, {
        title: args.title,
        goal: args.goal,
        subject: ctx.subject ?? null,
        sessionUrl: ctx.session?.url ?? null,
        tiers: { ...tierModelsFor(session?.config?.providerId), ...(settings.tiers ?? {}) },
        limits,
        steps: args.steps,
        sourcesFolderUrl: folder.url,
        briefUrl,
      })
    )
    if (briefUrl) changeBrief(await repo.find(briefUrl), (d) => linkPlan(d, handle.url))
    await drive(handle.url, ctx)
    return {
      text: `${describePlan(handle.doc(), handle.url)}\n\nRunning. You will be woken as steps finish; there is nothing to wait for in this turn.`,
      doc: { url: handle.url, name: args.title, kind: "agent-workflow" },
      made: [{ url: folder.url, name: folderTitle, kind: "folder" }],
    }
  },

  async status(handle, _args, ctx) {
    return described(repoOf(ctx), handle.url)
  },

  async change(handle, args, ctx) {
    const repo = repoOf(ctx)
    const plan = writable(handle.doc())
    const errors = await opErrors(plan, args.ops, repo)
    if (errors.length) throw new Error(`The plan was not changed:\n- ${errors.join("\n- ")}`)
    const planOps = args.ops.filter((op) => op.op !== "budget")
    if (planOps.length) {
      changePlan(handle, (d) => {
        for (const op of planOps) {
          if (op.op === "add") for (const step of op.steps) d.steps.push(newStep(step))
          else if (op.op === "edit") editSteps(d, op.steps)
          else if (op.op === "keep") keepSteps(d, op.ids)
        }
        if (planOps.some((op) => op.op === "add")) runAgain(d)
      })
    }
    const lines = []
    let resumed = false
    for (const op of args.ops.filter((o) => o.op === "budget")) {
      const given = await giveBudget(handle, op, repo)
      lines.push(given.line)
      resumed ||= given.resumed
    }
    const driver = await driverOf(handle.url, ctx)
    if (planOps.length || resumed) await driver?.kick?.()
    return [...lines, await described(repo, handle.url)].join("\n\n")
  },

  async answer(handle, args, ctx) {
    const repo = repoOf(ctx)
    const step = handle.doc().steps.find((s) => s.id === args.step)
    if (!step) throw new Error(`No step '${args.step}' in this workflow.`)
    if (!step.sessionUrl) throw new Error(`Step '${args.step}' has not started.`)
    const session = await repo.find(step.sessionUrl)
    const items = waitingIn(session.doc())
    const question = items.find((item) => item.kind === "question")
    if (!question) {
      const approval = items.find((item) => item.kind === "approval")
      throw new Error(approval ? `Step '${args.step}' is not asking anything; it is waiting for permission to run ${approval.tool}, which only the person can give.` : `Step '${args.step}' is not asking anything.`)
    }
    answerQuestion(handleStore(session, ctx.splice ?? null), question.callId, args.answer)
    // Taken over: an answer is a write of work, and whatever `burst` named (a
    // page that died mid-call) is no longer the step's.
    session.change((d) => {
      if (d.burst != null) d.burst = null
    })
    ;(await driverOf(handle.url, ctx))?.kick()
    return `Answered step '${args.step}': "${question.question}" → ${truncate(args.answer, 200)}`
  },

  async stop(handle, args, ctx) {
    await (await drive(handle.url, ctx)).cancel(args.steps?.length ? args.steps : null)
    return described(repoOf(ctx), handle.url)
  },

  async reopen(handle, args, ctx) {
    if (typeof args.cascade !== "boolean") throw new Error("Say `cascade`: true to reopen what is built on these steps too, false to leave it and decide later.")
    if (!String(args.note ?? "").trim()) throw new Error("Give a `note`: why the step is reopened, as it will read it.")
    const errors = reopenErrors(writable(handle.doc()), args.steps)
    if (errors.length) throw new Error(`Cannot reopen:\n- ${errors.join("\n- ")}`)
    const { reopened } = await (await drive(handle.url, ctx)).reopen(args.steps, { note: args.note, cascade: args.cascade, by: "orchestrator" })
    const also = reopened.filter((id) => !args.steps.includes(id))
    return `Reopened ${args.steps.join(", ")}${also.length ? `, and what is built on them: ${also.join(", ")}` : ""}.\n\n${await described(repoOf(ctx), handle.url)}`
  },

  async decide(handle, args, ctx) {
    const repo = repoOf(ctx)
    const plan = writable(handle.doc())
    const request = requestOf(plan, args.request)
    if (!request) throw new Error(`No request '${args.request}' in this workflow.`)
    if (request.status !== "open") throw new Error(`Request '${args.request}' was already ${request.status}.`)
    const note = String(args.note ?? "").trim() || null
    if (args.accept !== true) {
      changePlan(handle, (d) => decideRequest(d, request.id, { status: "declined", decidedAt: Date.now(), note }))
      ;(await drive(handle.url, ctx))?.kick()
      return `Declined ${request.stepId}'s request.\n\n${await described(repo, handle.url)}`
    }
    const add = request.add ?? []
    const reopen = request.reopen ?? []
    if (reopen.length && typeof args.cascade !== "boolean") throw new Error("This request reopens steps: say `cascade`, true or false (see workflow_reopen).")
    const errors = [...(add.length ? validateSteps(plan, add) : []), ...(await goalErrors(repo, plan.briefUrl ?? null, add)), ...(reopen.length ? reopenErrors(plan, reopen) : [])]
    if (errors.length) throw new Error(`It no longer fits the plan:\n- ${errors.join("\n- ")}\nDecline it, and do what is right with workflow_change or workflow_reopen.`)
    let interrupt = []
    changePlan(handle, (d) => {
      for (const step of add) d.steps.push(newStep(step))
      if (reopen.length) {
        const why = `Step '${request.stepId}' found: ${request.why}${note ? `\n\nThe orchestrator adds: ${note}` : ""}`
        interrupt = reopenSteps(d, reopen, { note: why, cascade: args.cascade, by: `request from ${request.stepId}` }).interrupt
      }
      decideRequest(d, request.id, { status: "accepted", decidedAt: Date.now(), note })
      runAgain(d)
    })
    const driver = await drive(handle.url, ctx)
    if (interrupt.length) await driver.haltSessions(interrupt, "reopened: something it is built on changed")
    await driver.kick()
    return `Accepted ${request.stepId}'s request.\n\n${await described(repo, handle.url)}`
  },
}

/** What only this package's interface says in code (interfaces/tools.js `builtin`). */
export const builtin = {
  repo: repoOf,
  // The last workflow this session started, before its subject.
  defaultDoc: (ctx) => lastPlanUrl(ctx),
  urlDescription: "The workflow's automerge: URL. Defaults to the last one this session started.",
  summarize: {
    create: (input) => `started ${input?.title ?? "workflow"} · ${input?.steps?.length ?? 0} steps`,
    status: (_input, output) => `workflow ${String(output ?? "").split("\n")[0].split(" — ")[1]?.split(" ")[0] ?? ""}`,
    change: (input) => (input?.ops ?? []).map((op) => (op.op === "add" ? `added ${op.steps?.length ?? 0} steps` : op.op === "edit" ? `edited ${(op.steps ?? []).map((s) => s?.id).join(", ")}` : op.op === "keep" ? `kept ${(op.ids ?? []).join(", ")}` : `gave ${op.step} ${op.add} more`)).join("; ") || "changed workflow",
    answer: (input) => `answered ${input?.step ?? "a step"}`,
    stop: (input) => (input?.steps?.length ? `cancelled ${input.steps.join(", ")}` : "stopped workflow"),
    reopen: (input) => `reopened ${(input?.steps ?? []).join(", ")}${input?.cascade ? " and what follows" : ""}`,
    decide: (input) => `${input?.accept ? "accepted" : "declined"} request`,
  },
}

export default { meta, methods, builtin }

/** Its methods as an agent's tools (assembly/interfaces.js builds the same). */
export const workflowTools = () => interfaceTools(meta, async () => methods, { builtin })
export const workflowTool = (id) => workflowTools().find((t) => t.id === id) ?? null
