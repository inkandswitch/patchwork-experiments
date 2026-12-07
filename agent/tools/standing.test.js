/**
 * The subject's standing view (kernel/standing.js): shown in the transcript
 * when it changes, whole the first time and as lines after; never to a
 * research step; and a session about nothing takes the first pinnable
 * document it makes as its subject. Also what a session gives as a source:
 * the words people said in it (session/datatype.js).
 */

import { describe, it, expect, beforeEach } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { initSession, _resetIds } from "../session/schema.js"
import { makeTurn, textBlock, eventBlock, describeEvent } from "../session/blocks.js"
import { lineDiff, standingNews, lastShown, STANDING } from "../kernel/standing.js"
import { interfaceTools } from "../interfaces/tools.js"
import { memoryStore } from "../kernel/store.js"
import { burstRunner } from "../fixtures/burst.js"
import { makeMock } from "../fixtures/mock-provider.js"
import { personText } from "../session/datatype.js"

await initSubduction()
beforeEach(() => _resetIds())

describe("the lines that changed", () => {
  // Every pair of texts over three lines drawn from a small alphabet: the
  // diff never reports a line both sides share at the same place in their
  // common subsequence, and applying it accounts for every line.
  const texts = [""]
  for (const a of ["x", "y", "z"]) {
    texts.push(a)
    for (const b of ["x", "y", "z"]) {
      texts.push(`${a}\n${b}`)
      for (const c of ["x", "y", "z"]) texts.push(`${a}\n${b}\n${c}`)
    }
  }
  it("removes and adds exactly the difference in lines, over every pair of short texts", () => {
    const count = (lines) => lines.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map())
    for (const before of texts) {
      for (const after of texts) {
        const { removed, added } = lineDiff(before, after)
        const b = count(before.split("\n").filter(Boolean))
        const a = count(after.split("\n").filter(Boolean))
        // Removing `removed` from before and adding `added` gives after, as multisets.
        for (const l of removed) b.set(l, b.get(l) - 1)
        for (const l of added) b.set(l, (b.get(l) ?? 0) + 1)
        for (const l of new Set([...a.keys(), ...b.keys()])) expect(b.get(l) ?? 0, `${JSON.stringify(before)} → ${JSON.stringify(after)}`).toBe(a.get(l) ?? 0)
        if (before === after) expect([removed, added]).toEqual([[], []])
      }
    }
  })
})

