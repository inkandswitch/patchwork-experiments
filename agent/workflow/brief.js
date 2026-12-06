/**
 * The brief: what a job is for, as plain data (BRIEF.md).
 *
 * Every change to a brief is a list of edits applied by `applyEdits`, whoever
 * makes it — a person in the view, a person accepting the lead's proposal —
 * so a goal's version and the brief's frame move whenever what they count
 * changes, and never otherwise. Goal state is derived (`goalStates`), never
 * stored. Which checks a plan needs is `checkNeeded`, pure over the brief and
 * the plan, so the driver adds each distinct check at most once.
 *
 * No repo, no handle, no network.
 */

import { STEP, states, STATE } from "./plan.js"
import { goalOf, VERDICT_TOOL_ID, goalSlice, checkPrompt } from "./brief-prompt.js"

export { goalOf, VERDICT_TOOL_ID, goalSlice, checkPrompt }

import { BRIEF_TYPE, KINDS } from "./constants.js"
export { BRIEF_TYPE, KINDS }

/** The shape of brief this code reads and writes. */
export const BRIEF_VERSION = 1

export const GOAL = { active: "active", dropped: "dropped" }

/** Derived, for views, the lead and the tools. */
export const GOAL_STATE = {
  dropped: "dropped",
  open: "open",
  pursuing: "pursuing",
  checking: "checking",
  failed: "failed",
  unchecked: "unchecked",
  met: "met",
  unmet: "unmet",
  stale: "stale",
}

/** What each state means, in words for a person and for the lead. */
export const GOAL_STATE_WORDS = {
  dropped: "dropped",
  open: "nothing has pursued it yet",
  pursuing: "being worked on",
  checking: "being checked",
  failed: "a step pursuing it failed",
  unchecked: "done, not checked",
  met: "met",
  unmet: "not met",
  stale: "checked against an earlier version",
}

export const PROPOSAL = { open: "open", accepted: "accepted", declined: "declined" }

export const VERDICT = ["yes", "no", "unclear"]

/** The kinds of item besides goals, and the list each is kept in. */

/**
 * What an agent writes to a brief straight away: what it found out and what
 * it needs to ask. Everything else it proposes, one proposal per item, for a
 * person to accept (agentEdits).
 */
export const AGENT_WRITES = new Set(["finding", "question"])

/** A criterion is one test someone can check; past this it is several. */
export const MAX_CRITERION = 200

/** Kinds that frame every goal: changing one makes every verdict out of date. */
const FRAMING = new Set(["constraint", "non-goal"])


const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i

/** Seed a brief document. Runs inside a change. */
export function initBrief(doc, { title = null, problem = "", sessionUrl = null } = {}) {
  doc["@patchwork"] = { type: BRIEF_TYPE }
  doc.schemaVersion = BRIEF_VERSION
  doc.title = title
  doc.problem = problem
  doc.sessionUrl = sessionUrl
  doc.goals = []
  doc.constraints = []
  doc.decisions = []
  doc.questions = []
  doc.findings = []
  doc.frame = 0
  doc.proposals = []
  doc.log = []
  doc.plans = []
  doc.evaluations = {}
}

export const isBrief = (doc) => doc?.["@patchwork"]?.type === BRIEF_TYPE

/** Is `brief` of the version this code reads and writes? */
export const isCurrentBrief = (brief) => !!brief && brief.schemaVersion === BRIEF_VERSION

/** A writer refused a brief of another version. */
export class BriefVersionError extends Error {}

/** The gate every writer of a brief goes through: the brief, or a BriefVersionError. */
export function writableBrief(brief) {
  if (!isCurrentBrief(brief)) {
    throw new BriefVersionError(
      (brief?.schemaVersion ?? 0) < BRIEF_VERSION
        ? "This brief was made by an earlier version of the agent, so nothing here changes it. Start a new brief to carry on."
        : "This brief was made by a newer version of the agent than this one, so nothing here changes it."
    )
  }
  return brief
}

/** Change a brief through its handle, past the gate. */
export function changeBrief(handle, fn) {
  writableBrief(handle.doc())
  return handle.change(fn)
}

// ---------------------------------------------------------------- reading

