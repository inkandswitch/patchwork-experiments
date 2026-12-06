/**
 * The brief view (BRIEF.md): what a job is for, and how far the work has got
 * against it.
 *
 * The problem, goals with their state and their criteria's latest verdicts,
 * then constraints, decisions, questions and findings. A person edits any of
 * it here, through the same `applyEdits` the lead's draft is written with, so
 * versions move the same way whoever changes it.
 *
 * The lead's changes to what is agreed are a Patchwork draft of the brief
 * (workflow/brief-draft.js). On the brief, the view says what that draft
 * changes and opens it; in a draft — the lead's or anyone's — it marks what
 * the draft adds and changes against the brief and lists what it removes.
 * Merging and deleting are the Drafts sidebar's.
 *
 * Opening the view also drives the brief's running plans, as the workflow
 * view does, so checks are added and started while anyone has it open.
 */

import { goalStates, GOAL_STATE, GOAL_STATE_WORDS, applyEdits, changeBrief, openQuestions, isCurrentBrief, find, GOAL, diffBriefs, describeDiff } from "../workflow/brief.js"
import { askCheck, startLead } from "../workflow/brief-tools.js"
import { leadDraftOf } from "../workflow/brief-draft.js"
import { subscribe } from "../host/context.js"
import { PLAN } from "../workflow/plan.js"
import { letGo, getDriver } from "../workflow/driver.js"
import { drivePlanHere } from "../runners/page.js"
import { morph } from "./morph.js"
import { ensureStyles } from "./styles.js"

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

/** A goal's state, as the workflow view's step states colour it. */
const CARD_STATE = {
  [GOAL_STATE.pursuing]: "running",
  [GOAL_STATE.checking]: "running",
  [GOAL_STATE.met]: "done",
  [GOAL_STATE.unmet]: "failed",
  [GOAL_STATE.failed]: "failed",
  [GOAL_STATE.stale]: "stale",
  [GOAL_STATE.unchecked]: "needs-input",
  [GOAL_STATE.dropped]: "cancelled",
  [GOAL_STATE.open]: "waiting",
}

const MARK = { yes: "✓", no: "✗", unclear: "?" }

const MARK_WORDS = { added: "new in this draft", changed: "changed in this draft" }

const KIND_LABEL = { constraint: "Constraint", "non-goal": "Not part of this job", decision: "Decision", question: "Question", finding: "Finding" }

/** An id for something a person adds, from its words: unique in the brief. */
export function idFrom(brief, words, fallback = "item") {
  const base =
    String(words ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 3)
      .join("-")
      .slice(0, 32) || fallback
  let id = base
  for (let n = 2; find(brief, id); n++) id = `${base}-${n}`
  return id
}

