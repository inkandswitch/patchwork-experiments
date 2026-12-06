/**
 * The page side of probes/brief-view.mjs: mounts the brief view on a real
 * brief, in a real browser, does what a person does to it, and leaves what
 * happened in `#result`. It mounts the view again at the end, for the
 * screenshot.
 */

const out = { errors: [] }
addEventListener("error", (e) => out.errors.push(String(e.error?.stack ?? e.message)))
addEventListener("unhandledrejection", (e) => out.errors.push("unhandled: " + String(e.reason?.stack ?? e.reason)))
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms))

try {
  const Automerge = await import("@automerge/automerge/slim")
  await Automerge.initializeWasm(new Request("/automerge.wasm"))
  const { Repo, initSubduction } = await import("@automerge/automerge-repo")
  await initSubduction()
  const repo = new Repo({ network: [] })

  const { initBrief, applyEdits, recordEvaluation, evaluationKey, linkPlan } = await import("/agent/workflow/brief.js")
  const { openLeadDraft } = await import("/agent/workflow/brief-draft.js")
  const { initPlan, STEP, PLAN } = await import("/agent/workflow/plan.js")

  const report = repo.create({ "@patchwork": { type: "file" }, name: "sizing.md", content: "300 Ah" })
  const plan = repo.create({})
  const step = (id, goal, over = {}) => ({ id, title: over.title ?? id, prompt: "p", why: "w", where: "worker", tier: "standard", goal, ...over })
  plan.change((d) => {
    initPlan(d, {
      title: "Battery bank",
      goal: "Size and specify the bank",
      briefUrl: "automerge:placeholder",
      steps: [step("loads", "size", { title: "Tabulate the loads" }), step("sizing", "size", { title: "Size the bank", after: ["loads"] }), step("write-up", "report", { title: "Write the report" }), step("wiring", "wiring", { title: "Draw the wiring" })],
    })
    for (const s of d.steps) Object.assign(s, { status: STEP.done, version: 1 })
    d.steps[1].inputs = { loads: 1 }
    d.steps[3].status = STEP.running
    d.steps.push(
      { id: "check-size-1", kind: "check", goal: "size", title: "Check: the bank is sized", prompt: "", after: ["loads", "sizing"], where: "worker", tier: "deep", why: "w", status: STEP.done, inputs: { loads: 1, sizing: 1 }, check: { goalVersion: 1, frame: 2 }, sessionUrl: "automerge:check1" },
      { id: "check-report-1", kind: "check", goal: "report", title: "Check: a skipper can follow it", prompt: "", after: ["write-up"], where: "worker", tier: "deep", why: "w", status: STEP.done, inputs: { "write-up": 1 }, check: { goalVersion: 1, frame: 2 }, sessionUrl: "automerge:check2" }
    )
    d.status = PLAN.running
    d.paused = { reason: "probe" } // nothing starts here: the probe looks, it does not run steps
  })

  const brief = repo.create({})
  brief.change((d) => {
    initBrief(d, { title: "Nootka house battery", sessionUrl: "automerge:lead" })
    applyEdits(d, [
      { op: "problem", text: "Nootka needs a house battery that runs the fridge, instruments and autopilot for three days at anchor without the engine." },
      { op: "add-goal", id: "size", statement: "The bank is sized for three days of the measured load", why: "So it can be ordered", criteria: ["Usable capacity covers 3 × the daily load from the load table", "The register records every load with a source"] },
      { op: "add-goal", id: "report", statement: "A skipper can follow the sizing without us", criteria: ["The report states the bank's capacity and why", "Every number in the report is in the register"] },
      { op: "add-goal", id: "wiring", statement: "The wiring diagram shows every circuit and fuse", criteria: ["Each load in the table appears as a circuit", "Every circuit has a fuse sized to its cable"] },
      { op: "add-goal", id: "spares", statement: "There is a spares list for a season away", criteria: ["Each consumable has a quantity and a part number"] },
      { op: "add", kind: "constraint", id: "lfp", text: "LFP chemistry only" },
      { op: "add", kind: "non-goal", id: "solar", text: "Solar charging is a later job" },
      { op: "add", kind: "decision", id: "volts", text: "The house bank is 12 V", why: "everything aboard is 12 V" },
      { op: "add", kind: "finding", id: "fridge", text: "The fridge draws 4.2 A at a 40% duty cycle", source: "https://example.com/fridge-manual.pdf" },
    ])
    linkPlan(d, plan.url)
    const at = (id, verdicts, summary, session) => recordEvaluation(d, evaluationKey(plan.url, id), { goal: id.split("-")[1], goalVersion: 1, frame: 2, inputs: id === "check-size-1" ? { loads: 1, sizing: 1 } : { "write-up": 1 }, verdicts, summary, sessionUrl: session, at: 1 })
    at("check-size-1", [{ criterion: "size.1", met: "yes", evidence: "Load table totals 96 Ah/day; 3 days = 288 Ah; the bank is 300 Ah usable." }, { criterion: "size.2", met: "yes", evidence: "All 14 loads cite a datasheet or a measurement." }], "Met: 300 Ah usable covers 288 Ah.", "automerge:check1")
    at("check-report-1", [{ criterion: "report.1", met: "yes", evidence: "Section 2 states 300 Ah and the three-day reasoning." }, { criterion: "report.2", met: "no", evidence: "The fridge's duty cycle (40%) is in the report but not in the register." }], "Not met: one number in the report has no register entry.", "automerge:check2")
  })
  // The lead's draft of it, as brief_change makes one.
  const lead = await openLeadDraft(repo, brief, "automerge:lead")
  lead.clone.change((d) => {
    applyEdits(d, [{ op: "revise-goal", id: "spares", criteria: ["Each consumable has a quantity and a part number", "The list fits in one locker"] }, { op: "add", kind: "decision", id: "fuse", text: "A class T fuse at the bank", why: "LFP fault currents" }], { by: "automerge:lead" })
  })

  const host = document.getElementById("host")
  const { BriefView } = await import("/agent/ui/brief-view.js")
  let dispose = BriefView(brief, host, { repo })
  await settle(600)
  const q = (selector) => host.querySelector(selector)
  const button = (label, within = host) => [...within.querySelectorAll("button")].find((b) => b.textContent === label)

  out.mounted = !!q(".agent-brief")
  out.styled = [...document.styleSheets].some((sheet) => {
    try {
      return [...sheet.cssRules].some((r) => String(r.selectorText ?? "").includes("agent-brief-mark"))
    } catch {
      return false
    }
  })
  out.states = Object.fromEntries([...host.querySelectorAll(".agent-brief-goal")].map((c) => [c.dataset.key, c.dataset.state]))
  out.marks = [...host.querySelectorAll(".agent-brief-mark")].map((m) => m.dataset.met).filter(Boolean)

  // The lead's draft, listed on the brief; then merged, as the drafts sidebar merges.
  out.leadDraft = [...(q('[data-key="lead-draft"]')?.querySelectorAll("li") ?? [])].map((li) => li.textContent)
  brief.merge(lead.clone)
  lead.draft.change((d) => (d.mergedAt = Date.now()))
  await settle()
  out.merged = { criteria: brief.doc().goals.find((g) => g.id === "spares").criteria.length, decisions: brief.doc().decisions.map((x) => x.id), gone: !q('[data-key="lead-draft"]') }

  // Add a decision, typing while the brief changes under the view.
  button("Add decision")?.click()
  await settle()
  const field = q('[data-bv-form="add:decision"] textarea')
  field.focus()
  field.value = "Cells must be LFP"
  brief.change((d) => {
    d.title = "Nootka house battery bank"
  })
  await settle()
  out.constraint = { kept: q('[data-bv-form="add:decision"] textarea')?.value === "Cells must be LFP" }
  button("Save", q('[data-bv-form="add:decision"]'))?.click()
  await settle()
  out.constraint.saved = brief.doc().decisions.find((c) => c.text === "Cells must be LFP")?.text ?? null
  out.constraint.frame = brief.doc().frame
  // Put it back as it was, for the screenshot.
  brief.change((d) => {
    applyEdits(d, [{ op: "remove", id: brief.doc().decisions.at(-1).id }])
  })

  // Check again on the goal that was not met.
  button("Check again", q('[data-key="goal:report"]'))?.click()
  await settle(300)
  out.check = { steps: plan.doc().steps.map((s) => s.id) }
  // Undo, for the screenshot: the probe does not run checks.
  plan.change((d) => {
    d.steps.splice(d.steps.length - 1, 1)
  })

  dispose()
  out.disposed = !q(".agent-brief")

  // The Interface panel on the same brief, through the brief's own declaration, as a person.
  const { InterfacePanel } = await import("/agent/ui/interface-panel.js")
  const { meta, methods } = await import("/agent/workflow/brief-interface.js")
  const registry = { all: () => [meta], load: async (id) => (id === meta.id ? { ...meta, module: { methods } } : null) }
  const closePanel = InterfacePanel(brief, host, { repo, registry })
  await settle(300)
  const shown = [...host.querySelectorAll("[data-method]")].map((c) => c.dataset.method)
  const change = host.querySelector('[data-method="change"]')
  change.open = true
  change.querySelector('[name="edits"]').value = JSON.stringify([{ op: "add", kind: "finding", id: "solar-later", text: "The owner plans solar next year", source: "https://example.com/owner-note" }])
  change.querySelector("form").requestSubmit()
  await settle(300)
  out.panel = { shown, result: change.querySelector(".agent-iface-result")?.textContent ?? null, findings: brief.doc().findings.map((f) => f.id) }
  closePanel()
  // Put it back as it was, for the screenshot.
  brief.change((d) => {
    applyEdits(d, [{ op: "remove", id: "solar-later" }])
  })

  // Again, for the screenshot: in a new draft of the lead's, as Patchwork shows a view in a draft
  // (the brief's url, backed by the draft's copy).
  const next = await openLeadDraft(repo, brief, "automerge:lead")
  next.clone.change((d) => {
    applyEdits(d, [{ op: "revise", id: "lfp", text: "LFP or AGM, whichever fits the locker" }, { op: "add-goal", id: "charging", statement: "The bank charges from the shore and the alternator", criteria: ["The charger's profile suits the chemistry", "The alternator is protected from an open bank"] }, { op: "remove", id: "solar" }], { by: "automerge:lead" })
  })
  const inDraft = { url: brief.url, documentId: brief.documentId, doc: () => next.clone.doc(), heads: () => next.clone.heads(), change: (fn) => next.clone.change(fn), on: (e, f) => next.clone.on(e, f), off: (e, f) => next.clone.off(e, f) }
  dispose = BriefView(inDraft, host, { repo })
  await settle(400)
  out.inDraft = { marks: [...host.querySelectorAll("[data-diff]")].map((n) => `${n.dataset.key ?? "-"} ${n.dataset.diff}`), check: [...host.querySelectorAll("button")].some((b) => b.textContent === "Check again") }
} catch (err) {
  out.error = String(err?.stack ?? err)
}
document.getElementById("result").textContent = JSON.stringify(out)
document.title = "done"