/** Every item that is not a goal, with its kind, in one list. */
const itemsOf = (brief) => [...(brief.constraints ?? []), ...(brief.decisions ?? []), ...(brief.questions ?? []), ...(brief.findings ?? [])]

/** The kind of a non-goal item, by the list it is in. */
const LIST_KIND = { decisions: "decision", questions: "question", findings: "finding" }

/** The goal, constraint, decision or question with this id, and where it is. */
export function find(brief, id) {
  const goal = (brief.goals ?? []).find((g) => g.id === id)
  if (goal) return { kind: "goal", item: goal }
  for (const list of ["constraints", "decisions", "questions", "findings"]) {
    const item = (brief[list] ?? []).find((x) => x.id === id)
    if (item) return { kind: list === "constraints" ? item.kind : LIST_KIND[list], item, list }
  }
  return null
}

export const activeGoals = (brief) => (brief?.goals ?? []).filter((g) => g.status !== GOAL.dropped)


export const openProposals = (brief) => (brief?.proposals ?? []).filter((p) => p.status === PROPOSAL.open)

export const openQuestions = (brief) => (brief?.questions ?? []).filter((q) => q.answer == null)

// ---------------------------------------------------------------- edits

const text = (v) => typeof v === "string" && v.trim().length > 0

/**
 * Why `edits` cannot apply to `brief`, in order; empty when they can. They
 * are checked one after another against the brief as the ones before leave
 * it, so a list may add a goal and then revise it.
 */
export function editErrors(brief, edits) {
  if (!Array.isArray(edits) || !edits.length) return ["Give at least one edit."]
  const errors = []
  const scratch = JSON.parse(JSON.stringify(brief))
  for (const [i, edit] of edits.entries()) {
    const at = `edit ${i + 1}${edit?.op ? ` (${edit.op}${edit.id ? ` '${edit.id}'` : ""})` : ""}`
    const own = oneEditErrors(scratch, edit, at)
    if (own.length) {
      errors.push(...own)
      continue
    }
    applyOne(scratch, edit, { by: "check", now: 0 })
  }
  return errors
}

function oneEditErrors(brief, edit, at) {
  if (!edit || typeof edit !== "object") return [`${at} is not an object.`]
  const existing = edit.id != null ? find(brief, edit.id) : null
  const newId = () => {
    if (typeof edit.id !== "string" || !ID.test(edit.id)) return [`${at}: id must be letters, digits, - or _, at most 40.`]
    if (existing) return [`${at}: id '${edit.id}' is already used in this brief.`]
    return []
  }
  const criteriaErrors = (criteria, required) => {
    if (criteria === undefined && !required) return []
    if (!Array.isArray(criteria) || !criteria.length) return [`${at}: give at least one criterion — how someone who did not do the work will tell whether the goal is met.`]
    if (!criteria.every(text)) return [`${at}: each criterion is a sentence of text.`]
    if (new Set(criteria.map((c) => c.trim())).size !== criteria.length) return [`${at}: two criteria say the same thing.`]
    const long = criteria.find((c) => c.trim().length > MAX_CRITERION)
    if (long) return [`${at}: a criterion is one test someone can check, at most ${MAX_CRITERION} characters; split "${long.trim().slice(0, 60)}…" into several.`]
    return []
  }
  switch (edit.op) {
    case "problem":
      return text(edit.text) ? [] : [`${at}: give the problem as text.`]
    case "add-goal":
      return [...newId(), ...(text(edit.statement) ? [] : [`${at}: give the goal's statement.`]), ...criteriaErrors(edit.criteria, true)]
    case "revise-goal": {
      if (existing?.kind !== "goal") return [`${at}: no goal '${edit.id}' in this brief.`]
      if (existing.item.status === GOAL.dropped) return [`${at}: '${edit.id}' was dropped.`]
      if (edit.statement === undefined && edit.why === undefined && edit.criteria === undefined) return [`${at}: say what to change: statement, why or criteria.`]
      if (edit.statement !== undefined && !text(edit.statement)) return [`${at}: a statement is text.`]
      return criteriaErrors(edit.criteria, false)
    }
    case "drop-goal":
      if (existing?.kind !== "goal") return [`${at}: no goal '${edit.id}' in this brief.`]
      return existing.item.status === GOAL.dropped ? [`${at}: '${edit.id}' is already dropped.`] : []
    case "add":
      if (!KINDS[edit.kind]) return [`${at}: kind is one of ${Object.keys(KINDS).join(", ")}.`]
      if (edit.source != null && typeof edit.source !== "string") return [`${at}: a source is a URL or a document's automerge: URL.`]
      return [...newId(), ...(text(edit.text) ? [] : [`${at}: give its text.`])]
    case "revise":
      if (!existing || existing.kind === "goal") return [`${at}: no constraint, non-goal, decision, question or finding '${edit.id}' — a goal is changed with revise-goal.`]
      return text(edit.text) ? [] : [`${at}: give its text.`]
    case "answer":
      if (existing?.kind !== "question") return [`${at}: no question '${edit.id}' in this brief.`]
      return text(edit.text) ? [] : [`${at}: give the answer as text.`]
    case "remove":
      if (!existing || existing.kind === "goal") return [`${at}: no constraint, non-goal, decision, question or finding '${edit.id}' — a goal is dropped with drop-goal.`]
      return []
    default:
      return [`${at}: op is one of problem, add-goal, revise-goal, drop-goal, add, revise, answer, remove.`]
  }
}

