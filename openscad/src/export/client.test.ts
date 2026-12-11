import {describe, expect, it, vi} from "vitest"

vi.mock("@inkandswitch/patchwork-plugins", () => ({getRegistry: () => ({has: () => false})}))

import {exportInputFor, exportKey, exportTaskUrl, exportViaTask, NO_TASKS, taskClient, travelling, type TaskClient} from "./client"
import {exportModel} from "./agent-tool"
import type {ExportResult} from "./types"

// what the Tasks client's inSamePackage does with a service-worker url
const inSamePackage = (from: string, path: string) => {
	const m = /^\/(automerge%3A[^/]+)\//.exec(new URL(from).pathname)
	return m ? `/${m[1]}/${path}` : null
}

describe("exportKey", () => {
	const base = {docUrl: "automerge:a", format: "stl" as const, heads: ["h1"], importHeads: {"automerge:x": ["x1"], "automerge:y": ["y1"]}}

	it("is the same for the same document, format and versions, whatever order the imports were listed in", () => {
		expect(exportKey({...base, importHeads: {"automerge:y": ["y1"], "automerge:x": ["x1"]}})).toBe(exportKey(base))
		expect(exportKey(base)).toMatch(/^openscad-export:automerge:a:stl:/)
	})

	it("differs when the format, the document's version or an import's version differs", () => {
		const key = exportKey(base)
		expect(exportKey({...base, format: "3mf"})).not.toBe(key)
		expect(exportKey({...base, heads: ["h2"]})).not.toBe(key)
		expect(exportKey({...base, importHeads: {...base.importHeads, "automerge:y": ["y2"]}})).not.toBe(key)
		expect(exportKey({...base, docUrl: "automerge:b"})).not.toBe(key)
	})
})

describe("where the task's code is", () => {
	it("names the package's file, not this site, when served from a package", () => {
		const chunk = "https://patchwork.example/automerge%3Apkg/dist/client-abc.js"
		expect(exportTaskUrl({inSamePackage}, chunk)).toBe("/automerge%3Apkg/dist/export-task.js")
	})

	it("stays a plain url anywhere else", () => {
		expect(travelling({inSamePackage}, "http://localhost:5173/dist/export-task.js")).toBe("http://localhost:5173/dist/export-task.js")
		expect(travelling({inSamePackage}, "not a url")).toBe("not a url")
	})
})

describe("exportInputFor", () => {
	it("asks for the document and each import as they are here now", async () => {
		const docs: Record<string, {doc(): unknown; heads(): string[]}> = {
			"automerge:a": {doc: () => ({imports: [{docUrl: "automerge:x"}, {docUrl: "automerge:x"}, {docUrl: "automerge:gone"}]}), heads: () => ["h1"]},
			"automerge:x": {doc: () => ({}), heads: () => ["x1", "x2"]},
		}
		const repo = {find: async (url: string) => docs[url] ?? Promise.reject(new Error("unavailable"))}
		expect(await exportInputFor(repo, "automerge:a", "3mf")).toEqual({
			docUrl: "automerge:a",
			format: "3mf",
			heads: ["h1"],
			importHeads: {"automerge:x": ["x1", "x2"]},
		})
	})
})

describe("exportViaTask", () => {
	it("says plainly when Tasks isn't installed", async () => {
		expect(await taskClient()).toBeUndefined()
		await expect(exportViaTask({}, {docUrl: "automerge:a", format: "stl"})).rejects.toThrow(NO_TASKS)
	})

	it("asks under the export's key for the task beside it in the package", async () => {
		const doWork = vi.fn(async () => ({url: "automerge:file"}))
		const tasks: TaskClient = {doWork, inSamePackage: () => "/automerge%3Apkg/dist/export-task.js"}
		const input = {docUrl: "automerge:a", format: "stl" as const, heads: ["h"]}
		await exportViaTask("repo", input, {tasks})
		expect(doWork).toHaveBeenCalledWith("repo", {importUrl: "/automerge%3Apkg/dist/export-task.js", input, key: exportKey(input)}, expect.anything())
	})
})

describe("openscad_export (the interface's export method)", () => {
	const repo = {find: async () => ({doc: () => ({}), heads: () => ["h"]})}
	const on = (url: string) => ({url})
	const result: ExportResult = {url: "automerge:file", name: "Box.stl", format: "stl", bytes: 684, triangles: 12, heads: ["h"], warnings: ["WARNING: something"]}

	it("returns the file document's url, with OpenSCAD's warnings", async () => {
		const ask = vi.fn(async (_repo: unknown, _input: unknown) => result)
		const out = await exportModel(on("automerge:a"), {format: "STL"}, {repo}, {ask})
		expect(ask.mock.calls[0][1]).toEqual({docUrl: "automerge:a", format: "stl", heads: ["h"]})
		expect(out.text).toContain("File document: automerge:file")
		expect(out.text).toContain("WARNING: something")
		expect(out.facts).toMatchObject({name: "Box.stl", key: exportKey({docUrl: "automerge:a", format: "stl", heads: ["h"]})})
	})

	it("returns, with the work going on, when it outlasts its patience", async () => {
		const ask = vi.fn((_r: unknown, _i: unknown, opts: any) => {
			opts.onProgress({state: "waiting"})
			return new Promise<ExportResult>(() => {})
		})
		const out = await exportModel(on("automerge:a"), {format: "3mf"}, {repo}, {ask, waitMs: 5})
		expect(out.text).toMatch(/still waiting/)
		expect(out.text).toMatch(/Call openscad_export again/)
	})

	it("throws the task's error, and refuses bad input", async () => {
		const ask = vi.fn(async () => Promise.reject(new Error("The model is empty")))
		await expect(exportModel(on("automerge:a"), {format: "stl"}, {repo}, {ask})).rejects.toThrow("The model is empty")
		await expect(exportModel(on("a"), {format: "stl"}, {repo}, {ask})).rejects.toThrow(/automerge: url/)
		await expect(exportModel(on("automerge:a"), {format: "obj"}, {repo}, {ask})).rejects.toThrow(/stl, 3mf/)
	})
})
