/**
 * The brief view (BRIEF.md): what a person sees and does — the lead's draft
 * and any draft against the brief, goals with their state and verdicts, edits
 * through the same applyEdits the lead's draft is written with, Check again,
 * and Discuss.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { BriefView, idFrom } from "./brief-view.js"
import { initBrief, applyEdits, recordEvaluation, evaluationKey, linkPlan } from "../workflow/brief.js"
import { openLeadDraft } from "../workflow/brief-draft.js"
import { initPlan, STEP, PLAN } from "../workflow/plan.js"
import { _resetDrivers } from "../workflow/driver.js"
import { _reset as resetRunners } from "../runners/page.js"
import { _resetIds } from "../session/schema.js"

await initSubduction()

const tick = () => new Promise((resolve) => setTimeout(resolve, 30))
beforeEach(() => { document.body.replaceChildren(); _resetIds(); resetRunners() })
afterEach(() => _resetDrivers())

const GOAL = { op: "add-goal", id: "bank", statement: "The bank is sized", criteria: ["Capacity covers the load", "A report says so"] }

function setup(edits = [], over = () => {}) {
  const repo = new Repo({ network: [] })
  const brief = repo.create({})
  brief.change((d) => {
    initBrief(d, { title: "Battery" })
    if (edits.length) applyEdits(d, edits, { now: 1 })
    over(d)
  })
  const element = document.createElement("div")
  document.body.append(element)
  const opened = []
  element.addEventListener("patchwork:open-document", (e) => opened.push(e.detail.url))
  const cleanup = BriefView(brief, element, { repo })
  return { repo, brief, element, cleanup, opened }
}

const click = (element, label) => {
  const button = [...element.querySelectorAll("button")].find((b) => b.textContent === label)
  if (!button) throw new Error(`no button "${label}" in: ${[...element.querySelectorAll("button")].map((b) => b.textContent).join(" | ")}`)
  button.click()
}

describe("the brief view", () => {
  /**
   * The drafts sidebar's providers, as the view asks them: the document they
   * are for and the selection doc. Answers `patchwork:subscribe` for those two.
   */
  function draftsProvider(repo, rootUrl) {
    const checkout = repo.create({ checkedOut: null })
    const answer = (event) => {
      const { selector, port } = event.detail
      const value = selector.type === "draft:root-doc" ? rootUrl : selector.type === "draft:checked-out" ? checkout.url : undefined
      if (value === undefined) return
      event.stopPropagation()
      port.postMessage({ type: "change", value })
    }
    document.body.addEventListener("patchwork:subscribe", answer)
    return { checkout, stop: () => document.body.removeEventListener("patchwork:subscribe", answer) }
  }

  /** A handle on `brief` as Patchwork gives a view in a draft: the brief's url, backed by the draft's copy. */
  const inDraft = (brief, clone) => ({
    url: brief.url,
    documentId: brief.documentId,
    doc: () => clone.doc(),
    heads: () => clone.heads(),
    change: (fn) => clone.change(fn),
    on: (e, f) => clone.on(e, f),
    off: (e, f) => clone.off(e, f),
  })

  it("on the brief: the lead's draft, what it changes, and Open the draft checks it out", async () => {
    const { repo, brief, element, cleanup } = setup([{ op: "add", kind: "decision", id: "pavers", text: "Pavers" }], (d) => (d.sessionUrl = "automerge:lead"))
    cleanup()
    const provider = draftsProvider(repo, brief.url)
    const { draft, clone } = await openLeadDraft(repo, brief, "automerge:lead")
    clone.change((d) => applyEdits(d, [GOAL, { op: "remove", id: "pavers" }], { by: "automerge:lead" }))
    const again = document.createElement("div")
    document.body.append(again)
    BriefView(brief, again, { repo })
    await tick()
    await tick()
    expect(again.textContent).toContain("The agent's draft: The agent's draft 1")
    expect(again.textContent).toContain("added goal bank: The bank is sized")
    expect(again.textContent).toContain("removed decision pavers: Pavers")
    // Nothing of it is in the brief.
    expect(brief.doc().goals).toEqual([])
    click(again, "Open the draft")
    await tick()
    expect(provider.checkout.doc().checkedOut).toBe(draft.url)
    provider.stop()
  })

  it("without the drafts sidebar, the lead's draft is shown and the way to it said", async () => {
    const { repo, brief, element } = setup([], (d) => (d.sessionUrl = "automerge:lead"))
    const { clone } = await openLeadDraft(repo, brief, "automerge:lead")
    clone.change((d) => applyEdits(d, [{ op: "problem", text: "Power for a week off-grid" }], { by: "automerge:lead" }))
    await tick()
    await tick()
    expect(element.textContent).toContain("problem changed: Power for a week off-grid")
    expect(element.textContent).toContain("Open it from the brief's Drafts")
    expect([...element.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Open the draft")
  })

  it("in a draft: what it adds and changes is marked, what it removes listed; edits go to the draft; Back to the brief", async () => {
    const repo = new Repo({ network: [] })
    const brief = repo.create({})
    brief.change((d) => {
      initBrief(d, { title: "Battery", sessionUrl: "automerge:lead" })
      applyEdits(d, [GOAL, { op: "add", kind: "constraint", id: "lfp", text: "LFP only" }, { op: "add", kind: "decision", id: "pavers", text: "Pavers" }], { now: 1 })
    })
    const provider = draftsProvider(repo, brief.url)
    const { draft, clone } = await openLeadDraft(repo, brief, "automerge:lead")
    clone.change((d) => applyEdits(d, [{ op: "revise", id: "lfp", text: "LFP or AGM" }, { op: "add-goal", id: "solar", statement: "Solar sized", criteria: ["Panels cover a day"] }, { op: "remove", id: "pavers" }], { by: "automerge:lead" }))
    provider.checkout.change((d) => (d.checkedOut = draft.url))
    const element = document.createElement("div")
    document.body.append(element)
    BriefView(inDraft(brief, clone), element, { repo })
    await tick()
    await tick()
    expect(element.textContent).toContain("This is a draft of the brief")
    expect(element.textContent).toContain("It changes 3 things")
    expect(element.querySelector('[data-key="goal:solar"]').dataset.diff).toBe("added")
    expect(element.querySelector('[data-key="item:lfp"]').dataset.diff).toBe("changed")
    expect(element.querySelector('[data-key="goal:bank"]').dataset.diff).toBe(undefined)
    expect(element.querySelector('[data-diff="removed"]').textContent).toContain("Decision: Pavers")
    expect(element.textContent).not.toContain("Check again")

    // A person's edit here is the draft's, not the brief's.
    click(element, "Add constraint")
    element.querySelector('[data-bv-form="add:constraint"] textarea, [data-bv-form="add:constraint"] input').value = "Under 200 kg"
    click(element, "Save")
    await tick()
    expect(clone.doc().constraints.map((c) => c.text)).toContain("Under 200 kg")
    expect(brief.doc().constraints.map((c) => c.text)).not.toContain("Under 200 kg")
    expect(element.textContent).toContain("It changes 4 things")

    click(element, "Back to the brief")
    await tick()
    expect(provider.checkout.doc().checkedOut).toBe(null)
    provider.stop()
  })

  it("a finding is shown with its source, and a person adds one", async () => {
    const { brief, element } = setup([{ op: "add", kind: "finding", id: "rain", text: "About 600 mm of rain a year", source: "https://example.com/climate" }])
    expect(element.textContent).toContain("Finding About 600 mm of rain a year — from https://example.com/climate")
    click(element, "Add finding")
    await tick()
    const form = element.querySelector('[data-bv-form="add:finding"]')
    form.querySelector('[name="text"]').value = "The frost line is 450 mm"
    form.querySelector('[name="source"]').value = "https://example.com/code"
    click(element, "Save")
    await tick()
    expect(brief.doc().findings.at(-1)).toMatchObject({ text: "The frost line is 450 mm", source: "https://example.com/code", by: "person" })
  })

  it("a person adds a goal, revises it, and its version moves", async () => {
    const { brief, element } = setup()
    click(element, "Add a goal")
    await tick()
    const form = element.querySelector('[data-bv-form="add-goal"]')
    form.querySelector('[name="statement"]').value = "The wiring is drawn"
    form.querySelector('[name="criteria"]').value = "A diagram shows every circuit\nFuses are sized"
    click(element, "Save")
    await tick()
    expect(brief.doc().goals[0]).toMatchObject({ id: "the-wiring-is", statement: "The wiring is drawn", version: 1, by: "person" })
    expect(brief.doc().goals[0].criteria.map((c) => c.text)).toEqual(["A diagram shows every circuit", "Fuses are sized"])
    element.querySelector('[data-bv-action="edit"][data-bv-arg="goal:the-wiring-is"]').click()
    await tick()
    element.querySelector('[data-bv-form="goal:the-wiring-is"] [name="criteria"]').value = "A diagram shows every circuit"
    click(element, "Save")
    await tick()
    expect(brief.doc().goals[0].version).toBe(2)
  })

  it("an empty criterion list is refused, and said where it happened", async () => {
    const { brief, element } = setup()
    click(element, "Add a goal")
    await tick()
    element.querySelector('[data-bv-form="add-goal"] [name="statement"]').value = "Something"
    click(element, "Save")
    await tick()
    expect(brief.doc().goals).toEqual([])
    expect(element.textContent).toContain("give at least one criterion")
  })

  it("constraints, decisions and questions are added, answered and removed", async () => {
    const { brief, element } = setup()
    click(element, "Add constraint")
    await tick()
    element.querySelector('[data-bv-form="add:constraint"] [name="text"]').value = "LFP only"
    click(element, "Save")
    await tick()
    expect(brief.doc().constraints[0]).toMatchObject({ kind: "constraint", text: "LFP only" })
    expect(brief.doc().frame).toBe(1)
    click(element, "Add question")
    await tick()
    element.querySelector('[data-bv-form="add:question"] [name="text"]').value = "Which charger?"
    click(element, "Save")
    await tick()
    click(element, "Answer")
    await tick()
    element.querySelector(`[data-bv-form="answer:${brief.doc().questions[0].id}"] [name="text"]`).value = "Victron"
    click(element, "Save")
    await tick()
    expect(brief.doc().questions[0].answer).toBe("Victron")
    click(element, "Remove")
    await tick()
    expect(brief.doc().constraints).toEqual([])
    expect(brief.doc().frame).toBe(2)
  })

  it("a goal shows its plan's state and its verdicts, and Check again asks for a fresh check", async () => {
    const repo = new Repo({ network: [] })
    const plan = repo.create({})
    plan.change((d) => {
      initPlan(d, { title: "Bank", goal: "G", briefUrl: "automerge:x", steps: [{ id: "size", title: "Size it", prompt: "p", why: "w", where: "worker", tier: "fast", goal: "bank" }] })
      Object.assign(d.steps[0], { status: STEP.done, version: 1 })
      d.steps.push({ id: "check-bank-1", kind: "check", goal: "bank", title: "Check", prompt: "", after: ["size"], where: "worker", tier: "deep", why: "w", status: STEP.done, inputs: { size: 1 }, check: { goalVersion: 1, frame: 0 }, sessionUrl: "automerge:checksession" })
      d.status = PLAN.done
    })
    const brief = repo.create({})
    brief.change((d) => {
      initBrief(d, { title: "Battery" })
      applyEdits(d, [GOAL])
      linkPlan(d, plan.url)
      recordEvaluation(d, evaluationKey(plan.url, "check-bank-1"), { goal: "bank", goalVersion: 1, frame: 0, inputs: { size: 1 }, verdicts: [{ criterion: "bank.1", met: "yes", evidence: "300 ≥ 290" }, { criterion: "bank.2", met: "no", evidence: "no report" }], summary: "Half there.", sessionUrl: "automerge:checksession" })
    })
    const element = document.createElement("div")
    document.body.append(element)
    const opened = []
    element.addEventListener("patchwork:open-document", (e) => opened.push(e.detail.url))
    BriefView(brief, element, { repo })
    await tick()
    expect(element.querySelector('[data-key="goal:bank"]').dataset.state).toBe("failed")
    expect(element.textContent).toContain("not met")
    expect(element.textContent).toContain("Half there.")
    expect([...element.querySelectorAll(".agent-brief-mark")].map((m) => m.dataset.met)).toEqual(["yes", "no"])
    click(element, "Open the check")
    expect(opened).toEqual(["automerge:checksession"])
    click(element, "Check again")
    await tick()
    expect(plan.doc().steps.map((s) => s.id)).toEqual(["size", "check-bank-1", "check-bank-2"])
    expect(plan.doc().status).toBe(PLAN.running)
  })

  it("Discuss makes a lead session once, and opens it", async () => {
    const { repo, brief, element, opened } = setup([GOAL])
    click(element, "Discuss with the agent")
    await tick()
    const lead = (await repo.find(opened[0])).doc()
    expect(lead.brief).toEqual({ url: brief.url })
    expect(lead.subject).toBe(brief.url)
    expect(lead.config.workflows.enabled).toBe(true)
    expect(brief.doc().sessionUrl).toBe(opened[0])
    click(element, "Discuss")
    await tick()
    expect(opened).toEqual([opened[0], opened[0]])
  })

  it("ids for what a person adds come from its words and never clash", () => {
    const brief = {}
    initBrief(brief)
    applyEdits(brief, [{ op: "add", kind: "decision", id: "use-lfp-cells", text: "x" }])
    expect(idFrom(brief, "Use LFP cells, always")).toBe("use-lfp-cells-2")
    expect(idFrom(brief, "!!!", "goal")).toBe("goal")
  })
})
