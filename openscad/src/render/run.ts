// One run of OpenSCAD (compiled to WebAssembly) in whatever thread calls it:
// the render worker (worker.ts) and the export task (export/task.ts) both run
// the engine through here. It needs no DOM and no worker global: in a browser
// the engine's files are fetched, on a Node machine (a task pool's host) a
// file: URL is read from disk.
//
// The wasm is fetched and compiled once per thread, and every run
// instantiates that compiled module afresh: OpenSCAD's globals don't reset
// between runs.

import {openscadArgs} from "./args"
import {explainMissingIncludes, sourceFiles, withBindings} from "./includes"
import type {RenderImportInput as ImportInput} from "./engine"

export type LoadProgress = {
	phase: "downloading" | "starting"
	loaded: number
	total: number | null
}

export type EngineUrls = {
	/** the Emscripten ES module; its default export makes an engine instance */
	js: string
	wasm: string
}

let progressListener: ((p: LoadProgress) => void) | null = null

/** Where engine-loading progress goes (one listener: the thread's own). */
export function onEngineProgress(listener: ((p: LoadProgress) => void) | null): void {
	progressListener = listener
}

/** Fetch the wasm, reporting progress, without needing an application/wasm content type. */
async function downloadWasm(url: string): Promise<ArrayBuffer> {
	if (url.startsWith("file:")) {
		// A Node machine's copy of the package, on disk. (A variable, so no
		// bundler tries to resolve a Node module for the browser build.)
		const fs = "node:fs/promises"
		const {readFile} = await import(/* @vite-ignore */ fs)
		const bytes: Uint8Array = await readFile(new URL(url))
		return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
	}
	const response = await fetch(url)
	if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
	const total = Number(response.headers.get("content-length")) || null
	let loaded = 0
	const chunks: Uint8Array[] = []
	const reader = response.body.getReader()
	for (;;) {
		const {done, value} = await reader.read()
		if (done) break
		chunks.push(value)
		loaded += value.byteLength
		progressListener?.({phase: "downloading", loaded, total})
	}
	return new Blob(chunks as BlobPart[]).arrayBuffer()
}

type EngineModule = {
	FS: any
	callMain(args: string[]): number
}

type Factory = (opts: Record<string, unknown>) => Promise<EngineModule>

let enginePromise: Promise<{factory: Factory; wasm: WebAssembly.Module}> | null = null

function loadEngine(urls: EngineUrls) {
	if (!enginePromise) {
		enginePromise = (async () => {
			const [wasm, mod] = await Promise.all([
				downloadWasm(urls.wasm).then(bytes => {
					progressListener?.({phase: "starting", loaded: 0, total: null})
					return WebAssembly.compile(bytes)
				}),
				import(/* @vite-ignore */ urls.js),
			])
			return {factory: mod.default as Factory, wasm}
		})().catch(err => {
			enginePromise = null
			throw new Error(`Failed to load the OpenSCAD engine: ${(err as Error)?.message ?? err}`)
		})
	}
	return enginePromise
}

/** The engine prints this on every run; it is not part of any error. */
const NOISE = /^Could not initialize localization.*$/gm

/** An engine error with the engine's start-up noise removed. */
export function cleanError(err: unknown): Error {
	const message = String((err as Error)?.message ?? err).replace(NOISE, "").replace(/\n{2,}/g, "\n").trim()
	return new Error(message || "OpenSCAD failed without a message")
}

export type Run = {off: string; logs: string[]; elapsedMillis: number}

/**
 * One run of the engine: `source` as /input.scad, the imports' JSON under
 * /imports, and the linked docs' OpenSCAD source where include/use find it
 * (`files`, by default the imports' own: render/includes.ts sourceFiles).
 * `defines` set top-level variables over the source's own (render/args.ts).
 * Resolves to the model as OFF (a colour per face) and the engine's console.
 */
export async function runOpenscad(source: string, imports: ImportInput[], urls: EngineUrls, files = sourceFiles(imports), defines: readonly string[] = []): Promise<Run> {
	const {factory, wasm} = await loadEngine(urls)
	const logs: string[] = []
	const start = performance.now()

	const instance = await factory({
		noInitialRun: true,
		print: (text: string) => logs.push(text),
		printErr: (text: string) => logs.push(text),
		instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
			WebAssembly.instantiate(wasm, imports).then(i => done(i, wasm))
			return {}
		},
	})

	// Imported docs are written as JSON files and bound to a variable of the
	// same name by a line joined onto the source's first line (so line numbers
	// stay exact). Linked docs with OpenSCAD source are also written where
	// include <name.scad> / use <name.scad> find them, next to /input.scad.
	if (imports.length > 0) {
		instance.FS.mkdir("/imports")
		for (const imp of imports) instance.FS.writeFile(`/imports/${imp.name}.json`, imp.json)
		for (const file of files) instance.FS.writeFile(`/${file.path}`, file.text)
	}
	instance.FS.writeFile("/input.scad", withBindings(source, imports))

	let exitCode: number
	try {
		exitCode = instance.callMain(openscadArgs({input: "/input.scad", output: "/model.off", defines}))
	} catch (e) {
		throw new Error([explainMissingIncludes(logs, imports), `${(e as Error)?.message ?? e}`, ...logs].filter(Boolean).join("\n"))
	}
	// OpenSCAD only warns about an include it can't find and carries on with
	// every name undefined; say what to do instead of rendering that.
	const missing = explainMissingIncludes(logs, imports)
	if (missing) throw new Error([missing, ...logs].join("\n"))
	if (exitCode !== 0) {
		throw new Error(logs.join("\n") || `OpenSCAD exited with code ${exitCode}`)
	}
	const off = instance.FS.readFile("/model.off", {encoding: "utf8"}) as string
	return {off, logs, elapsedMillis: performance.now() - start}
}
