import { describe, expect, it } from "vitest"
import { evaluate } from "./register.js"
import { readText, DETAIL_PAGE, PAGE } from "./text.js"
import { whereText } from "./agent-tools.js"

// A register of n estimates in one scanned folder that uses none of them, so
// each entry is exactly one "possibly unused" flag.
function register(n) {
  const id = (i) => `a_${String(i).padStart(3, "0")}`
  const entries = Object.fromEntries(Array.from({ length: n }, (_, i) => [id(i), { basis: "estimate", kind: "input", estimate: { value: { nominal: i + 1 }, reasoning: "r" } }]))
  const doc = { title: "T", entries, scan: { docs: { "automerge:made-up-folder-doc": { path: "m", uses: [] } }, at: "2026-12-01T00:00:00Z" } }
  return { doc, ids: Object.keys(entries), evaluation: evaluate(doc) }
}

/** Every page from 1 until one says there is no more, plus the empty page after it. */
function pages(read) {
  const out = []
  for (let page = 1; ; page++) {
    const text = read(page)
    out.push(text)
    if (!/ask for `page`: \d+/.test(text)) return [...out, read(page + 1)]
  }
}

describe("detail reads, DETAIL_PAGE ids at a time", () => {
  it("for every count up to two full pages and one more: each id detailed exactly once, in order, and 'more' only when there is", () => {
    for (let n = 1; n <= 2 * DETAIL_PAGE + 1; n++) {
      const { doc, ids, evaluation } = register(n)
      const all = pages((page) => readText(doc, evaluation, [], { ids, detail: true, page }))
      const seen = all.flatMap((text) => ids.filter((id) => text.includes(`\n${id} = `)))
      expect(seen).toEqual(ids)
      expect(all.length - 1).toBe(Math.ceil(n / DETAIL_PAGE))
      all.slice(0, -2).forEach((text, i) => expect(text).toContain(`${n - (i + 1) * DETAIL_PAGE} more in detail`))
    }
  })
})

describe("assumptions_where, PAGE flags at a time", () => {
  it("for counts around the page edges: every flag exactly once, the counts line on every page", () => {
    for (const n of [0, 1, PAGE - 1, PAGE, PAGE + 1, 2 * PAGE, 2 * PAGE + 1]) {
      const { doc, ids, evaluation } = register(n)
      const all = pages((page) => whereText(doc, evaluation, { page }))
      const flagged = all.flatMap((text) => text.split("\n").filter((l) => l.startsWith("  UNUSED?")).map((l) => l.trim().split(/\s+/)[1]))
      expect(flagged).toEqual(ids)
      expect(all.length - 1).toBe(Math.max(1, Math.ceil(n / PAGE)))
      for (const text of all) expect(text).toContain(`${n} possibly unused.`)
    }
  })
})
