import { describe, it, expect, beforeEach } from "vitest"
import { stopOf } from "../session/status.js"
import { liftBudget } from "../session/usage.js"
import { run, OUTCOME } from "./loop.js"
import { memoryStore } from "./store.js"
import { makeMock } from "../fixtures/mock-provider.js"
import { initSession, _resetIds } from "../session/schema.js"
import { makeTurn, textBlock, summaryBlock, callBlock, resultBlock } from "../session/blocks.js"
import { toRequest, estimateTokens, estimateInput, compactionWindow } from "../session/request.js"

const toolset = { tools: [], schemas: [], get: () => null }

function longSession(turnCount, filler = 400) {
  const doc = {}
  initSession(doc, { title: "Long" })
  for (let i = 0; i < turnCount; i++) {
    doc.turns.push(makeTurn(i % 2 ? "assistant" : "user", [textBlock(`turn ${i} ${"x".repeat(filler)}`)]))
  }
  return doc
}

beforeEach(_resetIds)

describe("toRequest with a summary", () => {
  it("skips superseded turns and leads with the summary", () => {
    const doc = longSession(4, 10)
    const upTo = doc.turns[1]
    doc.turns.push(makeTurn("user", [summaryBlock("we did some things", upTo.id)]))

    const { messages } = toRequest(doc)
    const text = JSON.stringify(messages)

    expect(messages[0].content[0].text).toMatch(/\[Summary of the earlier conversation\]/)
    expect(messages[0].content[0].text).toContain("we did some things")
    expect(text).not.toContain("turn 0")
    expect(text).not.toContain("turn 1")
    expect(text).toContain("turn 2")
    expect(text).toContain("turn 3")
  })

  it("leaves the superseded turns in the document — compaction is not deletion", () => {
    const doc = longSession(4, 10)
    doc.turns.push(makeTurn("user", [summaryBlock("notes", doc.turns[1].id)]))
    expect(doc.turns).toHaveLength(5)
    expect(doc.turns[0].blocks[0].text).toContain("turn 0")
  })

  it("uses only the most recent summary", () => {
    const doc = longSession(6, 10)
    doc.turns.push(makeTurn("user", [summaryBlock("first summary", doc.turns[1].id)]))
    doc.turns.push(makeTurn("user", [summaryBlock("second summary", doc.turns[4].id)]))

    const { messages } = toRequest(doc)
    const text = JSON.stringify(messages)
    expect(text).toContain("second summary")
    expect(text).not.toContain("first summary")
    expect(text).not.toContain("turn 3")
    expect(text).toContain("turn 5")
  })

  it("shrinks the estimate", () => {
    const doc = longSession(10, 400)
    const before = estimateTokens(doc)
    doc.turns.push(makeTurn("user", [summaryBlock("short", doc.turns[7].id)]))
    expect(estimateTokens(doc)).toBeLessThan(before / 2)
  })
})

describe("the loop compacts when it needs to", () => {
  it("summarizes before taking the turn, once over the threshold", async () => {
    const doc = longSession(20, 500)
    doc.config.compactAt = 500 // tiny, so this session is over it
    const store = memoryStore(doc)

    const provider = makeMock([
      [{ type: "text", delta: "SUMMARY: they asked about leeks; I read the doc." }],
      [{ type: "text", delta: "Carrying on." }],
    ])

    const events = []
    const result = await run({
      store, provider, toolset, runnerUrl: "runner-a", flushMs: 0,
      onEvent: (e) => events.push(e.type),
    })

    expect(result.outcome).toBe(OUTCOME.idle)
    expect(events).toContain("compacting")
    expect(events).toContain("compacted")

    const summaries = store.doc().turns.flatMap((t) => t.blocks).filter((b) => b.type === "summary")
    expect(summaries).toHaveLength(1)
    expect(summaries[0].text).toContain("SUMMARY:")

    // The turn that followed must have been sent the summary, not the old turns.
    const second = JSON.stringify(provider.requests[1].messages)
    expect(second).toContain("SUMMARY:")
    expect(second).not.toContain("turn 0")
  })

  it("does not compact a short session", async () => {
    const doc = longSession(2, 10)
    const store = memoryStore(doc)
    const events = []
    await run({
      store, provider: makeMock([[{ type: "text", delta: "hi" }]]), toolset,
      runnerUrl: "runner-a", flushMs: 0, onEvent: (e) => events.push(e.type),
    })
    expect(events).not.toContain("compacting")
  })

  it("carries on uncompacted when summarizing fails", async () => {
    const doc = longSession(20, 500)
    doc.config.compactAt = 500
    const store = memoryStore(doc)

    let call = 0
    const provider = {
      id: "flaky",
      async *stream() {
        call++
        if (call === 1) throw new Error("summarizer unavailable")
        yield { type: "text", delta: "answered anyway" }
        yield { type: "stop", reason: "end" }
      },
    }

    const events = []
    const result = await run({
      store, provider, toolset, runnerUrl: "runner-a", flushMs: 0,
      onEvent: (e) => events.push(e.type),
    })

    expect(events).toContain("compact-failed")
    expect(result.outcome).toBe(OUTCOME.idle)
    expect(JSON.stringify(store.doc().turns)).toContain("answered anyway")
  })

  it("keeps the most recent turns out of the summary", async () => {
    const doc = longSession(20, 500)
    doc.config.compactAt = 500
    const store = memoryStore(doc)
    const provider = makeMock([[{ type: "text", delta: "notes" }], [{ type: "text", delta: "ok" }]])

    await run({ store, provider, toolset, runnerUrl: "runner-a", flushMs: 0 })

    const summarized = JSON.stringify(provider.requests[0].messages)
    expect(summarized).toContain("turn 0")
    expect(summarized).not.toContain("turn 19") // the recent window is preserved
  })
})

