import {describe, expect, it} from "vitest"
import {plugins} from "./index"
import skill from "./SKILL.md?raw"
import {interfaceErrors, toolIdOf} from "./interface-contract.js"

const meta = plugins.find(p => p.type === "patchwork:skill") as Record<string, any>

describe("the alloy interface", () => {
	it("is a valid datatype interface for alloy, with no agent:tool beside it", () => {
		expect(interfaceErrors(meta)).toEqual([])
		expect(meta.id).toBe("alloy")
		expect(meta.supportedDatatypes).toEqual(["alloy"])
		expect(plugins.filter(p => p.type === "agent:tool")).toEqual([])
	})

	it("keeps the old tool id", () => {
		expect(Object.keys(meta.methods).map(name => toolIdOf(meta, name))).toEqual(["alloy_run"])
	})

	it("is plain data apart from load()", () => {
		for (const plugin of plugins) {
			const {load, ...rest} = plugin
			expect(structuredClone(rest)).toEqual(rest)
		}
	})

	it("load() implements every declared method; the manual names only tools that exist", async () => {
		const {methods} = await import("./agent")
		for (const name of Object.keys(meta.methods)) expect(typeof (methods as any)[name], name).toBe("function")
		const ids = new Set(Object.keys(meta.methods).map(name => toolIdOf(meta, name)))
		for (const [name] of skill.matchAll(/\balloy_\w+/g)) expect(ids.has(name), name).toBe(true)
	})
})
