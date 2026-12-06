/**
 * The brief's interface (BRIEF.md, *Who writes what*, *The interface*): an
 * agent's edits split into what goes in at once and one proposal per item,
 * every kind of edit enumerated; findings handed to pursuers and not to
 * checks; criteria one test each; leading, taking over, and who decides.
 */

import { describe, it, expect } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { initBrief, applyEdits, agentEdits, editErrors, goalSlice, checkPrompt, MAX_CRITERION, AGENT_WRITES } from "./brief.js"
import { briefTool, methods } from "./brief-interface.js"

await initSubduction()

const base = () => {
  const doc = {}
  initBrief(doc, { title: "Patio" })
  applyEdits(doc, [
    { op: "add-goal", id: "g", statement: "A patio", criteria: ["It is drawn"] },
    { op: "add", kind: "constraint", id: "c", text: "No power" },
    { op: "add", kind: "decision", id: "d", text: "Pavers" },
    { op: "add", kind: "question", id: "q", text: "Which corner?" },
    { op: "add", kind: "finding", id: "f", text: "Rain 600 mm", source: "https://example.com" },
  ], { now: 1 })
  return doc
}

// Every edit an agent can send, and whether it goes in at once.
const EDITS = [
  [{ op: "problem", text: "A patio" }, "proposed"],
  [{ op: "add-goal", id: "g2", statement: "Seats", criteria: ["Six seats"] }, "proposed"],
  [{ op: "revise-goal", id: "g", criteria: ["It is drawn to scale"] }, "proposed"],
  [{ op: "drop-goal", id: "g" }, "proposed"],
  [{ op: "add", kind: "constraint", id: "c2", text: "No water" }, "proposed"],
  [{ op: "add", kind: "non-goal", id: "n", text: "No pool" }, "proposed"],
  [{ op: "add", kind: "decision", id: "d2", text: "Cedar" }, "proposed"],
  [{ op: "add", kind: "question", id: "q2", text: "Budget?" }, "direct"],
  [{ op: "add", kind: "finding", id: "f2", text: "Frost line 450 mm" }, "direct"],
  [{ op: "revise", id: "c", text: "No mains power" }, "proposed"],
  [{ op: "revise", id: "d", text: "Granite pavers" }, "proposed"],
  [{ op: "revise", id: "q", text: "Which corner, exactly?" }, "direct"],
  [{ op: "revise", id: "f", text: "Rain 610 mm" }, "direct"],
  [{ op: "answer", id: "q", text: "The north-east" }, "proposed"],
  [{ op: "remove", id: "c" }, "proposed"],
  [{ op: "remove", id: "d" }, "proposed"],
  [{ op: "remove", id: "q" }, "direct"],
  [{ op: "remove", id: "f" }, "direct"],
]

describe("an agent's edits", () => {
  it("each edit alone: findings and questions go in at once, the rest is one proposal", () => {
    expect([...AGENT_WRITES].sort()).toEqual(["finding", "question"])
    for (const [edit, where] of EDITS) {
      const { errors, direct, proposals } = agentEdits(base(), [edit])
      expect(errors).toEqual([])
      expect(where === "direct" ? [direct, proposals] : [[], [[edit]]]).toEqual(where === "direct" ? [[edit], []] : [direct, proposals])
    }
  })

  it("every pair, in order: one proposal per item, edits on one item together, findings apart", () => {
    for (const [a, wa] of EDITS) {
      for (const [b, wb] of EDITS) {
        const doc = base()
        if (editErrors(doc, [a, b]).length) {
          expect(agentEdits(doc, [a, b]).errors.length).toBeGreaterThan(0)
          continue
        }
        const { direct, proposals } = agentEdits(doc, [a, b])
        expect(direct).toEqual([a, b].filter((_, i) => [wa, wb][i] === "direct"))
        const proposed = [a, b].filter((_, i) => [wa, wb][i] === "proposed")
        const item = (e) => (e.op === "problem" ? "problem" : e.id)
        const sameItem = proposed.length === 2 && item(proposed[0]) === item(proposed[1])
        expect(proposals).toEqual(proposed.length === 0 ? [] : sameItem ? [proposed] : proposed.map((e) => [e]))
      }
    }
  })

  it("a list that cannot all apply writes nothing", () => {
    const { errors, direct, proposals } = agentEdits(base(), [{ op: "add", kind: "finding", id: "ok", text: "fine" }, { op: "drop-goal", id: "nope" }])
    expect(errors).toHaveLength(1)
    expect([direct, proposals]).toEqual([[], []])
  })
})