/**
 * Criteria as stored, from their texts: a text the goal already has keeps its
 * id, so a verdict still names what it judged; a new one takes the next
 * number, never one used before (`criteriaSeq`).
 */
function nextCriteria(goal, texts) {
  const had = new Map((goal.criteria ?? []).map((c) => [c.text, c.id]))
  let seq = goal.criteriaSeq ?? 0
  return texts.map((t) => {
    const trimmed = t.trim()
    const id = had.get(trimmed)
    if (id) return { id, text: trimmed }
    seq += 1
    goal.criteriaSeq = seq
    return { id: `${goal.id}.${seq}`, text: trimmed }
  })
}

const sameTexts = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

function applyOne(doc, edit, { by, now }) {
  switch (edit.op) {
    case "problem":
      doc.problem = edit.text.trim()
      return
    case "add-goal": {
      const goal = { id: edit.id, statement: edit.statement.trim(), why: text(edit.why) ? edit.why.trim() : null, criteria: [], criteriaSeq: 0, status: GOAL.active, version: 1, addedAt: now, by }
      goal.criteria = nextCriteria(goal, edit.criteria)
      doc.goals.push(goal)
      return
    }
    case "revise-goal": {
      const goal = doc.goals.find((g) => g.id === edit.id)
      let changed = false
      if (edit.statement !== undefined && edit.statement.trim() !== goal.statement) {
        goal.statement = edit.statement.trim()
        changed = true
      }
      if (edit.why !== undefined) goal.why = text(edit.why) ? edit.why.trim() : null
      if (edit.criteria !== undefined) {
        const next = nextCriteria(goal, edit.criteria)
        if (!sameTexts(next.map((c) => c.text), goal.criteria.map((c) => c.text))) changed = true
        goal.criteria = next
      }
      // Only what a check judges counts: a new reason leaves verdicts standing.
      if (changed) goal.version = (goal.version ?? 1) + 1
      return
    }
    case "drop-goal":
      doc.goals.find((g) => g.id === edit.id).status = GOAL.dropped
      return
    case "add": {
      const list = KINDS[edit.kind]
      const item = { id: edit.id, text: edit.text.trim(), at: now, by }
      if (list === "constraints") item.kind = edit.kind
      if (list === "decisions") item.why = text(edit.why) ? edit.why.trim() : null
      if (list === "questions") item.answer = null
      if (list === "findings") item.source = text(edit.source) ? edit.source.trim() : null
      if (!doc[list]) doc[list] = []
      doc[list].push(item)
      if (FRAMING.has(edit.kind)) doc.frame = (doc.frame ?? 0) + 1
      return
    }
    case "revise": {
      const found = find(doc, edit.id)
      const item = doc[found.list].find((x) => x.id === edit.id)
      const before = item.text
      item.text = edit.text.trim()
      if (found.list === "decisions" && edit.why !== undefined) item.why = text(edit.why) ? edit.why.trim() : null
      if (found.list === "findings" && edit.source !== undefined) item.source = text(edit.source) ? edit.source.trim() : null
      if (FRAMING.has(found.kind) && before !== item.text) doc.frame = (doc.frame ?? 0) + 1
      return
    }
    case "answer":
      doc.questions.find((q) => q.id === edit.id).answer = edit.text.trim()
      return
    case "remove": {
      const found = find(doc, edit.id)
      const index = doc[found.list].findIndex((x) => x.id === edit.id)
      doc[found.list].splice(index, 1)
      if (FRAMING.has(found.kind)) doc.frame = (doc.frame ?? 0) + 1
      return
    }
  }
}