describe("compaction preserves tool history and budgets", () => {
  it("keeps a parallel call and its results together and includes the previous summary", () => {
    const doc = longSession(10, 10)
    const upTo = doc.turns[1].id
    doc.turns[3].blocks.push(callBlock("read", {}, { id: "c1" }), callBlock("read", {}, { id: "c2" }))
    doc.turns[4].blocks.push(resultBlock("c1", "first"))
    doc.turns[5].blocks.push(resultBlock("c2", "second"))
    doc.turns.push(makeTurn("user", [summaryBlock("prior notes", upTo)]))
    const window = compactionWindow(doc.turns, 6)
    expect(window.upTo.id).toBe(doc.turns[2].id)
    expect(JSON.stringify(toRequest({ ...doc, turns: window.turns }).messages)).toContain("prior notes")
  })

  it("meters a truncated summary without letting it replace history", async () => {
    const doc = longSession(20, 500)
    doc.config.compactAt = 500
    const store = memoryStore(doc)
    const provider = makeMock([
      [{ type: "text", delta: "partial summary" }, { type: "usage", in: 600, out: 20, cost: 0.1 }, { type: "stop", reason: "length" }],
      [{ type: "text", delta: "done" }],
    ])
    await run({ store, provider, toolset })
    expect(store.doc().usage).toMatchObject({ in: 600, out: 20, cost: 0.1 })
    expect(JSON.stringify(provider.requests[1].messages)).toContain("turn 0")
    expect(JSON.stringify(provider.requests[1].messages)).not.toContain("partial summary")
  })

  it("checks the plan token budget again after summarizing", async () => {
    const doc = longSession(20, 500)
    doc.config.compactAt = 500
    doc.config.tokenBudget = 600
    const store = memoryStore(doc)
    const provider = makeMock([[{ type: "text", delta: "notes" }, { type: "usage", in: 600, out: 20 }]])
    provider.limits = { outputCap: false, sessionTokens: 1_000_000 }
    expect(await run({ store, provider, toolset })).toMatchObject({ outcome: OUTCOME.budgetExhausted, reason: "token-budget" })
    expect(provider.requests).toHaveLength(1)
  })

  it("resumes from a token checkpoint with the prior transcript and stops spending until granted", async () => {
    const doc = longSession(1, 10)
    doc.usage = { in: 990, out: 20, turns: 1 }
    const store = memoryStore(doc)
    const provider = makeMock([[{ type: "text", delta: "finished the design" }]])
    provider.limits = { outputCap: false, sessionTokens: 1000 }
    const args = { store, provider, toolset }
    await run(args)
    expect(provider.requests).toHaveLength(0)
    expect(stopOf(store.doc()).data).toEqual({ spent: 1010, limit: 1000, unit: "tokens" })
    store.change(d => liftBudget(d, 250, "tokens"))
    await run(args)
    expect(provider.requests).toHaveLength(1)
    expect(JSON.stringify(provider.requests[0].messages)).toContain("turn 0")
    expect(store.doc().config.tokenBudget).toBe(1260)
  })

  it("lowers reasoning effort instead of raising an unsupported output cap", async () => {
    const doc = longSession(1, 10)
    doc.config.params = { reasoning: { effort: "high", exclude: true } }
    const provider = makeMock([[{ type: "stop", reason: "length" }], [{ type: "text", delta: "done" }]])
    provider.limits = { outputCap: false, sessionTokens: 1_000_000 }
    await run({ store: memoryStore(doc), provider, toolset, modelInfo: { efforts: ["low", "high"] } })
    expect(provider.requests[1].params).toEqual({ reasoning: { effort: "low", exclude: true } })
  })

  it("charges an estimate for schemas and media independent of base64 transport size", () => {
    const estimate = (size, tools = []) => estimateInput({
      tools,
      messages: [{ carry: { bytes: "a".repeat(size) }, content: [
        { type: "image", image: "a".repeat(size) },
        { type: "file", name: "document.pdf", data: "a".repeat(size) },
      ] }],
    })
    expect(estimate(20)).toBe(estimate(100_000))
    expect(estimate(20, [{ description: "a".repeat(1000) }])).toBeGreaterThan(estimate(20))
  })
})
