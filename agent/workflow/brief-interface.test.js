/**
 * The brief's interface (BRIEF.md, *Who writes what*, *The interface*): an
 * agent's edits split into what goes in at once and what goes into its draft
 * of the brief, every kind of edit enumerated; findings handed to pursuers
 * and not to checks; criteria one test each; leading, taking over, and the
 * lead's draft through the interface.
 */

import { describe, it, expect } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { initBrief, applyEdits, agentEdits, editErrors, goalSlice, checkPrompt, MAX_CRITERION, AGENT_WRITES } from "./brief.js"
import { briefTool, meta, methods } from "./brief-interface.js"
import { leadDraftOf } from "./brief-draft.js"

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

// Every edit an agent can send, and whether it goes in at once or into its draft.
const EDITS = [
  [{ op: "problem", text: "A patio" }, "drafted"],
  [{ op: "add-goal", id: "g2", statement: "Seats", criteria: ["Six seats"] }, "drafted"],
  [{ op: "revise-goal", id: "g", criteria: ["It is drawn to scale"] }, "drafted"],
  [{ op: "drop-goal", id: "g" }, "drafted"],
  [{ op: "add", kind: "constraint", id: "c2", text: "No water" }, "drafted"],
  [{ op: "add", kind: "non-goal", id: "n", text: "No pool" }, "drafted"],
  [{ op: "add", kind: "decision", id: "d2", text: "Cedar" }, "drafted"],
  [{ op: "add", kind: "question", id: "q2", text: "Budget?" }, "direct"],
  [{ op: "add", kind: "finding", id: "f2", text: "Frost line 450 mm" }, "direct"],
  [{ op: "revise", id: "c", text: "No mains power" }, "drafted"],
  [{ op: "revise", id: "d", text: "Granite pavers" }, "drafted"],
  [{ op: "revise", id: "q", text: "Which corner, exactly?" }, "direct"],
  [{ op: "revise", id: "f", text: "Rain 610 mm" }, "direct"],
  [{ op: "answer", id: "q", text: "The north-east" }, "drafted"],
  [{ op: "remove", id: "c" }, "drafted"],
  [{ op: "remove", id: "d" }, "drafted"],
  [{ op: "remove", id: "q" }, "direct"],
  [{ op: "remove", id: "f" }, "direct"],
]

