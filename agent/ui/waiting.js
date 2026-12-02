/**
 * Steps waiting on you, shown where you are looking.
 *
 * A workflow's steps run in sessions nobody has open, so a permission one
 * needs or a question it asks would otherwise wait unseen. The orchestrator's
 * view lists them above its transcript (`watchWaiting` follows the workflows
 * the session started, down to their running steps), and the workflow view
 * shows them on the step's card. Either way they are answered right there:
 * the same decide/answerQuestion a step's own view would use.
 */

import { decide, answerQuestion } from "../kernel/loop.js"
import { handleStore } from "../kernel/store.js"
import { approvalOf, drawApproval } from "./approval.js"
import { waitingIn, budgetWaiting } from "../workflow/waiting.js"
import { STEP, RESUME_AMOUNTS, resumePlan, changePlan } from "../workflow/plan.js"
import { budgetAmount, liftBudget, liftAmounts, dollars } from "../session/usage.js"
import { drivePlanHere, askFor } from "../runners/page.js"
import { morph } from "./morph.js"


function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

/**
 * Follow a session's workflows and their running steps.
 * `items()` is everything waiting now; `onChange` fires when that may differ.
 */
export function watchWaiting(repo, sessionHandle, onChange) {
  const watched = new Map() // url -> { handle, off }
  let disposed = false

  function watch(url) {
    if (!url || watched.has(url) || !repo) return
    const entry = { handle: null, off: () => {} }
    watched.set(url, entry)
    Promise.resolve(repo.find(url)).then(
      (handle) => {
        if (disposed) return
        entry.handle = handle
        const listener = () => { refresh(); onChange() }
        handle.on("change", listener)
        entry.off = () => handle.off("change", listener)
        refresh()
        onChange()
      },
      () => {}
    )
  }

  const plans = () =>
    (sessionHandle.doc()?.made ?? []).filter((m) => m.kind === "agent-workflow").map((m) => m.url)

  /** Start following anything new: a workflow just started, a step just begun. */
  function refresh() {
    for (const url of plans()) {
      watch(url)
      const plan = watched.get(url)?.handle?.doc()
      for (const step of plan?.steps ?? []) if (step.status === STEP.running) watch(step.sessionUrl)
    }
  }

  function items() {
    const out = []
    for (const url of plans()) {
      const plan = watched.get(url)?.handle?.doc()
      const budget = budgetWaiting(plan, url, watched.get(url)?.handle)
      if (budget) out.push({ ...budget, repo })
      for (const step of plan?.steps ?? []) {
        if (step.status !== STEP.running) continue
        const handle = watched.get(step.sessionUrl)?.handle
        for (const item of waitingIn(handle?.doc())) {
          out.push({ ...item, handle, planTitle: plan.title, stepId: step.id, stepTitle: step.title, sessionUrl: step.sessionUrl })
        }
      }
    }
    return out
  }

  refresh()
  return {
    items,
    refresh,
    dispose() {
      disposed = true
      for (const entry of watched.values()) entry.off()
      watched.clear()
    },
  }
}

/**
 * An answer, an approval or a lifted budget is a write of work: the session's
 * work is asked for at once (runners/page.js askFor), with the page's repo.
 */
function askAfter(item) {
  const repo = item.repo ?? globalThis.repo ?? null
  const url = item.handle?.url ?? item.sessionUrl ?? null
  if (repo && url) askFor(repo, url).catch?.(() => {})
}

/**
 * One waiting item, answerable in place.
 *
 *   item     from watchWaiting, or { ...waitingIn(doc)[i], handle, stepTitle, sessionUrl }
 *   onOpen   (url) => open the step's session
 *   holder   the view a Resume drives the plan for, until it lets go (runners/page.js drivePlanHere)
 */
export function renderWaitingItem(item, { onOpen = null, subject = null, splice = null, showStep = true, holder = null } = {}) {
  if (item.kind === "budget" && item.scope === "session") return renderLiftItem(item, { onOpen, showStep, splice })
  if (item.kind === "budget") return renderBudgetItem(item, { onOpen, showStep, holder })

  const node = el("div", "agent-waiting-item")
  node.dataset.kind = item.kind
  const store = () => handleStore(item.handle, splice)
  if (showStep) node.append(el("p", "agent-waiting-step", `${item.stepTitle}${item.planTitle ? ` · ${item.planTitle}` : ""}`))

  let actions
  if (item.kind === "approval") {
    // Asked in brief, as the call's own card asks in full (ui/approval.js).
    const drawn = drawApproval(approvalOf(item, { brief: true, subject }), (decision) => {
      decide(store(), item.callId, decision)
      askAfter(item)
    })
    node.append(...drawn.nodes)
    actions = drawn.actions
  } else {
    node.append(el("p", "agent-waiting-question", item.question))
    actions = el("div", "cluster")
    for (const option of item.options ?? []) {
      const button = el("button", null, option.label)
      if (option.detail) button.title = option.detail
      button.addEventListener("click", (event) => {
        event.preventDefault()
        answerQuestion(store(), item.callId, option.label)
        askAfter(item)
      })
      actions.append(button)
    }
    const input = document.createElement("input")
    input.type = "text"
    input.placeholder = "Answer…"
    const send = el("button", null, "Answer")
    const submit = () => {
      if (!input.value.trim()) return
      answerQuestion(store(), item.callId, input.value)
      askAfter(item)
    }
    send.addEventListener("click", (event) => {
      event.preventDefault()
      submit()
    })
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault()
        submit()
      }
    })
    actions.append(input, send)
    node.append(actions)
  }
  if (onOpen && item.sessionUrl) actions.append(opener("Open session", () => onOpen(item.sessionUrl)))
  return node
}

