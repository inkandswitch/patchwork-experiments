import {describe, expect, it} from "vitest"
import {unzipSync, strFromU8} from "fflate"
import {ENGINE_DIR} from "../render/engineFiles"
import {docAt, exportModel, type ExportCtx} from "./task"
import {exportName} from "./types"

// The vendored engine itself, run in this process, as a Node task host runs it.
const dir = new URL(`../../vendor/${ENGINE_DIR}/`, import.meta.url)
const engine = {js: new URL("openscad.js", dir).href, wasm: new URL("openscad.wasm", dir).href}

type Listener = () => void

/** A handle whose document has versions "v1", "v2", …; `arrive` brings the next. */
function versioned(versions: Record<string, unknown>, have: string[]) {
	const listeners = new Set<Listener>()
	const handle = {
		doc: () => versions[have[have.length - 1]],
		heads: () => [have[have.length - 1]],
		containsHeads: (heads: string[]) => heads.every(h => have.includes(h)),
		view: (heads: string[]) => ({doc: () => versions[heads[0]]}),
		on: (_: "change", fn: Listener) => listeners.add(fn),
		off: (_: "change", fn: Listener) => listeners.delete(fn),
		arrive(version: string) {
			have.push(version)
			for (const fn of [...listeners]) fn()
		},
		listeners,
	}
	return handle
}

function fakeRepo(docs: Record<string, ReturnType<typeof versioned>>) {
	const made: {url: string; value: any}[] = []
	return {
		made,
		find: async (url: string) => {
			const h = docs[url]
			if (!h) throw new Error(`unavailable: ${url}`)
			return h
		},
		create2: async (value: unknown) => {
			const url = `automerge:made${made.length + 1}`
			made.push({url, value})
			return {url}
		},
	}
}

const ctxOf = (repo: ReturnType<typeof fakeRepo>, extra: Partial<ExportCtx> = {}): ExportCtx => ({repo, ...extra})
const noDatatypes = async () => undefined

describe("exportModel", () => {
	it("renders the version asked for, not the newest, and keeps it as a file document", async () => {
		const scad = versioned({v1: {title: "Box", source: "cube(10);"}, v2: {title: "Box", source: "cube(10); translate([20,0,0]) cube(5);"}}, ["v1", "v2"])
		const repo = fakeRepo({"automerge:box": scad})
		const result = await exportModel({docUrl: "automerge:box", format: "stl", heads: ["v1"]}, ctxOf(repo), {engine, loadDatatype: noDatatypes})

		expect(result).toMatchObject({url: "automerge:made1", name: "Box.stl", format: "stl", triangles: 12, heads: ["v1"]})
		const file = repo.made[0].value
		expect(file).toMatchObject({"@patchwork": {type: "file"}, name: "Box.stl", extension: "stl", mimeType: "model/stl"})
		// binary STL: 80-byte header, a count, 50 bytes a triangle
		expect(file.content.byteLength).toBe(84 + 12 * 50)
		expect(result.bytes).toBe(file.content.byteLength)
		expect(new DataView(file.content.buffer, file.content.byteOffset).getUint32(80, true)).toBe(12)
	})

	it("writes 3MF with the model's colours", async () => {
		const scad = versioned({v1: {title: "Red", source: 'color("red") cube(4);'}}, ["v1"])
		const repo = fakeRepo({"automerge:red": scad})
		const result = await exportModel({docUrl: "automerge:red", format: "3mf"}, ctxOf(repo), {engine, loadDatatype: noDatatypes})

		expect(result).toMatchObject({name: "Red.3mf", format: "3mf", triangles: 12, heads: ["v1"]})
		const file = repo.made[0].value
		expect(file.mimeType).toBe("model/3mf")
		const xml = strFromU8(unzipSync(file.content)["3D/3dmodel.model"])
		expect(xml).toContain('displaycolor="#FF0000"')
		expect(xml.match(/<triangle /g)).toHaveLength(12)
	})

	it("binds each import at the version asked for", async () => {
		const scad = versioned({v1: {source: "cube(dims.size);", imports: [{name: "dims", docUrl: "automerge:dims"}]}}, ["v1"])
		const dims = versioned({d1: {size: 2}, d2: {size: 3}}, ["d1", "d2"])
		const repo = fakeRepo({"automerge:scad": scad, "automerge:dims": dims})
		const result = await exportModel({docUrl: "automerge:scad", format: "stl", importHeads: {"automerge:dims": ["d1"]}}, ctxOf(repo), {engine, loadDatatype: noDatatypes})

		const stl: Uint8Array = repo.made[0].value.content
		const view = new DataView(stl.buffer, stl.byteOffset)
		let max = 0
		for (let t = 0; t < result.triangles; t++) for (let v = 0; v < 3; v++) for (let a = 0; a < 3; a++) max = Math.max(max, view.getFloat32(84 + t * 50 + 12 + v * 12 + a * 4, true))
		expect(max).toBe(2)
		expect(result.name).toBe("model.stl")
	})

	it("fails, making no file, on a render error, an empty model, or a document with no source", async () => {
		const repo = fakeRepo({
			"automerge:bad": versioned({v: {source: "cube(;"}}, ["v"]),
			"automerge:empty": versioned({v: {source: "x = 1;"}}, ["v"]),
			"automerge:text": versioned({v: {content: "hello"}}, ["v"]),
		})
		const ask = (docUrl: string) => exportModel({docUrl, format: "stl"}, ctxOf(repo), {engine, loadDatatype: noDatatypes})
		await expect(ask("automerge:bad")).rejects.toThrow(/Parser error|syntax error/i)
		await expect(ask("automerge:empty")).rejects.toThrow(/^Current top level object is empty/)
		await expect(ask("automerge:text")).rejects.toThrow(/not an OpenSCAD document/)
		expect(repo.made).toHaveLength(0)
	})

	it("says what it wants when asked wrongly", async () => {
		const repo = fakeRepo({})
		await expect(exportModel({docUrl: "box", format: "stl"} as any, ctxOf(repo), {engine})).rejects.toThrow(/automerge: url/)
		await expect(exportModel({docUrl: "automerge:x", format: "obj"} as any, ctxOf(repo), {engine})).rejects.toThrow(/one of stl, 3mf/)
	})
})

