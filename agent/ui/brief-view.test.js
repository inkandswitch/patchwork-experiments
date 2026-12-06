/**
 * The brief view (BRIEF.md): what a person sees and does — proposals decided,
 * goals with their state and verdicts, edits through the same applyEdits the
 * lead's accepted proposals go through, Check again, and Discuss.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { BriefView, idFrom } from "./brief-view.js"
import { initBrief, applyEdits, propose, recordEvaluation, evaluationKey, linkPlan } from "../workflow/brief.js"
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
  it("a proposal is accepted with a click, and its goal appears", async () => {
    const { brief, element } = setup([], (d) => propose(d, { id: "p1", edits: [GOAL], why: "You said so.", by: "automerge:lead" }))
    expect(element.textContent).toContain("Proposed by the agent")
    expect(element.textContent).toContain("Add goal bank: The bank is sized")
    click(element, "Accept")
    await tick()
    expect(brief.doc().goals.map((g) => g.id)).toEqual(["bank"])
    expect(element.textContent).not.toContain("Proposed by the agent")
    expect(element.textContent).toContain("The bank is sized")
    expect(element.textContent).toContain("nothing has pursued it yet")
    expect(element.textContent).toContain("1 decided proposal")
  })

  it("one that no longer fits says so and stays open", async () => {
    const { brief, element } = setup([], (d) => {
      propose(d, { id: "p1", edits: [GOAL], why: "w" })
      applyEdits(d, [{ ...GOAL, statement: "mine" }])
    })
    click(element, "Accept")
    await tick()
    expect(brief.doc().proposals[0].status).toBe("open")
    expect(element.textContent).toContain("It no longer fits the brief")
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
