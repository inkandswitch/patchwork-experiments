/**
 * What a session has spent: token usage, what it cost, and the budget that
 * caps it.
 */

import { makeTurn, noticeBlock } from "./blocks.js"
import { STOP, stopOf } from "./status.js"

/** A plan session's checkpoint when its model's list prices are unknown: input plus output tokens. */
export const DEFAULT_TOKEN_BUDGET = 1_000_000

/**
 * A plan session's checkpoint when they are known: dollars at list prices.
 * About a million fresh input tokens on a mid-priced model, many more read
 * from the cache, far fewer on a large model.
 */
export const DEFAULT_LIST_BUDGET = 5

/**
 * Accumulate usage so a session can show what it has cost.
 *
 * `cost` is in dollars, as OpenRouter reports it for each request; a turn
 * whose cost was worked out from list prices instead marks the total as
 * partly estimated. A session that has never had a cost has no `cost` at all,
 * rather than a zero that would claim it was free.
 */
export function addUsage(doc, usage) {
  if (!doc.usage) doc.usage = { in: 0, out: 0, turns: 0 }
  doc.usage.in += usage?.in ?? 0
  doc.usage.out += usage?.out ?? 0
  doc.usage.turns += 1
  // These details are already included in the input and output totals.
  if (Number.isFinite(usage?.cached)) {
    doc.usage.cached = (doc.usage.cached ?? 0) + usage.cached
    doc.usage.cacheReports = (doc.usage.cacheReports ?? 0) + 1
  }
  if (usage?.cacheWrite) doc.usage.cacheWrite = (doc.usage.cacheWrite ?? 0) + usage.cacheWrite
  if (usage?.reasoning) doc.usage.reasoning = (doc.usage.reasoning ?? 0) + usage.reasoning
  if (typeof usage?.cost === "number" && Number.isFinite(usage.cost)) {
    doc.usage.cost = (doc.usage.cost ?? 0) + usage.cost
    if (usage.estimated) doc.usage.costEstimated = true
  }
}

/**
 * Compare the visible text of two ordinary requests in the same run. Keep
 * just the preceding text in memory. Only character counts go into the doc.
 * Matching a piece anywhere in the previous input says nothing about whether
 * the provider cached it. Media, schemas and provider-only data are excluded.
 */
export function compareRequestText(messages, previous) {
  const parts = new Map()
  let chars = 0
  let repeated = 0
  let repeatedResults = 0
  for (const [m, message] of messages.entries()) {
    for (const [p, part] of message.content.entries()) {
      let key, text
      if (part.type === "result") {
        key = `result:${part.callId}`
        text = part.output
      } else if (part.type === "call") {
        key = `call:${part.id}:${part.name}`
        text = JSON.stringify(part.input)
      } else if (part.type === "text") {
        key = `text:${message.role}:${m}:${p}`
        text = part.text
      } else continue
      if (typeof text !== "string") continue
      parts.set(key, text)
      chars += text.length
      if (previous?.get(key) === text) {
        repeated += text.length
        if (part.type === "result") repeatedResults += text.length
      }
    }
  }
  const counts = previous ? { chars, repeated, repeatedResults } : { chars }
  return { parts, counts }
}

/**
 * What one request cost: as the provider reported it, else worked out from the
 * catalogue's list prices (dollars per million tokens), else unknown.
 */
export function costOf(usage, prices = null) {
  if (typeof usage?.cost === "number" && Number.isFinite(usage.cost)) return { cost: usage.cost, estimated: false }
  // Past a request size some models charge more for the whole request.
  const tier = prices?.longContext
  if (tier && (usage?.in ?? 0) >= tier.from) prices = { ...prices, ...withoutNulls(tier) }
  const input = prices?.promptPerM
  const output = prices?.completionPerM
  if (input == null && output == null) return { cost: null, estimated: false }
  const total = usage?.in ?? 0
  const reads = Math.min(total, usage?.cached ?? 0)
  const writes = Math.min(total - reads, usage?.cacheWrite ?? 0)
  const inputCost = (total - reads - writes) * (input ?? 0) +
    reads * (prices.cacheReadPerM ?? input ?? 0) + writes * (prices.cacheWritePerM ?? input ?? 0)
  const cost = (inputCost + (usage?.out ?? 0) * (output ?? 0)) / 1e6
  return { cost, estimated: true }
}

const withoutNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null))

/**
 * Whether a model's list prices are known: enough to put a dollar figure on a
 * request, and so to budget a session in dollars rather than raw tokens.
 */
export function isPriced(prices) {
  return Number.isFinite(prices?.promptPerM) && Number.isFinite(prices?.completionPerM)
}

/** Dollars to the cent: "$0.50", "$12.00"; anything not a number is "$0.00". */
export function dollars(amount) {
  return `$${(Number(amount) || 0).toFixed(2)}`
}

/** "$0.42", "<$0.01", "$1,204", "~" in front when partly estimated; null when no cost is known. */
export function formatCost(usage) {
  const cost = usage?.cost
  if (typeof cost !== "number" || !Number.isFinite(cost)) return null
  const mark = usage.costEstimated ? "~" : ""
  if (cost > 0 && cost < 0.01) return `${mark}<$0.01`
  if (cost >= 100) return `${mark}$${Math.round(cost).toLocaleString("en")}`
  return `${mark}${dollars(cost)}`
}

/** Human-facing units for a session checkpoint. Dollar budgets predate token grants. */
export function budgetAmount(amount, unit) {
  return unit === "tokens" ? `${amount.toLocaleString("en")} tokens` : dollars(amount)
}

/** Extend the selected budget from the greater of its limit and actual usage. */
export function liftBudget(doc, add, unit = "dollars") {
  const amount = Number(add)
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Lift the budget by a positive amount.")
  const tokens = unit === "tokens"
  if (tokens && !Number.isSafeInteger(amount)) throw new Error("Give a whole number of tokens.")
  const stop = stopOf(doc)
  const matching = stop?.kind === STOP.budget && (stop.data?.unit ?? "dollars") === unit
  const field = tokens ? "tokenBudget" : "budget"
  const spent = tokens ? (doc.usage?.in ?? 0) + (doc.usage?.out ?? 0) : (doc.usage?.cost ?? 0)
  const start = Math.max(doc.config?.[field] ?? 0, spent, matching ? stop.data?.spent ?? 0 : 0, matching ? stop.data?.limit ?? 0 : 0)
  const limit = tokens ? Math.ceil(start) + amount : Math.round((start + amount) * 100) / 100
  if (!doc.config) doc.config = {}
  doc.config[field] = limit
  if (matching) {
    const data = tokens ? { limit, unit } : { limit }
    doc.turns.push(makeTurn("user", [noticeBlock("budget", `[Your budget is now ${budgetAmount(limit, unit)}. Carry on from where you stopped.]`, data)]))
  }
  return limit
}

export function liftAmounts(limit, unit = "dollars") {
  if (unit === "tokens") {
    const whole = Math.max(1, Math.min(DEFAULT_TOKEN_BUDGET, Math.ceil(limit || DEFAULT_TOKEN_BUDGET)))
    return [...new Set([Math.ceil(whole / 4), whole])]
  }
  const base = Math.max(0.5, Number(limit) || 0)
  return [...new Set([base, base * 4].map((n) => Math.round(n * 100) / 100))]
}