/**
 * Apply `edits` to the brief inside a change, whole or not at all, and log
 * them. Returns the errors, empty when it applied. `by` is who: "person", or
 * the lead's session url when a person accepted its proposal (`proposal`).
 */
export function applyEdits(doc, edits, { by = "person", proposal = null, now = Date.now() } = {}) {
  writableBrief(doc)
  const errors = editErrors(doc, edits)
  if (errors.length) return errors
  for (const edit of edits) applyOne(doc, plain(edit), { by, now })
  if (!doc.log) doc.log = []
  doc.log.push({ by, at: now, proposal, edits: edits.map(plain) })
  return []
}

/** An edit as stored: its own fields, nothing undefined (automerge holds no undefined). */
function plain(edit) {
  return JSON.parse(JSON.stringify(edit))
}

// ---------------------------------------------------------------- proposals

/**
 * A proposal from the lead, inside a change: `id` is its call's id, so writing
 * it again adds nothing. Its edits must apply now; they are checked again when
 * a person accepts.
 */
export function propose(doc, { id, edits, why, by = null, turnId = null, now = Date.now() }) {
  writableBrief(doc)
  if ((doc.proposals ?? []).some((p) => p.id === id)) return []
  const errors = editErrors(doc, edits)
  if (errors.length) return errors
  if (!doc.proposals) doc.proposals = []
  doc.proposals.push({ id, edits: edits.map(plain), why: String(why ?? ""), status: PROPOSAL.open, by, turnId, at: now, decidedAt: null, note: null })
  return []
}

/**
 * A person decides an open proposal, inside a change. Accepting applies its
 * edits to the brief as it now stands; if they no longer apply, nothing
 * changes and the errors say why. Returns the errors, empty when it was
 * decided.
 */
export function decideProposal(doc, id, { accept, note = null, now = Date.now() }) {
  writableBrief(doc)
  const proposal = (doc.proposals ?? []).find((p) => p.id === id)
  if (!proposal) return [`No proposal '${id}' in this brief.`]
  if (proposal.status !== PROPOSAL.open) return [`That proposal was already ${proposal.status}.`]
  if (accept) {
    const errors = applyEdits(doc, JSON.parse(JSON.stringify(proposal.edits)), { by: proposal.by ?? "lead", proposal: id, now })
    if (errors.length) return errors
  }
  proposal.status = accept ? PROPOSAL.accepted : PROPOSAL.declined
  proposal.decidedAt = now
  proposal.note = note
  return []
}

/**
 * An agent's edits, as the brief takes them (BRIEF.md): findings and
 * questions it adds, revises or removes go in at once (`direct`); every other
 * edit is proposed, one proposal per item it touches (`proposals`, each a list
 * of the edits on that item, in order: an add-goal and a revise-goal of the
 * same goal are one proposal). Checked whole first, so either all of it can
 * be written or none: the errors say why not.
 */
export function agentEdits(brief, edits) {
  const errors = editErrors(brief, edits)
  if (errors.length) return { errors, direct: [], proposals: [] }
  const scratch = JSON.parse(JSON.stringify(brief))
  const direct = []
  const byItem = new Map()
  for (const edit of edits) {
    const kind = edit.op === "add" ? edit.kind : ["revise", "remove"].includes(edit.op) ? find(scratch, edit.id)?.kind : null
    applyOne(scratch, edit, { by: "check", now: 0 })
    if (AGENT_WRITES.has(kind)) {
      direct.push(edit)
      continue
    }
    const key = edit.op === "problem" ? "problem" : `item:${edit.id}`
    if (!byItem.has(key)) byItem.set(key, [])
    byItem.get(key).push(edit)
  }
  return { errors: [], direct, proposals: [...byItem.values()] }
}