export function BriefView(handle, element, { repo = globalThis.repo } = {}) {
  ensureStyles()
  const root = el("div", "patchwork-agent agent-workflow agent-brief")
  element.append(root)

  const plans = new Map() // planUrl -> { handle, off }
  let disposed = false
  let frame = null
  let editing = null // what a form is open for: "problem", "goal:<id>", "add-goal", "item:<id>", "add:<kind>", "answer:<id>"
  let errors = new Map() // where -> message, shown until the next action there

  // Drafts (workflow/brief-draft.js). `handle` is the brief as this view
  // shows it: in a draft, Patchwork backs it with the draft's copy under the
  // brief's own url. `base` is the brief itself, from the real repo.
  const drafts = {
    base: null, // the brief, not any draft of it
    checkout: null, // the drafts sidebar's selection doc ({ checkedOut }), when there is one
    lead: null, // { draft, clone } — the lead's open draft, when on the brief
    rootDoc: null, // the document the drafts sidebar is for
    listening: new Set(), // urls of draft documents this view re-renders on
    offs: [],
  }
  const sameDoc = (a, b) => !!a && !!b && String(a).split(/[/#]/)[0] === String(b).split(/[/#]/)[0]

  /**
   * Whether this view shows a draft rather than the brief: the drafts sidebar
   * says so when it is there, else the two differ.
   */
  function inDraft() {
    if (!drafts.base || drafts.base === handle) return false
    const checkedOut = drafts.checkout?.doc()?.checkedOut
    if (drafts.checkout && sameDoc(drafts.rootDoc, handle.url)) return !!checkedOut
    const a = handle.heads?.() ?? []
    const b = drafts.base.heads()
    return a.length !== b.length || a.some((h) => !b.includes(h))
  }

  /** Re-render when `h` changes, once per document. */
  function listen(h) {
    if (!h || drafts.listening.has(h.url)) return
    drafts.listening.add(h.url)
    const on = () => {
      renderSoon()
      refreshLead()
    }
    h.on("change", on)
    drafts.offs.push(() => h.off("change", on))
  }

  /** Find the lead's open draft again: on the brief, the one its lead (`sessionUrl`) has. */
  let leadToken = 0
  async function refreshLead() {
    const token = ++leadToken
    const base = drafts.base
    const lead = base?.doc()?.sessionUrl
    if (!base || !lead || inDraft()) {
      if (drafts.lead) (drafts.lead = null), renderSoon()
      return
    }
    const mainUrl = base.doc()?.["@patchwork"]?.mainDraftUrl
    if (mainUrl) repo.find(mainUrl).then(listen, () => {})
    const found = await leadDraftOf(repo, base, lead).catch(() => null)
    if (disposed || token !== leadToken) return
    if (found) {
      listen(found.draft)
      listen(found.clone)
    }
    if (found?.draft.url !== drafts.lead?.draft.url) {
      drafts.lead = found
      renderSoon()
    }
  }

  /** The brief itself, the drafts sidebar's selection, and the lead's draft. */
  function trackDrafts() {
    if (!repo) return
    repo.find(handle.url).then((base) => {
      if (disposed) return
      drafts.base = base
      if (base !== handle) listen(base)
      refreshLead()
      render()
    }, () => {})
    drafts.offs.push(
      subscribe(element, { type: "draft:root-doc" }, (url) => {
        drafts.rootDoc = url
        renderSoon()
      }),
      subscribe(element, { type: "draft:checked-out" }, (url) => {
        if (!url || drafts.checkout?.url === url) return
        repo.find(url).then((h) => {
          if (disposed) return
          drafts.checkout = h
          listen(h)
          refreshLead()
          renderSoon()
        }, () => {})
      })
    )
  }

  function renderSoon() {
    if (disposed || frame !== null) return
    const schedule = globalThis.requestAnimationFrame ?? ((fn) => setTimeout(fn, 16))
    frame = schedule(() => {
      frame = null
      render()
    })
  }

  const openDoc = (url) => root.dispatchEvent(new CustomEvent("patchwork:open-document", { detail: { url }, bubbles: true, composed: true }))

  /** Watch a plan, so goal states follow its steps. */
  function watchPlan(url) {
    if (!url || plans.has(url) || !repo) return
    const entry = { handle: null, off: () => {} }
    plans.set(url, entry)
    repo.find(url).then(
      (h) => {
        if (disposed) return
        entry.handle = h
        const onChange = () => {
          renderSoon()
          drive(url)
        }
        h.on("change", onChange)
        entry.off = () => h.off("change", onChange)
        render()
        drive(url)
      },
      () => {}
    )
  }

  /** Drive a running plan from this page too, as the workflow view does. */
  function drive(url) {
    const plan = plans.get(url)?.handle?.doc()
    if (!repo || disposed || plan?.status !== PLAN.running) return
    if (getDriver(url)?.holders.has(root)) return
    drivePlanHere(url, { repo, holder: root }).then(
      () => disposed && letGo(root),
      () => {}
    )
  }

  const loadedPlans = () => {
    const brief = handle.doc()
    return (brief?.plans ?? []).map((url) => ({ url, plan: plans.get(url)?.handle?.doc() })).filter((p) => p.plan)
  }

  // ------------------------------------------------------------ building

  function build(out) {
    const brief = handle.doc()
    if (!brief?.goals) {
      out.append(el("p", "agent-hint", "This brief is empty."))
      return
    }
    for (const url of brief.plans ?? []) watchPlan(url)
    const current = isCurrentBrief(brief)
    const derived = goalStates(brief, loadedPlans())

    // Header: name, how far it has got, the discussion and the work.
    const header = el("header", "agent-wf-header")
    const titleRow = el("div", "cluster")
    titleRow.append(el("h2", null, brief.title || "Brief"))
    header.append(titleRow)
    const active = brief.goals.filter((g) => g.status !== GOAL.dropped)
    const met = active.filter((g) => derived.get(g.id)?.state === GOAL_STATE.met).length
    header.append(
      el(
        "p",
        "agent-wf-summary",
        [`${met}/${active.length} goals met`, openQuestions(brief).length ? `${openQuestions(brief).length} open question${openQuestions(brief).length === 1 ? "" : "s"}` : null]
          .filter(Boolean)
          .join(" · ")
      )
    )
    if (!current) header.append(el("p", "agent-wf-error", "This brief was made by another version of the agent; it is shown as it is."))
    const buttons = el("div", "cluster")
    buttons.append(button(brief.sessionUrl ? "Discuss" : "Discuss with the agent", "discuss"))
    ;(brief.plans ?? []).forEach((url, i) => {
      const plan = plans.get(url)?.handle?.doc()
      const b = el("button", null, plan?.title ? `Workflow: ${plan.title}` : `Workflow ${i + 1}`)
      b.dataset.bvOpen = url
      buttons.append(b)
    })
    header.append(buttons)
    out.append(header)

    // Drafts: this one against the brief, or the lead's waiting.
    const diff = inDraft() ? diffBriefs(drafts.base.doc(), brief) : null
    if (diff) out.append(draftSection(diff))
    else if (drafts.lead) {
      const section = leadDraftSection()
      if (section) out.append(section)
    }
    const markOf = (key, node) => {
      const mark = diff?.marks.get(key)
      if (!mark) return node
      node.dataset.diff = mark
      node.prepend(el("span", "agent-brief-diff", MARK_WORDS[mark]))
      return node
    }

    // The problem.
    const problem = el("section", "agent-brief-section")
    problem.append(el("h3", null, "Problem"))
    if (editing === "problem") problem.append(form("problem", [["text", brief.problem ?? "", true]]))
    else {
      problem.append(markOf("problem", el("p", "agent-brief-problem", brief.problem || "Not stated yet.")))
      if (current) problem.append(button("Edit", "edit", "problem"))
    }
    showError(problem, "problem")
    out.append(problem)

    // Goals.
    const goals = el("section", "agent-brief-section")
    goals.append(el("h3", null, "Goals"))
    if (!brief.goals.length) goals.append(el("p", "agent-hint", "No goals yet. The agent drafts them from the discussion, or add one here."))
    for (const goal of brief.goals) goals.append(markOf(`goal:${goal.id}`, goalCard(brief, goal, derived.get(goal.id), current)))
    if (current) {
      if (editing === "add-goal") goals.append(form("add-goal", [["statement", "", false, "What will be true when it is met"], ["criteria", "", true, "How someone who did none of the work will tell, one per line"]]))
      else goals.append(button("Add a goal", "edit", "add-goal"))
    }
    showError(goals, "add-goal")
    out.append(goals)

    // Constraints, non-goals, decisions, questions.
    const frame = el("section", "agent-brief-section")
    frame.append(el("h3", null, "Constraints, decisions, questions and findings"))
    const items = [...(brief.constraints ?? []).map((c) => [c.kind, c]), ...(brief.decisions ?? []).map((d) => ["decision", d]), ...(brief.questions ?? []).map((q) => ["question", q]), ...(brief.findings ?? []).map((f) => ["finding", f])]
    if (!items.length) frame.append(el("p", "agent-hint", "None yet."))
    const list = el("ul", "agent-brief-items")
    for (const [kind, item] of items) list.append(markOf(`item:${item.id}`, itemRow(kind, item, current)))
    frame.append(list)
    if (current) {
      const adders = el("div", "cluster")
      for (const kind of Object.keys(KIND_LABEL)) {
        if (editing === `add:${kind}`) frame.append(form(`add:${kind}`, kind === "finding" ? [["text", "", true, "What was found out"], ["source", "", false, "Where from: a URL or a document's automerge: URL"]] : [["text", "", true, KIND_LABEL[kind]]]))
        else adders.append(button(`Add ${KIND_LABEL[kind].toLowerCase()}`, "edit", `add:${kind}`))
      }
      frame.append(adders)
    }
    for (const kind of Object.keys(KIND_LABEL)) showError(frame, `add:${kind}`)
    out.append(frame)

  }

  /** In a draft: what it is, what it changes against the brief, and the way back. */
  function draftSection({ marks, removed }) {
    const section = el("section", "agent-brief-section agent-brief-draft")
    section.dataset.key = "draft"
    const n = marks.size + removed.length
    section.append(
      el("p", null, `This is a draft of the brief. Nothing here is in the brief until the draft is merged — merge it or delete it in Drafts.${n ? ` It changes ${n} thing${n === 1 ? "" : "s"}, marked below.` : " It changes nothing yet."}`)
    )
    if (removed.length) {
      const list = el("ul", "agent-brief-items")
      for (const r of removed) {
        const li = el("li", "agent-brief-item")
        li.dataset.diff = "removed"
        li.append(el("span", "agent-brief-diff", "removed in this draft"), el("span", null, ` ${r.kind === "goal" ? "Goal" : (KIND_LABEL[r.kind] ?? r.kind)}: ${r.text}`))
        list.append(li)
      }
      section.append(list)
    }
    if (canCheckOut()) section.append(button("Back to the brief", "checkout", ""))
    return section
  }

  /** On the brief: the lead's open draft, what it changes, and the way in. */
  function leadDraftSection() {
    const { draft, clone } = drafts.lead
    const lines = describeDiff(drafts.base.doc(), clone.doc())
    if (!lines.length) return null
    const section = el("section", "agent-brief-section agent-brief-draft")
    section.dataset.key = "lead-draft"
    section.append(el("h3", null, `The agent's draft: ${draft.doc()?.name ?? "Draft"}`))
    const list = el("ul", "agent-brief-edits")
    for (const line of lines) list.append(el("li", null, line.replace(/^- /, "")))
    section.append(list)
    if (canCheckOut()) section.append(button("Open the draft", "checkout", draft.url))
    else section.append(el("p", "agent-hint", "Open it from the brief's Drafts to edit, merge or delete it."))
    return section
  }

  function goalCard(brief, goal, g, current) {
    const card = el("article", "agent-wf-step agent-brief-goal")
    card.dataset.key = `goal:${goal.id}`
    card.dataset.state = CARD_STATE[g?.state] ?? "waiting"
    const head = el("div", "agent-wf-step-head")
    head.append(el("span", "agent-wf-chip", GOAL_STATE_WORDS[g?.state] ?? g?.state ?? ""), el("strong", null, goal.statement))
    card.append(head)
    const meta = el("div", "agent-wf-meta")
    meta.append(el("span", "agent-wf-badge", goal.id), el("span", "agent-wf-badge", `version ${goal.version}`))
    card.append(meta)
    if (goal.why) card.append(el("p", "agent-wf-why", goal.why))

    if (editing === `goal:${goal.id}`) {
      card.append(form(`goal:${goal.id}`, [["statement", goal.statement, false], ["criteria", goal.criteria.map((c) => c.text).join("\n"), true]]))
      showError(card, `goal:${goal.id}`)
      return card
    }

    const verdicts = new Map((g?.evaluation?.verdicts ?? []).map((v) => [v.criterion, v]))
    const criteria = el("ul", "agent-brief-criteria")
    for (const c of goal.criteria) {
      const li = el("li")
      const v = verdicts.get(c.id)
      const mark = el("span", "agent-brief-mark", v ? MARK[v.met] : "·")
      if (v) mark.dataset.met = g.state === GOAL_STATE.stale ? "stale" : v.met
      li.append(mark, el("span", null, ` ${c.text}`))
      if (v?.evidence) {
        const details = el("details", "agent-brief-evidence")
        details.append(el("summary", null, "evidence"), el("p", null, v.evidence))
        li.append(details)
      }
      criteria.append(li)
    }
    card.append(criteria)
    if (g?.evaluation?.summary) card.append(el("p", "agent-wf-activity", g.evaluation.summary))
    if (g?.state === GOAL_STATE.stale) card.append(el("p", "agent-wf-stale", "These verdicts were for an earlier version of the goal, other constraints, or work that has been redone since."))
    if (g?.pursuit?.length) card.append(el("p", "agent-wf-after", `pursued by ${g.pursuit.map((s) => `${s.title} (${s.status})`).join(", ")}`))

    const row = el("div", "cluster")
    if (current && !inDraft() && [GOAL_STATE.met, GOAL_STATE.unmet, GOAL_STATE.stale, GOAL_STATE.unchecked].includes(g?.state)) row.append(button("Check again", "check", goal.id))
    if (g?.evaluation?.sessionUrl) {
      const b = el("button", "agent-wf-open", "Open the check")
      b.dataset.bvOpen = g.evaluation.sessionUrl
      row.append(b)
    }
    if (current && goal.status !== GOAL.dropped) row.append(button("Edit", "edit", `goal:${goal.id}`), button("Drop", "drop", goal.id))
    card.append(row)
    showError(card, `goal:${goal.id}`)
    return card
  }

  function itemRow(kind, item, current) {
    const li = el("li", "agent-brief-item")
    li.dataset.key = `item:${item.id}`
    if (editing === `item:${item.id}`) {
      li.append(form(`item:${item.id}`, [["text", item.text, true]]))
      showError(li, `item:${item.id}`)
      return li
    }
    if (editing === `answer:${item.id}`) {
      li.append(el("span", null, item.text), form(`answer:${item.id}`, [["text", item.answer ?? "", true, "The answer"]]))
      showError(li, `answer:${item.id}`)
      return li
    }
    const open = kind === "question" && item.answer == null
    li.append(el("span", "agent-wf-badge", open ? "Open question" : KIND_LABEL[kind]), el("span", null, ` ${item.text}`))
    if (kind === "decision" && item.why) li.append(el("span", "agent-wf-why", ` — because ${item.why}`))
    if (kind === "question" && item.answer != null) li.append(el("span", "agent-wf-why", ` → ${item.answer}`))
    if (kind === "finding" && item.source) li.append(el("span", "agent-wf-why", ` — from ${item.source}`))
    if (current) {
      if (kind === "question") li.append(button(open ? "Answer" : "Change answer", "edit", `answer:${item.id}`))
      li.append(button("Edit", "edit", `item:${item.id}`), button("Remove", "remove", item.id))
    }
    showError(li, `item:${item.id}`)
    return li
  }

  /** A form of named fields; `[name, value, multiline, placeholder]`. Save reads them back. */
  function form(key, fields) {
    const node = el("div", "agent-brief-form")
    node.dataset.bvForm = key
    for (const [name, value, multiline, placeholder] of fields) {
      const input = el(multiline ? "textarea" : "input")
      input.name = name
      input.value = value
      if (placeholder) input.placeholder = placeholder
      if (multiline) input.rows = Math.max(2, String(value).split("\n").length)
      node.append(input)
    }
    const row = el("div", "cluster")
    row.append(button("Save", "save", key), button("Cancel", "cancel", key))
    node.append(row)
    return node
  }

  function button(label, action, arg = null) {
    const b = el("button", null, label)
    b.dataset.bvAction = action
    if (arg != null) b.dataset.bvArg = arg
    return b
  }

  function showError(node, where) {
    const message = errors.get(where)
    if (message) node.append(el("p", "agent-wf-error", message))
  }

  /**
   * Bring the view up to date. A change that arrives while the person types
   * waits for them to stop; one their own click made (`force`) does not —
   * clicking a button does not move focus out of a field in every browser.
   */
  function render({ force = false } = {}) {
    if (disposed) return
    if (!force && typing()) {
      held = true
      return
    }
    held = false
    const out = document.createDocumentFragment()
    build(out)
    morph(root, out)
  }

  // ------------------------------------------------------------ acting

  /** Apply a person's edits; an error is shown where it happened. True when it applied. */
  function personEdit(where, edits) {
    let found = []
    try {
      changeBrief(handle, (d) => {
        found = applyEdits(d, edits, { by: "person" })
      })
    } catch (err) {
      found = [err.message]
    }
    if (found.length) errors.set(where, found.join(" "))
    else errors.delete(where)
    return !found.length
  }

  const fieldsOf = (key) => {
    const node = root.querySelector(`[data-bv-form="${key}"]`)
    const values = {}
    for (const input of node?.querySelectorAll("input, textarea") ?? []) values[input.name] = input.value
    return values
  }
  const lines = (text) => String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean)

  function save(key) {
    const brief = handle.doc()
    const v = fieldsOf(key)
    let ok = false
    if (key === "problem") ok = personEdit(key, [{ op: "problem", text: v.text }])
    else if (key === "add-goal") ok = personEdit(key, [{ op: "add-goal", id: idFrom(brief, v.statement, "goal"), statement: v.statement, criteria: lines(v.criteria) }])
    else if (key.startsWith("goal:")) ok = personEdit(key, [{ op: "revise-goal", id: key.slice(5), statement: v.statement, criteria: lines(v.criteria) }])
    else if (key.startsWith("item:")) ok = personEdit(key, [{ op: "revise", id: key.slice(5), text: v.text }])
    else if (key.startsWith("answer:")) ok = personEdit(key, [{ op: "answer", id: key.slice(7), text: v.text }])
    else if (key.startsWith("add:")) {
      const kind = key.slice(4)
      ok = personEdit(key, [{ op: "add", kind, id: idFrom(brief, v.text, kind), text: v.text, ...(kind === "finding" && v.source?.trim() ? { source: v.source.trim() } : {}) }])
    }
    if (ok) editing = null
    render()
  }

  async function discuss() {
    const brief = handle.doc()
    if (brief.sessionUrl) return openDoc(brief.sessionUrl)
    if (!repo) return
    const session = await startLead(repo, handle.url, { title: brief.title ? `Brief: ${brief.title}` : null })
    openDoc(session.url)
  }

  async function check(goalId) {
    try {
      const { planUrl } = await askCheck(repo, handle.url, goalId)
      errors.delete(`goal:${goalId}`)
      watchPlan(planUrl)
      const driver = await drivePlanHere(planUrl, { repo, holder: root })
      driver.kick()
    } catch (err) {
      errors.set(`goal:${goalId}`, err.message)
    }
    render()
  }

  /** Whether this view may switch drafts: the drafts sidebar is there, and it is for this brief. */
  const canCheckOut = () => !!drafts.checkout && sameDoc(drafts.rootDoc, handle.url)

  /** Check out a draft of this brief (`""` for the brief itself), as the Drafts sidebar does. */
  function checkout(url) {
    if (!canCheckOut()) return
    drafts.checkout?.change((d) => {
      d.checkedOut = url || null
      d.at = null
    })
  }

  const actions = {
    edit: (arg) => {
      editing = arg
      render()
      root.querySelector(`[data-bv-form="${arg}"] input, [data-bv-form="${arg}"] textarea`)?.focus()
    },
    cancel: (arg) => {
      editing = null
      errors.delete(arg)
      render()
    },
    save,
    checkout,
    drop: (id) => personEdit(`goal:${id}`, [{ op: "drop-goal", id }]) && render(),
    remove: (id) => personEdit(`item:${id}`, [{ op: "remove", id }]) && render(),
    check,
    discuss,
  }

  const onClick = (event) => {
    const target = event.target?.closest?.("[data-bv-action], [data-bv-open]")
    if (!target || !root.contains(target)) return
    event.preventDefault()
    if (target.dataset.bvOpen) return openDoc(target.dataset.bvOpen)
    const done = actions[target.dataset.bvAction]?.(target.dataset.bvArg ?? null)
    Promise.resolve(done).then(() => render({ force: true }))
  }
  root.addEventListener("click", onClick)

  function typing() {
    const active = root.ownerDocument?.activeElement
    return !!active && root.contains(active) && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")
  }
  let held = false
  const onFocusOut = () => {
    if (held) setTimeout(() => !typing() && render(), 0)
  }
  root.addEventListener("focusout", onFocusOut)

  const onChange = () => {
    render()
    refreshLead()
  }
  handle.on("change", onChange)
  trackDrafts()
  render()

  return () => {
    disposed = true
    handle.off("change", onChange)
    root.removeEventListener("click", onClick)
    root.removeEventListener("focusout", onFocusOut)
    for (const entry of plans.values()) entry.off()
    for (const off of drafts.offs) off()
    letGo(root)
    root.remove()
  }
}