describe("what is shown", () => {
  const now = (text, url = "automerge:madeUpSheet") => ({ url, title: "Sheet", text })
  it("the whole view the first time and for a new subject, the lines after, nothing when it is the same", () => {
    expect(standingNews(null, null)).toBe(null)
    expect(standingNews(null, now("a\nb")).text).toMatch(/^This session is about Sheet \(automerge:madeUpSheet\)[^]*\n\na\nb$/)
    expect(standingNews({ url: "automerge:madeUpSheet", full: "a\nb" }, now("a\nb"))).toBe(null)
    expect(standingNews({ url: "automerge:madeUpSheet", full: "a\nb" }, now("a\nc")).text).toBe("Sheet changed since you were last shown it:\n- b\n+ c")
    expect(standingNews({ url: "automerge:otherSheet", full: "a\nb" }, now("a\nb")).full).toBe("a\nb")
  })

  it("reads the last one shown off the transcript, and says to the model what it is", () => {
    const block = eventBlock(STANDING, "shown", { label: "Sheet", standing: { url: "automerge:madeUpSheet", full: "a" } })
    const doc = { turns: [makeTurn("user", [textBlock("hi")]), makeTurn("user", [block]), makeTurn("user", [eventBlock("doc_watch", "other")])] }
    expect(lastShown(doc)).toEqual({ url: "automerge:madeUpSheet", full: "a" })
    // A view behind a summary the model no longer has: shown whole again.
    const summarised = { turns: [...doc.turns, makeTurn("assistant", [{ type: "summary", id: "s1", text: "so far", upToTurnId: doc.turns[2].id }])] }
    expect(lastShown(summarised)).toBe(null)
    expect(describeEvent(block)).toMatch(/^\[What this session's subject stands for, Sheet\. Not a message from the user/)
  })
})

/** A sheet datatype with an interface that pins its `read`, as a package declares one. */
function sheetInterface(read = (handle) => `Purpose: ${handle.doc().purpose}`) {
  const meta = {
    id: "sheet-manual",
    name: "Sheet",
    description: "What a job stands for.",
    supportedDatatypes: ["sheet"],
    pin: { method: "read", args: { view: "standing" } },
    methods: { read: { kind: "read", description: "Read it.", args: { type: "object", properties: { view: { type: "string", description: "which view" } } } }, create: { kind: "create", description: "Make one." } },
  }
  const methods = {
    read: (handle, args) => (args.view === "standing" ? read(handle) : "full"),
    create: async (_, ctx) => {
      const h = await ctx.repo.create2({ "@patchwork": { type: "sheet" }, title: "Job", purpose: "a greenhouse" })
      return { text: "made", doc: { url: h.url, kind: "sheet", name: "Job" } }
    },
  }
  return interfaceTools(meta, async () => methods)
}

function world(script, { subject = null, scope = null } = {}) {
  const repo = new Repo({ network: [] })
  const sheet = repo.create({ "@patchwork": { type: "sheet" }, title: "Patio", purpose: "a patio" })
  const doc = {}
  initSession(doc, {})
  if (subject === "sheet") doc.subject = sheet.url
  if (scope) doc.scope = scope
  doc.turns.push(makeTurn("user", [textBlock("go")]))
  const store = memoryStore(doc)
  const provider = makeMock(script)
  const runner = burstRunner({ store, ctx: { repo }, builtins: sheetInterface(), getProvider: async () => provider })
  return { repo, sheet, store, provider, runner }
}

const standingEvents = (doc) => doc.turns.flatMap((t) => t.blocks).filter((b) => b.type === "event" && b.source === STANDING)

describe("in a session's bursts", () => {
  it("is shown before the first request, again only once the view changes, and as the lines that did", async () => {
    let w
    w = world(
      [
        [{ type: "call", id: "c1", name: "sheet_read", input: {} }],
        () => {
          w.sheet.change((d) => (d.purpose = "a covered patio"))
          return [{ type: "call", id: "c2", name: "sheet_read", input: {} }]
        },
        [{ type: "text", delta: "done" }],
      ],
      { subject: "sheet" },
    )
    await w.runner.tick()
    const shown = standingEvents(w.store.doc()).map((b) => b.text)
    expect(shown).toHaveLength(2)
    expect(shown[0]).toMatch(/This session is about Patio[^]*Purpose: a patio$/)
    expect(shown[1]).toBe("Patio changed since you were last shown it:\n- Purpose: a patio\n+ Purpose: a covered patio")
    // And the model was sent it: the first request carries the whole view.
    expect(JSON.stringify(w.provider.requests[0].messages)).toContain("Purpose: a patio")
  })

  it("is not shown to a session about nothing, nor to a research step", async () => {
    for (const opts of [{}, { subject: "sheet", scope: { kind: "web", planUrl: "automerge:p", stepId: "s" } }]) {
      const w = world([[{ type: "text", delta: "hi" }]], opts)
      await w.runner.tick().catch(() => {})
      expect(standingEvents(w.store.doc())).toEqual([])
    }
  })

  it("a session about nothing takes the first document it makes that has a standing view, and is shown it", async () => {
    const w = world([[{ type: "call", id: "c1", name: "sheet_create", input: {} }], [{ type: "text", delta: "made it" }]])
    await w.runner.tick()
    const doc = w.store.doc()
    expect(doc.subject).toBe(doc.made[0].url)
    expect(standingEvents(doc).map((b) => b.text)[0]).toMatch(/This session is about Job[^]*Purpose: a greenhouse$/)
  })
})

describe("a session as a source", () => {
  it("gives the words people said, not the agent's, nor events; and nothing for a step or a delegate", () => {
    const doc = { turns: [makeTurn("user", [textBlock("The bed is 12 ft wide.")]), makeTurn("assistant", [textBlock("Noted.")]), makeTurn("user", [eventBlock("doc_watch", "changed")]), makeTurn("user", [textBlock("Remove it from the front.")])] }
    expect(personText(doc)).toBe("The bed is 12 ft wide.\n\nRemove it from the front.")
    expect(personText({ ...doc, workflow: { planUrl: "automerge:p" } })).toBe("")
    expect(personText({ ...doc, delegation: { parent: "automerge:p" } })).toBe("")
  })
})
