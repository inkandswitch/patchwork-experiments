/** A plan model priced from the OpenRouter catalogue; the checkpoint built on it is kernel/list-price-budget.test.js. */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { isPriced } from "../session/usage.js"
import { longContextPrices } from "./openrouter.js"
import { writeCatalogue, modelInfo, _resetModelInfo } from "./catalogue.js"

const MID = {
  promptPerM: 2, completionPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5,
  longContext: { from: 272000, promptPerM: 4, completionPerM: 15, cacheReadPerM: 0.2, cacheWritePerM: 5 },
}

beforeEach(() => {
  _resetModelInfo()
  localStorage.clear()
})
afterEach(() => vi.unstubAllGlobals())

describe("the long-context tier", () => {
  it("reads the long-context tier from the catalogue's overrides", () => {
    expect(longContextPrices(undefined)).toBeNull()
    expect(longContextPrices([])).toBeNull()
    const tier = longContextPrices([{ min_prompt_tokens: 272000, prompt: "0.000004", completion: "0.000015", input_cache_read: "0.0000002" }])
    expect([tier.from, tier.cacheWritePerM]).toEqual([272000, null])
    expect([tier.promptPerM, tier.completionPerM, tier.cacheReadPerM].map((n) => Math.round(n * 1e6) / 1e6)).toEqual([4, 15, 0.2])
  })

})

describe("a plan model's list prices", () => {
  const PLAN = [{ id: "plan-mid", label: "Plan Mid", context: 500000, promptPerM: null, completionPerM: null, supports: null, efforts: ["low"], defaultEffort: null }]
  const LISTED = [{ id: "openai/plan-mid", label: "Plan Mid", promptPerM: 2, completionPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5, longContext: MID.longContext, supports: [], efforts: [] }]

  it("are borrowed from the OpenRouter entry the provider names", async () => {
    writeCatalogue("chatgpt", PLAN)
    writeCatalogue("openrouter", LISTED)
    const info = await modelInfo("chatgpt", "plan-mid")
    expect(info).toMatchObject({ id: "plan-mid", context: 500000, promptPerM: 2, completionPerM: 10, cacheReadPerM: 0.1, listPricedAs: "openai/plan-mid" })
    expect(info.longContext.from).toBe(272000)
  })

  it("stay unknown when the model is not listed there", async () => {
    writeCatalogue("chatgpt", [{ ...PLAN[0], id: "plan-unlisted" }])
    writeCatalogue("openrouter", LISTED)
    expect(isPriced(await modelInfo("chatgpt", "plan-unlisted"))).toBe(false)
  })

  it("are asked for again after the catalogue could not be reached", async () => {
    writeCatalogue("chatgpt", PLAN)
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline") }))
    expect(isPriced(await modelInfo("chatgpt", "plan-mid"))).toBe(false)
    writeCatalogue("openrouter", LISTED)
    expect(isPriced(await modelInfo("chatgpt", "plan-mid"))).toBe(true)
  })
})