describe("the brief's own rules", () => {
  it("a criterion is one test: at most the limit, and the error says to split it", () => {
    const at = (n) => editErrors(base(), [{ op: "add-goal", id: "x", statement: "s", criteria: ["a".repeat(n)] }])
    expect(at(MAX_CRITERION)).toEqual([])
    expect(at(MAX_CRITERION + 1)[0]).toMatch(/one test .* split/)
  })

  it("findings reach a pursuer, with their sources, and never a check", () => {
    const doc = base()
    const goal = doc.goals[0]
    expect(goalSlice(doc, goal)).toContain("- Rain 600 mm (https://example.com)")
    expect(checkPrompt(doc, goal, [])).not.toContain("Rain 600 mm")
  })
})

describe("through the interface", () => {
  function world({ leads = null } = {}) {
    const repo = new Repo({ network: [] })
    const session = { url: "automerge:lead", doc: () => sessionDoc }
    const sessionDoc = { turns: [], brief: leads ? { url: leads } : null }
    const led = []
    const ctx = { repo, session, briefs: { repo, lead: (url, opts) => { led.push([url, !!opts?.heads]); sessionDoc.brief = { url }; sessionDoc.subject = url } } }
    return { repo, ctx, led, sessionDoc }
  }

  it("an agent's create leads what it made; a second refuses", async () => {
    const { ctx, led } = world()
    const out = await briefTool("brief_create").execute({ title: "Patio" }, ctx)
    expect(led).toEqual([[out.doc.url, true]])
    await expect(briefTool("brief_create").execute({ title: "Again" }, ctx)).rejects.toThrow(/already leads a brief/)
  })

  it("lead takes over a brief another conversation led, and says so", async () => {
    const { repo, ctx, led } = world()
    const brief = repo.create({})
    brief.change((d) => initBrief(d, { title: "Patio", sessionUrl: "automerge:other" }))
    const out = await briefTool("brief_lead").execute({ url: brief.url }, ctx)
    expect(brief.doc().sessionUrl).toBe("automerge:lead")
    expect(led).toEqual([[brief.url, true]])
    expect(out.text).toContain("It was led by automerge:other")
  })

  it("an agent's change writes findings and proposes the rest, one per item; it cannot accept", async () => {
    const { repo, ctx } = world()
    const brief = repo.create({})
    brief.change((d) => initBrief(d, { title: "Patio" }))
    ctx.session.doc().brief = { url: brief.url }
    const out = await briefTool("brief_change").execute({ edits: [{ op: "problem", text: "A patio" }, { op: "add", kind: "finding", id: "rain", text: "600 mm", source: "https://example.com" }, { op: "add-goal", id: "g", statement: "Drawn", criteria: ["A plan exists"] }], why: "You asked." }, ctx)
    expect(brief.doc().findings.map((f) => f.id)).toEqual(["rain"])
    expect(brief.doc().proposals.map((p) => [p.id, p.edits.map((e) => e.op)])).toEqual([["p1", ["problem"]], ["p2", ["add-goal"]]])
    expect(out.text).toMatch(/Written: Add finding rain/)
    expect(out.text).toMatch(/you are woken when they decide/)
    expect(briefTool("brief_accept")).toBe(null)
    await expect(methods.accept(brief, { proposal: "p1" }, { repo, actor: { kind: "agent" } })).rejects.toThrow("Only a person")
  })
})
