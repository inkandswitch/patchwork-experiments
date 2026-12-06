/**
 * What wakes a brief's lead (BRIEF.md, *Who writes what*; kernel/runner.js
 * briefWatches), through the real watches (tools/watch.js) and the real
 * privilege: the person changing the brief, merging the lead's draft, or
 * deleting it — and never the lead's own writes, to the brief or its draft.
 */

import { describe, it, expect, beforeEach } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { initSession, _resetIds } from "../session/schema.js"
import { makeTurn, textBlock } from "../session/blocks.js"
import { handleStore } from "../kernel/store.js"
import { createEvents } from "../kernel/events.js"
import { privileges } from "../kernel/runner.js"
import { restoreWatches } from "../tools/watch.js"
import { initBrief, applyEdits } from "./brief.js"
import { briefTool } from "./brief-interface.js"
import { leadDraftOf } from "./brief-draft.js"

await initSubduction()
beforeEach(() => _resetIds())

const settle = () => new Promise((r) => setTimeout(r, 120))

async function world() {
  const repo = new Repo({ network: [] })
  const session = repo.create()
  session.change((d) => {
    initSession(d, {})
    d.turns.push(makeTurn("user", [textBlock("lead it")]), makeTurn("assistant", [textBlock("leading")]))
    d.burst = null
  })
  const brief = repo.create({})
  brief.change((d) => initBrief(d, { title: "Patio" }))
  const store = handleStore(session)
  // The same tool objects the privilege is given: it hands its capabilities to built-ins by identity.
  const change = briefTool("brief_change")
  const lead = briefTool("brief_lead")
  const given = privileges({ repo }, store, { builtins: [change, lead] })
  const ctx = (tool) => ({ repo, session: { url: session.url, doc: () => session.doc() }, briefs: given(tool).briefs, actor: { kind: "agent", session: session.url } })
  await lead.execute({ url: brief.url }, ctx(lead))
  const woke = []
  const events = createEvents(store, { policy: { settleMs: 5, maxDelayMs: 20, minGapMs: 0 }, onWake: () => woke.push(JSON.stringify(session.doc().turns.at(-1).blocks)) })
  const open = () => restoreWatches({ repo, events, store })
  return { repo, session, brief, events, woke, open, change: (edits) => change.execute({ edits }, ctx(change)) }
}

describe("what wakes the lead", () => {
  it("its own findings and drafted changes do not; the person's edit to the brief does", async () => {
    const w = await world()
    await w.change([{ op: "add", kind: "finding", id: "f", text: "Rain 600 mm" }, { op: "problem", text: "A patio" }])
    expect(Object.keys(w.session.doc().watches).sort()).toEqual(["brief", "brief-draft", "brief-drafts"])
    expect((await w.open()).map((r) => r.ok)).toEqual([true, true, true])
    await w.change([{ op: "add", kind: "question", id: "q", text: "Which corner?" }, { op: "add-goal", id: "g", statement: "Drawn", criteria: ["A plan exists"] }])
    await settle()
    expect(w.woke).toEqual([])

    w.brief.change((d) => applyEdits(d, [{ op: "answer", id: "q", text: "North-east" }], { by: "person" }))
    await settle()
    expect(w.woke.join("\n")).toContain("the person changed the brief")
    w.events.stop()
  })

  it("the person merging its draft does, and says which", async () => {
    const w = await world()
    await w.change([{ op: "problem", text: "A patio" }])
    await w.open()
    const found = await leadDraftOf(w.repo, w.brief, w.session.url)
    // As the drafts sidebar merges: the clone into the brief, then the stamp.
    w.brief.merge(found.clone)
    found.draft.change((d) => (d.mergedAt = Date.now()))
    await settle()
    const text = w.woke.join("\n")
    expect(text).toContain("the person merged your draft of the brief")
    // The merge brought only the lead's own entry to the log: that alone wakes nothing.
    expect(text).not.toContain("the person changed the brief")
    w.events.stop()
  })

  it("the person editing the draft, then merging it, wakes it for both", async () => {
    const w = await world()
    await w.change([{ op: "problem", text: "A patio" }])
    await w.open()
    const found = await leadDraftOf(w.repo, w.brief, w.session.url)
    found.clone.change((d) => applyEdits(d, [{ op: "problem", text: "A covered patio" }], { by: "person" }))
    w.brief.merge(found.clone)
    found.draft.change((d) => (d.mergedAt = Date.now()))
    await settle()
    const text = w.woke.join("\n")
    expect(text).toContain("the person merged your draft of the brief")
    expect(text).toContain("the person changed the brief")
    w.events.stop()
  })

  it("the person deleting its draft does; another draft coming or going does not", async () => {
    const w = await world()
    await w.change([{ op: "problem", text: "A patio" }])
    await w.open()
    const found = await leadDraftOf(w.repo, w.brief, w.session.url)
    found.main.change((d) => d.drafts.push("automerge:someone-elses-draft"))
    await settle()
    expect(w.woke).toEqual([])
    found.main.change((d) => d.drafts.splice(d.drafts.indexOf(found.draft.url), 1))
    await settle()
    expect(w.woke.join("\n")).toContain("the person deleted your draft of the brief")
    w.events.stop()
  })
})