describe("an agent's edits", () => {
  it("each edit alone: findings and questions go in at once, the rest into the draft", () => {
    expect([...AGENT_WRITES].sort()).toEqual(["finding", "question"])
    for (const [edit, where] of EDITS) {
      const { errors, direct, drafted } = agentEdits(base(), [edit])
      expect(errors).toEqual([])
      expect({ direct, drafted }, JSON.stringify(edit)).toEqual(where === "direct" ? { direct: [edit], drafted: [] } : { direct: [], drafted: [edit] })
    }
  })

  it("every pair, in order: each where it goes alone, order kept", () => {
    for (const [a, wa] of EDITS) {
      for (const [b, wb] of EDITS) {
        const doc = base()
        if (editErrors(doc, [a, b]).length) {
          expect(agentEdits(doc, [a, b]).errors.length).toBeGreaterThan(0)
          continue
        }
        const { direct, drafted } = agentEdits(doc, [a, b])
        expect(direct).toEqual([a, b].filter((_, i) => [wa, wb][i] === "direct"))
        expect(drafted).toEqual([a, b].filter((_, i) => [wa, wb][i] === "drafted"))
      }
    }
  })

  it("a list that cannot all apply writes nothing", () => {
    const { errors, direct, drafted } = agentEdits(base(), [{ op: "add", kind: "finding", id: "ok", text: "fine" }, { op: "drop-goal", id: "nope" }])
    expect(errors).toHaveLength(1)
    expect([direct, drafted]).toEqual([[], []])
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
  function world() {
    const repo = new Repo({ network: [] })
    const sessionDoc = { turns: [], brief: null }
    const session = { url: "automerge:lead", doc: () => sessionDoc }
    const led = []
    const watched = []
    const briefs = {
      repo,
      lead: (url, opts) => {
        led.push([url, !!opts?.heads])
        sessionDoc.brief = { url }
        sessionDoc.subject = url
      },
      watchDraft: ({ draft, main }) => watched.push([draft.url, main.url]),
    }
    const ctx = { repo, session, briefs, actor: { kind: "agent", session: session.url } }
    return { repo, ctx, led, watched, sessionDoc }
  }
  function led(w) {
    const brief = w.repo.create({})
    brief.change((d) => initBrief(d, { title: "Patio", sessionUrl: "automerge:lead" }))
    w.sessionDoc.brief = { url: brief.url }
    return brief
  }
  const change = (w, edits) => briefTool("brief_change").execute({ edits }, w.ctx)

  it("an agent's create leads what it made; a second refuses", async () => {
    const w = world()
    const out = await briefTool("brief_create").execute({ title: "Patio" }, w.ctx)
    expect(w.led).toEqual([[out.doc.url, true]])
    await expect(briefTool("brief_create").execute({ title: "Again" }, w.ctx)).rejects.toThrow(/already leads a brief/)
  })

  it("lead takes over a brief another conversation led, and says so", async () => {
    const w = world()
    const brief = w.repo.create({})
    brief.change((d) => initBrief(d, { title: "Patio", sessionUrl: "automerge:other" }))
    const out = await briefTool("brief_lead").execute({ url: brief.url }, w.ctx)
    expect(brief.doc().sessionUrl).toBe("automerge:lead")
    expect(w.led).toEqual([[brief.url, true]])
    expect(out.text).toContain("It was led by automerge:other")
  })

  it("an agent's change writes findings to the brief and the rest into a draft of it, as the drafts package keeps drafts", async () => {
    const w = world()
    const brief = led(w)
    const out = await change(w, [
      { op: "problem", text: "A patio" },
      { op: "add", kind: "finding", id: "rain", text: "600 mm", source: "https://example.com" },
      { op: "add-goal", id: "g", statement: "Drawn", criteria: ["A plan exists"] },
    ])
    expect(brief.doc().findings.map((f) => f.id)).toEqual(["rain"])
    expect([brief.doc().problem, brief.doc().goals]).toEqual(["", []])

    // The drafts convention: the brief points to its main draft, which lists the lead's draft, which holds a clone of the brief.
    const main = await w.repo.find(brief.doc()["@patchwork"].mainDraftUrl)
    expect(main.doc()).toMatchObject({ "@patchwork": { type: "draft" }, isMain: true, parent: brief.url, clones: {} })
    expect(main.doc().drafts).toHaveLength(1)
    const draft = await w.repo.find(main.doc().drafts[0])
    expect(draft.doc()).toMatchObject({ "@patchwork": { type: "draft" }, parent: main.url, drafts: [], lead: "automerge:lead", name: "The agent's draft 1" })
    expect(Object.keys(draft.doc().clones)).toEqual([brief.url])
    const clone = await w.repo.find(draft.doc().clones[brief.url].cloneUrl)
    expect(clone.doc().problem).toBe("A patio")
    expect(clone.doc().goals.map((g) => g.id)).toEqual(["g"])
    expect(clone.doc().findings.map((f) => f.id)).toEqual(["rain"])

    expect(w.watched).toEqual([[draft.url, main.url]])
    expect(out.text).toMatch(/Written: Add finding rain/)
    expect(out.text).toMatch(/Into your draft "The agent's draft 1"/)
    expect(out.text).toMatch(/woken when they merge or delete it/)
    expect(briefTool("brief_accept")).toBe(null)
    expect(Object.keys(meta.methods)).toEqual(["create", "lead", "read", "change", "check"])
  })

  it("later changes collect in the same draft, which takes in what the person agreed since; a merged draft is done with, and the next change opens another", async () => {
    const w = world()
    const brief = led(w)
    await change(w, [{ op: "add-goal", id: "g", statement: "Drawn", criteria: ["A plan exists"] }])
    // The person asks nothing, but agrees a constraint and the agent asks a question.
    brief.change((d) => applyEdits(d, [{ op: "add", kind: "constraint", id: "c", text: "No power" }], { by: "person" }))
    await change(w, [{ op: "add", kind: "question", id: "q", text: "Which corner?" }])
    // Answering the question asked after the draft was made, and revising the goal only the draft has.
    await change(w, [{ op: "answer", id: "q", text: "North-east" }, { op: "revise-goal", id: "g", criteria: ["A plan to scale exists"] }])
    const first = await leadDraftOf(w.repo, brief, "automerge:lead")
    expect(first.clone.doc().goals[0].criteria.map((c) => c.text)).toEqual(["A plan to scale exists"])
    expect(first.clone.doc().constraints.map((c) => c.id)).toEqual(["c"])
    expect(first.clone.doc().questions[0].answer).toBe("North-east")
    expect(brief.doc().questions[0].answer ?? null).toBe(null)
    expect(first.main.doc().drafts).toHaveLength(1)
    expect(w.watched).toHaveLength(1)
    // Its fork point moved with what it took in.
    expect(first.draft.doc().clones[brief.url].clonedAt).toEqual(brief.heads())

    const read = await briefTool("brief_read").execute({}, w.ctx)
    expect(read).toContain(`## Your draft, not merged: "The agent's draft 1" (${first.draft.url})`)
    expect(read).toContain("- added goal g: Drawn — judged by: A plan to scale exists")
    expect(read).toContain("- changed question q: Which corner? → North-east")

    // The person merges it, as the drafts sidebar does.
    brief.merge(first.clone)
    first.draft.change((d) => (d.mergedAt = 5))
    expect(brief.doc().goals.map((g) => g.id)).toEqual(["g"])
    expect(await leadDraftOf(w.repo, brief, "automerge:lead")).toBe(null)
    expect(await briefTool("brief_read").execute({}, w.ctx)).not.toContain("Your draft")

    await change(w, [{ op: "drop-goal", id: "g" }])
    const second = await leadDraftOf(w.repo, brief, "automerge:lead")
    expect(second.draft.url).not.toBe(first.draft.url)
    expect(second.draft.doc().name).toBe("The agent's draft 2")
    expect(w.watched).toHaveLength(2)
  })

  it("a deleted draft is done with too; another lead's draft is not this one's", async () => {
    const w = world()
    const brief = led(w)
    await change(w, [{ op: "problem", text: "A patio" }])
    const found = await leadDraftOf(w.repo, brief, "automerge:lead")
    found.main.change((d) => d.drafts.splice(0, 1))
    expect(await leadDraftOf(w.repo, brief, "automerge:lead")).toBe(null)
    await change(w, [{ op: "problem", text: "A deck" }])
    expect(await leadDraftOf(w.repo, brief, "automerge:other")).toBe(null)
    expect((await leadDraftOf(w.repo, brief, "automerge:lead")).clone.doc().problem).toBe("A deck")
  })

  it("only findings and questions: no draft is made", async () => {
    const w = world()
    const brief = led(w)
    await change(w, [{ op: "add", kind: "finding", id: "f", text: "Frost line 450 mm" }])
    expect(brief.doc()["@patchwork"].mainDraftUrl).toBe(undefined)
    expect(w.watched).toEqual([])
  })

  it("a person's change applies to the brief, whatever it is, and makes no draft", async () => {
    const w = world()
    const brief = led(w)
    const out = await methods.change(brief, { edits: [{ op: "add-goal", id: "g", statement: "Drawn", criteria: ["A plan exists"] }] }, { repo: w.repo, actor: { kind: "person" } })
    expect(out).toBe("Changed: Add goal g: Drawn — judged by: A plan exists.")
    expect(brief.doc().goals.map((g) => g.id)).toEqual(["g"])
    expect(brief.doc()["@patchwork"].mainDraftUrl).toBe(undefined)
  })
})
