/**
 * Delegation: a fresh child session, run to completion inside the parent's
 * burst, whose answer comes back to the caller (SESSION.md, *Delegation*).
 *
 * It is what `ctx.delegate(specs)` is, for every tool of a full session's
 * burst — the `delegate` tool, and an interface method such as the register's
 * `assumptions_judge`:
 *
 *   await ctx.delegate([{ title, task, role?, tools?, answer?, about?, attach?, budget?, subject? }])
 *     → [{ session, answer, text, error, cost }]   one per spec, in order
 *
 * A child is a real session document, so a person can open it and see what
 * it did, made through the real repo in one change with everything that
 * confines it:
 *
 *   - `delegation: { parent, role, schema, about, answer, at }`. Sessions are written
 *     only by the runtime (kernel/kernel-repo.js), so `answer` — what the
 *     child gave through its `delegation_answer` tool — can be trusted by whoever reads
 *     it later: the register counts a judge's verdict only when the judge's
 *     session holds it.
 *   - the parent's provider and model, and a budget of its own;
 *   - only tools that run in a worker (`tools.where`), never ask_user, and,
 *     when `tools` is given, only those (`tools.enabled`) and its answer tool;
 *   - the parent's grants, and its folder for what it makes; it is not filed
 *     in the session folder itself.
 *
 * It runs as a nested burst in the same task: the same run, the parent's loop
 * signal (a stop of the parent stops it), its own-change hashes counted as the
 * parent's. All of a call's specs run at once, since one turn's calls run one
 * after another. Depth one: a child is offered no `delegate` and its context
 * has none, and a research step's context never has one.
 *
 * What a child spends is added to the parent's `usage.delegated`, which its
 * budget counts. A child left with work it cannot do here — waiting on a
 * person, an approval, a call only a page runs — or cut off by the parent's
 * end is stopped, so nothing asks for it later, and the result says why.
 */

import { initSession } from "../session/schema.js"
import { makeTurn, textBlock, attachmentBlock } from "../session/blocks.js"
import { stopSession } from "../session/recovery.js"
import { STOP } from "../session/status.js"

/** A child's budget in dollars (list prices on a plan) when the spec gives none. */
export const DEFAULT_BUDGET = { judge: 1, delegate: 2 }

/** At most this many children in one call. */
export const MAX_DELEGATES = 4

/** What no child is offered: it cannot ask a person, and it does not delegate. */
export const NEVER_DELEGATED = ["ask_user", "delegate"]

/** Why `specs` cannot be delegated, or null. */
export function specsProblem(specs) {
  if (!Array.isArray(specs) || !specs.length) return "Give at least one task."
  if (specs.length > MAX_DELEGATES) return `At most ${MAX_DELEGATES} tasks at once.`
  for (const [i, spec] of specs.entries()) {
    if (typeof spec?.task !== "string" || !spec.task.trim()) return `Task ${i + 1} needs \`task\`: everything the child needs, since it sees nothing of this conversation.`
    if (spec.tools != null && !(Array.isArray(spec.tools) && spec.tools.every((t) => typeof t === "string"))) return `Task ${i + 1}: \`tools\` is a list of tool ids.`
    if (spec.answer != null && (typeof spec.answer !== "object" || spec.answer.type !== "object")) return `Task ${i + 1}: \`answer\` is a JSON schema of type object.`
  }
  return null
}

/** A value as Automerge keeps it: no undefined anywhere. */
const plain = (value) => JSON.parse(JSON.stringify(value ?? null))

