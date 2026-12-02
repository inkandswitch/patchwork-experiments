import { describe, expect, it } from "vitest"
import { docRead } from "./docs.js"
import { askOf } from "../session/grants.js"

const ROOT = "automerge:zbbzHX4Ur2qfZceRrC5qZxtjnvM"
const A = "automerge:2F4h7Znie4gXJYVq3QfuMhRxu4Ai"
const B = "automerge:2igEcmQXnCaVCz3Bv25pSYFrxXYL"
const docs = {
  [ROOT]: { docs: [
    { name: "Budget 2025", type: "text", url: A },
    { name: "Budget 2026", type: "text", url: B },
  ] },
  [A]: { text: "Costs: 125\n" + "z".repeat(8000) },
  [B]: { text: "Costs: 150\n" + "y".repeat(8000) },
}

function context(overrides = {}) {
  const opened = []
  return {
    opened, rootFolderUrl: ROOT,
    repo: { async find(url) {
      opened.push(url)
      if (!docs[url]) throw new Error("Missing document")
      return { url, doc: () => docs[url] }
    } },
    ...overrides,
  }
}

describe("doc_read across documents", () => {
  it("searches by name and reads matching fields in one call", async () => {
    const ctx = context()
    const output = await docRead.execute({ query: "Budget", path: ["text"], find: "Costs:" }, ctx)
    expect(ctx.opened).toEqual([ROOT, A, B])
    expect(output).toContain("Costs: 125")
    expect(output).toContain("Costs: 150")
  })

  it("keeps both direct reads useful within a shared budget", async () => {
    const output = await docRead.execute({ url: [A, B], path: ["text"] }, context())
    expect(output.length).toBeLessThanOrEqual(6000)
    expect(output).toContain("Costs: 125")
    expect(output).toContain("Costs: 150")
    expect(output).toContain("remaining (read on with offset:")
  })

  it("does not open sensitive search matches", async () => {
    const ctx = context({ sensitiveDocs: [A] })
    const output = await docRead.execute({ query: "Budget", path: ["text"], find: "Costs:" }, ctx)
    expect(ctx.opened).not.toContain(A)
    expect(output).toContain("go through approval")
    expect(output).toContain("Costs: 150")
  })

  it("does not turn a URL list into a single approval target", () => {
    expect(askOf(docRead, { url: [B] }, { subject: A, sensitive: [A] })).toMatchObject({ target: null, always: false })
    expect(askOf(docRead, { url: A }, { sensitive: [A] })).toMatchObject({ target: A, always: true })
  })

  it("rejects an empty list and honors cancellation", async () => {
    const ctx = context()
    await expect(docRead.execute({ url: [] }, ctx)).rejects.toThrow("between 1 and 8")
    expect(ctx.opened).toEqual([])
    await expect(docRead.execute({ url: [A] }, context({ signal: AbortSignal.abort() }))).rejects.toMatchObject({ name: "AbortError" })
  })
})
