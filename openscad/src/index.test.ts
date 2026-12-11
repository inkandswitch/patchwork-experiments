import {describe, expect, it} from "vitest"
import {plugins} from "./index"
import {interfaceErrors, toolIdOf} from "./interface-contract.js"

describe("plugin metadata", () => {
	const source = plugins.find(p => p.type === "scene:source") as Record<string, any>

	it("declares the scene provider's content kind, cost and an integer version", () => {
		expect(source.id).toBe("openscad-model")
		expect(source.content).toBe("built")
		expect(source.cost).toBe("expensive")
		expect(Number.isInteger(source.version)).toBe(true)
		expect(source.version).toBeGreaterThanOrEqual(1)
	})

	it("is plain data apart from load(), so the host can read it in a worker", () => {
		for (const plugin of plugins) {
			const {load, ...meta} = plugin
			expect(typeof load).toBe("function")
			expect(structuredClone(meta)).toEqual(meta)
		}
	})
})

describe("the openscad interface", () => {
	const meta = plugins.find(p => p.type === "patchwork:skill") as Record<string, any>

	it("is a valid datatype interface, with no agent:tool left beside it", () => {
		expect(interfaceErrors(meta)).toEqual([])
		expect(meta.supportedDatatypes).toEqual(["openscad"])
		expect(plugins.filter(p => p.type === "agent:tool")).toEqual([])
	})

	it("keeps the old tool id", () => {
		expect(Object.keys(meta.methods).map(name => toolIdOf(meta, name))).toEqual(["openscad_export"])
	})

	it("load() implements every declared method and documents only what exists", async () => {
		const {documentation, methods} = await meta.load()
		for (const name of Object.keys(meta.methods)) expect(typeof methods[name], name).toBe("function")
		const ids = new Set(Object.keys(meta.methods).map(name => toolIdOf(meta, name)))
		for (const [name] of documentation.matchAll(/\bopenscad_\w+/g)) expect(ids.has(name), name).toBe(true)
	})
})