/** The child session's first state, inside its creating change. Pure. */
export function seedChild(d, spec, parent, parentUrl, now = Date.now()) {
  const role = spec.role ?? "delegate"
  initSession(d, {
    title: spec.title ? String(spec.title) : null,
    subject: spec.subject ?? null,
    config: {
      providerId: parent?.config?.providerId,
      model: spec.model ?? parent?.config?.model,
      params: plain({ ...(parent?.config?.params ?? {}) }),
      workflows: { enabled: false },
      budget: Number.isFinite(spec.budget) ? Number(spec.budget) : DEFAULT_BUDGET[role] ?? DEFAULT_BUDGET.delegate,
    },
  })
  if (d.config.providerId == null) delete d.config.providerId
  if (d.config.model == null) delete d.config.model
  // `about`: what its delegator says it is about (the register a judge judges, and the words), kept where no tool writes.
  d.delegation = { parent: String(parentUrl), role, schema: spec.answer ? plain(spec.answer) : null, about: spec.about ? plain(spec.about) : null, answer: null, at: now }
  d.tools = { where: "worker", disabled: [...NEVER_DELEGATED] }
  if (Array.isArray(spec.tools)) d.tools.enabled = [...new Set([...spec.tools, "delegation_answer"])]
  d.grants = plain({ ...(parent?.grants ?? {}) })
  if (parent?.folderUrl) d.folderUrl = parent.folderUrl
  const attached = (spec.attach ?? []).filter((url) => typeof url === "string" && url.startsWith("automerge:")).map((url) => attachmentBlock({ url }))
  d.turns.push(makeTurn("user", [textBlock(String(spec.task)), ...attached]))
}

/** The last thing the child said, or "". */
export function lastText(doc) {
  for (const turn of [...(doc?.turns ?? [])].reverse()) {
    if (turn.role !== "assistant") continue
    const text = (turn.blocks ?? []).filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join("\n").trim()
    if (text) return text
  }
  return ""
}

/**
 * `ctx.delegate` for one burst. `runChild(url, overrides)` runs a nested
 * burst of the session at `url` (kernel/burst.js); `recordSpend(dollars)`
 * adds to the parent's `usage.delegated`; `needsWork(doc)` says whether a
 * session still has work a run must do.
 */
export function makeDelegate({ repo, parentUrl, parentDoc, runChild, recordSpend, needsWork, remaining = () => null, signal = null }) {
  return async function delegate(specs) {
    const problem = specsProblem(specs)
    if (problem) throw new Error(problem)
    const parent = parentDoc()
    // What the parent has left is shared among the children of this call: a
    // child's budget is the smaller of its own and its share, so one call
    // cannot spend past the parent's budget by more than a child's last turn.
    const left = remaining()
    if (left != null && left <= 0) throw new Error("This session has no budget left to delegate with.")
    const share = left == null ? null : left / specs.length
    const bounded = specs.map((spec) => {
      const own = Number.isFinite(spec.budget) ? Number(spec.budget) : DEFAULT_BUDGET[spec.role ?? "delegate"] ?? DEFAULT_BUDGET.delegate
      return { ...spec, budget: share == null ? own : Math.min(own, share) }
    })
    return Promise.all(bounded.map((spec) => one(spec, parent).catch((err) => ({ session: null, answer: null, text: "", error: `It could not be started: ${err?.message ?? err}`, cost: 0 }))))
  }

  async function one(spec, parent) {
    const child = await repo.create2()
    child.change((d) => seedChild(d, spec, parent, parentUrl))
    let error = null
    try {
      const ended = await runChild(child.url, { subject: spec.subject ?? null })
      const doc = child.doc()
      const outcome = ended?.outcome ?? null
      if (signal?.aborted) error = "It was cut off: this conversation's run ended under it."
      else if (outcome === "budget-exhausted") error = "It ran out of its budget before it finished."
      else if (outcome !== "idle" || needsWork(doc)) error = `It stopped with work it could not do here (${outcome ?? "unknown"}).`
    } catch (err) {
      error = `Its run failed: ${err?.message ?? err}`
    }
    const doc = child.doc()
    // Never left for something else to pick up later: whatever it waits on —
    // a call to run, an approval, a reply cut off — a stop ends it, and
    // nothing asks for a stopped session's work until someone speaks to it.
    if (error) child.change((d) => stopSession(d, STOP.halted, `Stopped by the conversation that delegated it: ${error}`))
    const cost = Number(doc?.usage?.cost ?? 0)
    if (cost > 0) recordSpend(cost)
    const answer = doc?.delegation?.answer ?? null
    return { session: child.url, answer: answer == null ? null : plain(answer), text: lastText(doc), error, cost }
  }
}