/** A button that opens something elsewhere. */
function opener(label, open) {
  const button = el("button", null, label)
  button.addEventListener("click", (event) => {
    event.preventDefault()
    open()
  })
  return button
}

/**
 * A workflow paused for its budget: what it spent, what is waiting, and
 * Resume with a little more or a lot more. Resuming is a person's decision,
 * made here or in the workflow view; no agent tool can do it.
 */
export function renderBudgetItem(item, { onOpen = null, showStep = true, holder = null } = {}) {
  const node = el("div", "agent-waiting-item")
  node.dataset.kind = "budget"
  if (showStep && item.planTitle) node.append(el("p", "agent-waiting-step", item.planTitle))
  node.append(el("p", null, describeBudget(item)))
  const actions = el("div", "cluster")
  for (const amount of RESUME_AMOUNTS) {
    const resume = el("button", null, `Resume with $${amount} more`)
    if (amount === RESUME_AMOUNTS[0]) resume.dataset.variant = "primary"
    resume.addEventListener("click", async (event) => {
      event.preventDefault()
      try {
        if (item.planHandle) changePlan(item.planHandle, (d) => resumePlan(d, amount))
      } catch (err) {
        // A plan of another version is left alone (workflow/plan.js writable), and says why.
        node.replaceChildren(el("p", null, err?.message ?? String(err)))
        return
      }
      // A driver must be running for anything to start: the plan view starts
      // one, and so does this, for a person who never opened it, held by the
      // view this is in.
      if (item.repo && item.planUrl) {
        drivePlanHere(item.planUrl, { repo: item.repo, holder }).catch(() => {})
      }
    })
    actions.append(resume)
  }
  if (onOpen && item.planUrl) actions.append(opener("Open workflow", () => onOpen(item.planUrl)))
  node.append(actions)
  return node
}

/**
 * A session — a workflow step, or any session given a budget — that stopped
 * for its budget: what it spent, and Give more, as a permission is answered.
 */
export function renderLiftItem(item, { onOpen = null, showStep = true, splice = null } = {}) {
  const node = el("div", "agent-waiting-item")
  node.dataset.kind = "budget"
  if (showStep && item.stepTitle) node.append(el("p", "agent-waiting-step", `${item.stepTitle}${item.planTitle ? ` · ${item.planTitle}` : ""}`))
  node.append(el("p", null, describeBudget(item)))
  const actions = el("div", "cluster")
  liftAmounts(item.limit, item.unit).forEach((amount, i) => {
    const grant = item.unit === "tokens" ? `${amount.toLocaleString("en")} more tokens` : `${dollars(amount)} more`
    const give = el("button", null, `Give ${grant}`)
    if (i === 0) give.dataset.variant = "primary"
    give.addEventListener("click", (event) => {
      event.preventDefault()
      let granted = false
      handleStore(item.handle, splice).change((d) => {
        if (!waitingIn(d).some(w => w.kind === "budget" && w.callId === item.callId && w.unit === item.unit)) return
        liftBudget(d, amount, item.unit)
        granted = true
      })
      if (granted) askAfter(item)
    })
    actions.append(give)
  })
  if (onOpen && item.sessionUrl) actions.append(opener("Open session", () => onOpen(item.sessionUrl)))
  node.append(actions)
  return node
}

/** One line on a spent budget: a session's, or a whole workflow's. */
export function describeBudget({ spent, limit, notStarted, stopped = 0, ask: askFor = null, scope, unit, listPrice = false }) {
  if (scope === "session" && unit === "tokens") {
    return `Used ${spent.toLocaleString("en")} of ${budgetAmount(limit, unit)} in this Patchwork session. Give more to resume. Tokens include cached input. Your ChatGPT plan has its own allowance.`
  }
  if (scope === "session" && listPrice) {
    return `Used ${dollars(spent)} of its ${dollars(limit)} budget, at list prices: what this use would cost by the token. Your ChatGPT plan pays and has its own allowance. Give more to resume.`
  }
  if (scope === "session") return `Spent its ${dollars(limit)} budget (${dollars(spent)}) and stopped part-way. It carries on from there if it is given more.`

  const money = `${dollars(spent)} of ${dollars(limit)}`
  const blocked = [
    notStarted ? `${notStarted} step${notStarted === 1 ? "" : "s"} waiting to start` : null,
    stopped ? `${stopped} stopped part-way` : null,
  ].filter(Boolean)
  const ask = askFor ? ` The orchestrator wants to give ${askFor.stepTitle ?? askFor.stepId} ${dollars(askFor.need)} more${askFor.why ? `: ${askFor.why}` : ""}.` : ""
  return `The workflow has spent its whole budget (${money}, orchestrator included), so ${blocked.join(" and ") || "nothing more can run"}.${ask} Resume raises the budget to what has been spent plus the amount you pick; the orchestrator then decides how to spend it.`
}

/**
 * The strip above the orchestrator's transcript. Empty, it is hidden.
 *
 * Morphed into `container` (ui/morph.js), each item keyed by its call and kept
 * whole, since it brings its own listeners: an item whose markup has not
 * changed is the same node, so an answer half-typed in it survives every
 * other change to the documents behind the strip.
 */
export function renderWaiting(container, items, options = {}) {
  container.hidden = !items.length
  const out = document.createDocumentFragment()
  if (items.length) out.append(el("p", "agent-waiting-title", `Waiting on you in workflow steps (${items.length})`))
  for (const item of items) {
    const node = renderWaitingItem(item, options)
    node.dataset.key = `waiting:${item.sessionUrl ?? item.planUrl ?? ""}:${item.callId}`
    node.dataset.morph = "whole"
    out.append(node)
  }
  morph(container, out)
}