/** One edit, in words. */
export function describeEdit(edit) {
  switch (edit.op) {
    case "problem":
      return `Problem: ${edit.text}`
    case "add-goal":
      return `Add goal ${edit.id}: ${edit.statement}${edit.criteria?.length ? ` — judged by: ${edit.criteria.join("; ")}` : ""}`
    case "revise-goal":
      return `Revise goal ${edit.id}: ${[edit.statement !== undefined ? edit.statement : null, edit.criteria ? `judged by: ${edit.criteria.join("; ")}` : null, edit.why !== undefined ? `why: ${edit.why}` : null].filter(Boolean).join(" — ")}`
    case "drop-goal":
      return `Drop goal ${edit.id}`
    case "add":
      return `Add ${edit.kind} ${edit.id}: ${edit.text}${edit.source ? ` (${edit.source})` : ""}`
    case "revise":
      return `Revise ${edit.id}: ${edit.text}`
    case "answer":
      return `Answer ${edit.id}: ${edit.text}`
    case "remove":
      return `Remove ${edit.id}`
    default:
      return JSON.stringify(edit)
  }
}

// ---------------------------------------------------------------- pursuit and checks

const isCheck = (step) => step?.kind === "check"

/** The steps of `plan` pursuing `goalId`, cancelled ones left out. */
export const pursuitOf = (plan, goalId) => (plan?.steps ?? []).filter((s) => s.goal === goalId && !isCheck(s) && s.status !== STEP.cancelled)

/** The check steps of `plan` for `goalId`, in plan order. */
export const checksOf = (plan, goalId) => (plan?.steps ?? []).filter((s) => isCheck(s) && s.goal === goalId)

const sameInputs = (a = {}, b = {}) => {
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => b[k] === a[k])
}

/** What a check started now would judge: each pursuing step and its version. */
const pursuitInputs = (pursuit) => Object.fromEntries(pursuit.map((s) => [s.id, s.version ?? 0]))

/**
 * Whether `plan` needs a check of `goalId` now, as `{ after }`, else null.
 *
 * Needed when the goal is active, every step pursuing it in this plan is done
 * and up to date, no check of it in this plan is pending or running, and no
 * check of it in this plan that ran to an end began on exactly this — the pursuit's steps and
 * their versions, the goal's version and the brief's frame — whether that
 * check succeeded or failed. So a check is needed only when a step finishes
 * or the brief changes, and each distinct thing to judge at most once.
 * `force` asks for one more whatever was judged, but still not while one is
 * pending or running.
 */
export function checkNeeded(brief, plan, goalId, { force = false } = {}) {
  const goal = goalOf(brief, goalId)
  if (!goal || goal.status === GOAL.dropped) return null
  const pursuit = pursuitOf(plan, goalId)
  if (!pursuit.length) return null
  const derived = states(plan)
  if (!pursuit.every((s) => derived.get(s.id) === STATE.done)) return null
  const checks = checksOf(plan, goalId)
  if (checks.some((c) => c.status === STEP.pending || c.status === STEP.running)) return null
  if (!force) {
    const inputs = pursuitInputs(pursuit)
    const judged = checks.some((c) => (c.status === STEP.done || c.status === STEP.failed) && c.check && c.check.goalVersion === goal.version && c.check.frame === (brief.frame ?? 0) && sameInputs(c.inputs ?? {}, inputs))
    if (judged) return null
  }
  return { after: pursuit.map((s) => s.id) }
}

/** The id of the next check of `goalId` in `plan`. */
export function nextCheckId(plan, goalId) {
  const taken = new Set((plan?.steps ?? []).map((s) => s.id))
  let n = checksOf(plan, goalId).length + 1
  const base = `check-${goalId}`.slice(0, 34)
  while (taken.has(`${base}-${n}`)) n++
  return `${base}-${n}`
}

