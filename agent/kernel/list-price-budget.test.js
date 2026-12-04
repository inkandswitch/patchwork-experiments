/**
 * A plan session is scored at list prices: what the same use costs by the
 * token. The cases below are the ones that matter — a big model with nothing
 * cached against a small one reading from the cache, the long-context step,
 * (prices borrowed from the OpenRouter catalogue are
 * providers/list-prices.test.js), and the checkpoint falling
 * back to raw tokens only when no prices can be had.
 */

import { describe, it, expect, beforeEach } from "vitest"
import { costOf, isPriced, liftBudget } from "../session/usage.js"
import { stopOf } from "../session/status.js"
import { run, OUTCOME } from "./loop.js"
import { memoryStore } from "./store.js"
import { makeMock } from "../fixtures/mock-provider.js"
import { initSession, _resetIds } from "../session/schema.js"
import { makeTurn, textBlock } from "../session/blocks.js"

// Made-up prices in dollars per million, shaped like the catalogue's.
const BIG = { promptPerM: 10, completionPerM: 50, cacheReadPerM: 1, cacheWritePerM: 12.5 }
const SMALL = { promptPerM: 0.1, completionPerM: 0.5, cacheReadPerM: 0.01, cacheWritePerM: 0.125 }
const MID = {
  promptPerM: 2, completionPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5,
  longContext: { from: 272000, promptPerM: 4, completionPerM: 15, cacheReadPerM: 0.2, cacheWritePerM: 5 },
}

beforeEach(_resetIds)

describe("what a request is worth", () => {
  it("the same tokens: a big model uncached costs a thousand times a small one cached", () => {
    const usage = { in: 50_000, out: 500 }
    const bigCold = costOf({ ...usage, cached: 0 }, BIG).cost
    const smallWarm = costOf({ ...usage, cached: 49_000 }, SMALL).cost
    expect(bigCold).toBeCloseTo(0.525, 6) // 50k × $10/M + 500 × $50/M
    expect(smallWarm).toBeCloseTo(0.00084, 6) // 1k × $0.10/M + 49k × $0.01/M + 500 × $0.50/M
    expect(bigCold / smallWarm).toBeGreaterThan(600)
  })

  it("prices cache reads at their own rate, within the input", () => {
    // Under the long-context threshold: $2/M fresh, $0.10/M from the cache.
    expect(costOf({ in: 100_000, out: 0, cached: 0 }, MID).cost).toBeCloseTo(0.2, 9)
    expect(costOf({ in: 100_000, out: 0, cached: 100_000 }, MID).cost).toBeCloseTo(0.01, 9)
    expect(costOf({ in: 100_000, out: 0, cached: 60_000 }, MID).cost).toBeCloseTo(0.08 + 0.006, 9)
  })

  it("steps to the long-context prices at the threshold, and not one token before", () => {
    expect(costOf({ in: 271_999, out: 0 }, MID).cost).toBeCloseTo(271_999 * 2 / 1e6, 9)
    expect(costOf({ in: 272_000, out: 0 }, MID).cost).toBeCloseTo(272_000 * 4 / 1e6, 9)
    expect(costOf({ in: 272_000, out: 1000, cached: 272_000 }, MID).cost).toBeCloseTo((272_000 * 0.2 + 1000 * 15) / 1e6, 9)
  })

  it("is priced only with both an input and an output price", () => {
    expect([isPriced(MID), isPriced({ promptPerM: 1 }), isPriced({ promptPerM: null, completionPerM: null }), isPriced(null)]).toEqual([true, false, false, false])
  })
})

describe("a plan session's checkpoint", () => {
  const toolset = { tools: [], schemas: [], get: () => null }
  const PLAN_LIMITS = { outputCap: false, sessionDollars: 5, sessionTokens: 1_000_000 }

  function session(usage) {
    const doc = {}
    initSession(doc, { title: "Plan" })
    doc.turns.push(makeTurn("user", [textBlock("go on")]))
    doc.usage = { turns: 1, ...usage }
    return doc
  }

  it("is in dollars when the model is priced: millions of cached tokens do not stop it", async () => {
    const store = memoryStore(session({ in: 3_000_000, out: 10_000, cached: 2_900_000, cost: 0.6, costEstimated: true }))
    const provider = makeMock([[{ type: "text", delta: "done" }, { type: "usage", in: 40_000, out: 100, cached: 39_000 }]])
    provider.limits = PLAN_LIMITS
    await run({ store, provider, toolset, modelInfo: MID })
    expect(provider.requests).toHaveLength(1)
    expect(stopOf(store.doc())).toBeNull()
    expect(store.doc().usage.cost).toBeCloseTo(0.6 + (1000 * 2 + 39_000 * 0.1 + 100 * 10) / 1e6, 9)
  })

  it("pauses at the dollar figure, says it is at list prices, and resumes when given more", async () => {
    const store = memoryStore(session({ in: 400_000, out: 2000, cost: 5.01, costEstimated: true }))
    const provider = makeMock([[{ type: "text", delta: "done" }]])
    provider.limits = PLAN_LIMITS
    const args = { store, provider, toolset, modelInfo: MID }
    expect(await run(args)).toMatchObject({ outcome: OUTCOME.budgetExhausted, reason: "budget" })
    expect(provider.requests).toHaveLength(0)
    const stop = stopOf(store.doc())
    expect(stop.data).toEqual({ spent: 5.01, limit: 5, unit: "dollars", listPrice: true })
    expect(stop.text).toMatch(/at list prices/)
    store.change((d) => liftBudget(d, 5, "dollars"))
    expect(store.doc().config.budget).toBe(10.01)
    await run(args)
    expect(provider.requests).toHaveLength(1)
  })

  it("falls back to raw tokens when the model's prices are unknown", async () => {
    const store = memoryStore(session({ in: 1_000_001, out: 0 }))
    const provider = makeMock([[{ type: "text", delta: "done" }]])
    provider.limits = PLAN_LIMITS
    expect(await run({ store, provider, toolset, modelInfo: { efforts: [] } })).toMatchObject({ outcome: OUTCOME.budgetExhausted, reason: "token-budget" })
    expect(stopOf(store.doc()).data.unit).toBe("tokens")
  })
})
