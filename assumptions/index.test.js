import { describe, expect, it } from "vitest"
import { plugins } from "./index.js"
import { interfaceErrors, isInterface, toolIdOf } from "./src/interface-contract.js"

const meta = plugins.find((p) => p.type === "patchwork:skill")
// fetch, not node:fs, so this file runs in a page and a worker too; under
// `vitest run`, vitest.setup.js lets fetch read file: URLs.
const source = await (await fetch(new URL("./src/agent-tools.js", import.meta.url))).text()

describe("plugin metadata", () => {
  it("is plain data apart from load()", () => {
    for (const plugin of plugins) {
      const { load, ...rest } = plugin
      expect(typeof load).toBe("function")
      expect(structuredClone(rest)).toEqual(rest)
    }
  })

  it("registers no agent:tool or action: the verbs are the interface's methods", () => {
    expect(plugins.filter((p) => p.type === "agent:tool" || p.type === "patchwork:action")).toEqual([])
  })

  it("every argument the methods read is declared, with a description", () => {
    const declared = new Set()
    const entryFields = new Set()
    for (const m of Object.values(meta.methods)) {
      for (const [key, schema] of Object.entries(m.args.properties ?? {})) {
        declared.add(key)
        expect(schema.description, key).toBeTruthy()
      }
    }
    for (const [key, schema] of Object.entries(meta.methods.set.args.properties.entries.items.properties)) {
      entryFields.add(key)
      expect(schema.description, `entries.${key}`).toBeTruthy()
    }
    const read = (pattern) => new Set([...source.matchAll(pattern)].map((m) => m[1]))
    for (const key of read(/\binput\.(\w+)/g)) expect(declared, `input.${key}`).toContain(key)
    for (const key of read(/\braw\.(\w+)/g)) expect(entryFields, `entries[].${key}`).toContain(key)
    for (const key of read(/pick\("(\w+)"\)/g)) expect(entryFields, `entries[].${key}`).toContain(key)
  })
})

describe("the interface", () => {
  it("is a valid datatype interface", () => {
    expect(isInterface(meta)).toBe(true)
    expect(interfaceErrors(meta)).toEqual([])
    expect(meta.supportedDatatypes).toEqual(["assumptions"])
  })

  it("keeps the old tool ids, and adds judge", () => {
    const old = ["assumptions_create", "assumptions_read", "assumptions_set", "assumptions_check", "assumptions_judge", "assumptions_where", "assumptions_export"]
    expect(Object.keys(meta.methods).map((name) => toolIdOf(meta, name)).sort()).toEqual(old.sort())
  })

  it("pins the standing view, a read method's", () => {
    expect(meta.pin).toEqual({ method: "read", args: { view: "standing" } })
    expect(meta.methods[meta.pin.method].kind).toBe("read")
    expect(meta.methods.read.args.properties.view.enum).toContain("standing")
  })

  it("the contract accepts a pin only on a read method, with object args", () => {
    const at = (pin) => interfaceErrors({ ...meta, pin }).filter((e) => e.startsWith("pin"))
    expect(at(undefined)).toEqual([])
    expect(at({ method: "read" })).toEqual([])
    expect(at({ method: "read", args: { view: "standing" } })).toEqual([])
    for (const bad of [{ method: "set" }, { method: "check" }, { method: "nope" }, { args: {} }, "read", { method: "read", args: [] }, { method: "read", args: "standing" }]) expect(at(bad).length, JSON.stringify(bad)).toBeGreaterThan(0)
  })

  it("load() implements every declared method", async () => {
    const { documentation, methods } = await meta.load()
    expect(typeof documentation).toBe("string")
    for (const name of Object.keys(meta.methods)) expect(typeof methods[name], name).toBe("function")
    expect(Object.keys(methods).sort()).toEqual(Object.keys(meta.methods).sort())
  })

  it("the documentation names only tools this interface provides", async () => {
    const { documentation } = await meta.load()
    const ids = new Set(Object.keys(meta.methods).map((name) => toolIdOf(meta, name)))
    for (const [name] of documentation.matchAll(/\bassumptions_\w+/g)) expect(ids, name).toContain(name)
  })
})