/** A check step as stored. Its prompt is written when it starts, from the brief as it then stands (`checkPrompt`). */
export function checkStep(plan, goal, { after }) {
  return {
    id: nextCheckId(plan, goal.id),
    kind: "check",
    goal: goal.id,
    title: `Check: ${goal.statement.length > 60 ? `${goal.statement.slice(0, 57)}…` : goal.statement}`,
    prompt: "",
    after: [...after],
    where: "worker",
    tier: "deep",
    why: "An independent check of the goal's criteria, by a session that did none of the work.",
    status: STEP.pending,
  }
}

/** The key an evaluation is kept under in the brief: one per check. */
export function evaluationKey(planUrl, stepId) {
  const id = String(planUrl ?? "").replace(/^automerge:/, "").split("#")[0]
  return `${id}/${stepId}`
}

/**
 * The verdicts a check's `goal_verdict` call gave, made whole against the
 * criteria it was asked about: one per criterion, in the goal's order, an
 * unknown criterion left out and a missing one `unclear`.
 */
export function wholeVerdicts(criteria, input) {
  const given = new Map()
  for (const v of input?.verdicts ?? []) if (v && typeof v.criterion === "string") given.set(v.criterion, v)
  return (criteria ?? []).map((c) => {
    const v = given.get(c.id)
    const met = VERDICT.includes(v?.met) ? v.met : "unclear"
    return { criterion: c.id, met, evidence: v ? String(v.evidence ?? "") : "No verdict was given on this criterion." }
  })
}

/**
 * Record a check's evaluation in the brief, inside a change: set only if
 * unset, so two pages recording it write it once.
 */
export function recordEvaluation(doc, key, evaluation) {
  writableBrief(doc)
  if (!doc.evaluations) doc.evaluations = {}
  if (doc.evaluations[key]) return false
  doc.evaluations[key] = JSON.parse(JSON.stringify(evaluation))
  return true
}

/** Link a plan to the brief, inside a change, once. */
export function linkPlan(doc, planUrl) {
  writableBrief(doc)
  if (!doc.plans) doc.plans = []
  if (!doc.plans.includes(planUrl)) doc.plans.push(planUrl)
}

// ---------------------------------------------------------------- goal state

const allMet = (evaluation) => (evaluation?.verdicts ?? []).length > 0 && evaluation.verdicts.every((v) => v.met === "yes")

/**
 * Each goal's state and what it rests on, as a Map from goal id to
 * `{ state, planUrl, evaluation, pursuit, checks }`.
 *
 * `plans` is `[{ url, plan }]`, in the order the brief lists them. A goal's
 * state comes from the latest plan that pursues it; its evaluation is that
 * plan's latest check's.
 */
export function goalStates(brief, plans = []) {
  const out = new Map()
  for (const goal of brief?.goals ?? []) {
    if (goal.status === GOAL.dropped) {
      out.set(goal.id, { state: GOAL_STATE.dropped, planUrl: null, evaluation: null, pursuit: [], checks: [] })
      continue
    }
    const latest = [...plans].reverse().find(({ plan }) => pursuitOf(plan, goal.id).length || checksOf(plan, goal.id).length)
    if (!latest) {
      out.set(goal.id, { state: GOAL_STATE.open, planUrl: null, evaluation: null, pursuit: [], checks: [] })
      continue
    }
    const { url, plan } = latest
    const pursuit = pursuitOf(plan, goal.id)
    const checks = checksOf(plan, goal.id)
    const derived = states(plan)
    const lastCheck = checks.at(-1) ?? null
    const evaluation = lastCheck ? brief.evaluations?.[evaluationKey(url, lastCheck.id)] ?? null : null
    const base = { planUrl: url, evaluation, pursuit, checks }
    let state
    if (pursuit.some((s) => s.status === STEP.pending || s.status === STEP.running)) state = GOAL_STATE.pursuing
    else if (pursuit.some((s) => s.status === STEP.failed)) state = GOAL_STATE.failed
    else if (checks.some((c) => c.status === STEP.pending || c.status === STEP.running)) state = GOAL_STATE.checking
    else if (!lastCheck || lastCheck.status !== STEP.done) state = pursuit.length ? GOAL_STATE.unchecked : GOAL_STATE.open
    else if (!evaluation) state = GOAL_STATE.checking // finished; its verdict is being recorded
    else {
      const judgedNow =
        evaluation.goalVersion === goal.version &&
        evaluation.frame === (brief.frame ?? 0) &&
        pursuit.every((s) => derived.get(s.id) === STATE.done) &&
        sameInputs(evaluation.inputs ?? {}, pursuitInputs(pursuit))
      state = !judgedNow ? GOAL_STATE.stale : allMet(evaluation) ? GOAL_STATE.met : GOAL_STATE.unmet
    }
    out.set(goal.id, { state, ...base })
  }
  return out
}

