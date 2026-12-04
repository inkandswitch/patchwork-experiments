import { describe, expect, it } from "vitest"
import { shape, SHAPE_KEYS } from "./format.js"

const record = { basis: "estimate", value: { nominal: 1 } }
const map = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, record]))

describe("shape", () => {
  it("names every key up to SHAPE_KEYS, exactly as before", () => {
    for (const n of [0, 1, SHAPE_KEYS]) {
      const keys = Object.keys(map(n))
      const text = shape(map(n))
      for (const k of keys) expect(text).toContain(`${k}: `)
      expect(text).not.toMatch(/keys \(/)
    }
  })

  it("past SHAPE_KEYS, says how many, names the first five, and gives one value's shape: the same size for any count", () => {
    const sizes = new Set()
    for (const n of [SHAPE_KEYS + 1, 100, 391, 5000]) {
      const text = shape(map(n))
      expect(text).toBe(`{ ${n} keys ("k0", "k1", "k2", "k3", "k4", …): { basis: string(8), value: { nominal: number } } each, as the first }`)
      sizes.add(text.length - String(n).length)
    }
    expect(sizes.size).toBe(1)
  })

  it("summarizes a big map nested in a document too", () => {
    expect(shape({ title: "T", entries: map(400) })).toBe(`{ title: string(1), entries: { 400 keys ("k0", "k1", "k2", "k3", "k4", …): { basis: string(8), value: object } each, as the first } }`)
  })
})