describe("docAt", () => {
	it("waits for the version asked for to arrive, then reads it", async () => {
		const h = versioned({a: {n: 1}, b: {n: 2}}, ["a"])
		const repo = fakeRepo({"automerge:d": h})
		const reading = docAt({repo}, "automerge:d", ["b"])
		await Promise.resolve()
		h.arrive("b")
		await expect(reading).resolves.toEqual({doc: {n: 2}, heads: ["b"]})
		expect(h.listeners.size).toBe(0)
	})

	it("gives up after waitMs, and on abort, leaving no listener behind", async () => {
		const h = versioned({a: {}}, ["a"])
		const repo = fakeRepo({"automerge:d": h})
		await expect(docAt({repo}, "automerge:d", ["never"], 10)).rejects.toThrow(/did not reach the version/)
		// stopped while waiting for the version
		const waiting = new AbortController()
		const reading = docAt({repo, signal: waiting.signal}, "automerge:d", ["never"])
		await new Promise(r => setTimeout(r, 0))
		expect(h.listeners.size).toBe(1)
		waiting.abort()
		await expect(reading).rejects.toThrow(/cancelled/)
		expect(h.listeners.size).toBe(0)
		// stopped before the document was even found
		const early = new AbortController()
		const before = docAt({repo, signal: early.signal}, "automerge:d", ["never"])
		early.abort(new Error("cancelled"))
		await expect(before).rejects.toThrow(/cancelled/)
		expect(h.listeners.size).toBe(0)
	})

	it("without heads, reads the document as it is and names its heads", async () => {
		const repo = fakeRepo({"automerge:d": versioned({a: {n: 1}, b: {n: 2}}, ["a", "b"])})
		await expect(docAt({repo}, "automerge:d")).resolves.toEqual({doc: {n: 2}, heads: ["b"]})
	})
})

describe("exportName", () => {
	it("is the title made safe, or 'model', with the format", () => {
		expect(exportName("Battery box", "3mf")).toBe("Battery box.3mf")
		expect(exportName("a/b: c?", "stl")).toBe("a b c.stl")
		expect(exportName("", "stl")).toBe("model.stl")
		expect(exportName(undefined, "stl")).toBe("model.stl")
	})
})