/** The brief as the lead and the tools read it: everything in it, each goal's state, and what is waiting on a person. */
export function describeBrief(brief, url, plans = []) {
  const derived = goalStates(brief, plans)
  const lines = [`Brief: ${brief.title ?? "(untitled)"} (${url})`, ``, `Problem: ${brief.problem || "(not yet stated)"}`, ``, `## Goals`]
  if (!brief.goals?.length) lines.push(`(none yet)`)
  for (const goal of brief.goals ?? []) {
    const g = derived.get(goal.id)
    lines.push(``, `- [${g.state}] ${goal.id} (v${goal.version}): ${goal.statement}${goal.why ? ` — why: ${goal.why}` : ""}`)
    const verdicts = new Map((g.evaluation?.verdicts ?? []).map((v) => [v.criterion, v]))
    for (const c of goal.criteria) {
      const v = verdicts.get(c.id)
      lines.push(`  - ${c.id}: ${c.text}${v ? ` → ${v.met}${g.state === GOAL_STATE.stale ? " (stale)" : ""}: ${String(v.evidence).slice(0, 300)}` : ""}`)
    }
    if (g.planUrl) lines.push(`  pursued in ${g.planUrl}: ${g.pursuit.map((s) => `${s.id} (${s.status})`).join(", ") || "no steps"}${g.checks.length ? `; checks ${g.checks.map((c) => `${c.id} (${c.status})`).join(", ")}` : ""}`)
  }
  const section = (title, items, render) => {
    if (!items.length) return
    lines.push(``, `## ${title}`, ...items.map(render))
  }
  section("Constraints", (brief.constraints ?? []).filter((c) => c.kind === "constraint"), (c) => `- ${c.id}: ${c.text}`)
  section("Not part of this job", (brief.constraints ?? []).filter((c) => c.kind === "non-goal"), (c) => `- ${c.id}: ${c.text}`)
  section("Decisions", brief.decisions ?? [], (d) => `- ${d.id}: ${d.text}${d.why ? ` (because ${d.why})` : ""}`)
  section("Open questions", openQuestions(brief), (q) => `- ${q.id}: ${q.text}`)
  section("Answered", (brief.questions ?? []).filter((q) => q.answer != null), (q) => `- ${q.id}: ${q.text} → ${q.answer}`)
  section("Findings", brief.findings ?? [], (f) => `- ${f.id}: ${f.text}${f.source ? ` (${f.source})` : ""}`)
  const open = openProposals(brief)
  section("Proposals waiting on the person", open, (p) => `- ${p.id}: ${p.edits.map(describeEdit).join("; ")}`)
  const decided = (brief.proposals ?? []).filter((p) => p.status !== PROPOSAL.open).slice(-5)
  section("Recently decided", decided, (p) => `- ${p.id} ${p.status}${p.note ? ` (${p.note})` : ""}: ${p.edits.map(describeEdit).join("; ")}`)
  return lines.join("\n")
}

/** Steps whose duplicates a crossing left: every later step with an id an earlier one has. */
export function duplicateSteps(plan) {
  const seen = new Set()
  const later = []
  for (const [index, step] of (plan?.steps ?? []).entries()) {
    if (seen.has(step.id)) later.push(index)
    else seen.add(step.id)
  }
  return later
}

/** Remove the later duplicates, inside a change. Whether it removed any. */
export function dropDuplicates(doc) {
  const later = duplicateSteps(doc)
  for (const index of later.reverse()) doc.steps.splice(index, 1)
  return later.length > 0
}

