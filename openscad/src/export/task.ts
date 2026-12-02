// Export as a task of the Tasks package: render an OpenSCAD document to STL or
// 3MF in one of the person's pools (a worker of their browser, or a Node
// machine of theirs), keep the file as a file document, and return its URL.
// Built on its own as dist/export-task.js (vite.config.ts); the editor's
// Download buttons and the `openscad_export` agent tool ask for it through
// client.ts.
//
// It runs the engine in the task's own thread (render/run.ts), not in the
// editor's render worker: a pool's worker has no DOM, and a SharedWorker can't
// start a worker of its own. The engine's files sit beside this module
// (dist/<ENGINE_DIR>/), so wherever the package's dist/ is, they are too.
//
// A run that is taken again elsewhere makes a second file document; the
// result names one of them, and the other is unreferenced, which is harmless.

import {ENGINE_DIR} from "../render/engineFiles"
import {cleanError, runOpenscad, type EngineUrls} from "../render/run"
import {parseOFF, to3MF, toBinarySTL, type Model} from "../render/model"
import {resolveImports, type LoadDatatype} from "../linkedSources"
import type {OpenscadDoc} from "../types"
import {EXPORT_FORMATS, exportName, isExportFormat, type ExportFormat, type ExportInput, type ExportResult} from "./types"

export type {ExportFormat, ExportInput, ExportResult}

const FORMATS = {
	stl: {extension: "stl", mimeType: "model/stl", encode: (model: Model) => toBinarySTL(model)},
	"3mf": {extension: "3mf", mimeType: "model/3mf", encode: (model: Model, name?: string) => to3MF(model, name)},
} satisfies Record<ExportFormat, unknown>

type Handle = {
	doc(): unknown
	heads?(): string[]
	view?(heads: string[]): {doc(): unknown}
	containsHeads?(heads: string[]): boolean
	on(event: "change", fn: () => void): void
	off(event: "change", fn: () => void): void
}

type Repo = {
	find(url: string): Promise<Handle>
	create2?(value: unknown): Promise<{url: string}>
	create?(value: unknown): {url: string}
}

export type ExportCtx = {
	repo: Repo
	log?(...args: unknown[]): void
	progress?(value: unknown): void
	signal?: AbortSignal
}

/** How long a document may take to reach the version asked for here before the task gives up. */
export const HEADS_WAIT_MS = 60_000

/**
 * A document as of `heads`, once this machine has every change they name (a
 * view at heads it lacks would quietly leave those changes out); without
 * heads, as it is here now.
 */
export async function docAt(ctx: Pick<ExportCtx, "repo" | "signal">, url: string, heads?: string[], waitMs = HEADS_WAIT_MS): Promise<{doc: unknown; heads: string[]}> {
	const handle = await ctx.repo.find(url)
	ctx.signal?.throwIfAborted()
	if (!heads?.length) return {doc: handle.doc(), heads: [...(handle.heads?.() ?? [])]}
	const read = () => {
		const has = typeof handle.containsHeads === "function" ? handle.containsHeads(heads) : true
		if (!has) return null
		return {doc: handle.view ? handle.view(heads).doc() : handle.doc(), heads: [...heads]}
	}
	const now = read()
	if (now) return now
	return new Promise((resolve, reject) => {
		const done = () => {
			clearTimeout(timer)
			handle.off("change", onChange)
			ctx.signal?.removeEventListener("abort", onAbort)
		}
		const onChange = () => {
			const got = read()
			if (!got) return
			done()
			resolve(got)
		}
		const onAbort = () => {
			done()
			reject(new Error("The task was cancelled"))
		}
		const timer = setTimeout(() => {
			done()
			reject(new Error(`${url} did not reach the version asked for on this machine within ${waitMs / 1000} s.`))
		}, waitMs)
		handle.on("change", onChange)
		ctx.signal?.addEventListener("abort", onAbort, {once: true})
	})
}

// Resolved against this module (dist/export-task.js), so the engine is found
// wherever the package is: a browser's service-worker URL or a Node machine's
// copy on disk. (`here`, not a literal import.meta.url in new URL(), which
// vite would try to bundle.)
const here = import.meta.url
export const ENGINE: EngineUrls = {
	js: new URL(`${ENGINE_DIR}/openscad.js`, here).href,
	wasm: new URL(`${ENGINE_DIR}/openscad.wasm`, here).href,
}

export async function exportModel(
	input: ExportInput,
	ctx: ExportCtx,
	opts: {engine?: EngineUrls; loadDatatype?: LoadDatatype} = {},
): Promise<ExportResult> {
	if (!input || typeof input.docUrl !== "string" || !input.docUrl.startsWith("automerge:")) {
		throw new Error("Give `docUrl`, the automerge: url of an OpenSCAD document.")
	}
	if (!isExportFormat(input.format)) {
		throw new Error(`Unknown format ${JSON.stringify(input.format)}: give one of ${EXPORT_FORMATS.join(", ")}.`)
	}
	const log = (...args: unknown[]) => ctx.log?.(...args)

	const {doc, heads} = await docAt(ctx, input.docUrl, input.heads)
	const scad = doc as OpenscadDoc | undefined
	const source = scad?.source as unknown
	const text = typeof source === "string" ? source : typeof (source as {val?: unknown})?.val === "string" ? (source as {val: string}).val : null
	if (text === null) throw new Error(`${input.docUrl} is not an OpenSCAD document: it has no source.`)
	ctx.signal?.throwIfAborted()

	// The imports, each at the version asked for (or as it is here), bound as
	// the editor binds them.
	const importHeads = input.importHeads ?? {}
	const repo = {
		find: async (url: string) => {
			const at = await docAt(ctx, url, importHeads[url])
			return {doc: () => at.doc}
		},
	}
	const {imports, missing} = await resolveImports(scad ?? {}, repo as any, opts.loadDatatype, input.docUrl)
	if (missing.length) log(`imports not available, bound to {}: ${missing.join(", ")}`)
	ctx.signal?.throwIfAborted()

	log(`rendering ${input.format.toUpperCase()}`)
	ctx.progress?.({phase: "rendering"})
	let run
	try {
		run = await runOpenscad(text, imports, opts.engine ?? ENGINE)
	} catch (err) {
		throw cleanError(err)
	}
	const model = parseOFF(run.off)
	log(`OpenSCAD took ${Math.round(run.elapsedMillis)} ms: ${model.triangles} triangles`)
	if (model.triangles === 0) throw new Error("The model is empty: OpenSCAD made no triangles, so there is nothing to export.")
	ctx.signal?.throwIfAborted()

	const format = FORMATS[input.format]
	const name = exportName(scad?.title, input.format)
	const content = format.encode(model, scad?.title || undefined)
	ctx.progress?.({phase: "saving"})
	const file = {
		"@patchwork": {type: "file"},
		name,
		extension: format.extension,
		mimeType: format.mimeType,
		content,
	}
	const made = ctx.repo.create2 ? await ctx.repo.create2(file) : ctx.repo.create?.(file)
	if (!made?.url) throw new Error("This machine's repo could not make a document for the file.")
	log(`saved ${name}: ${content.byteLength} bytes`)

	return {
		url: made.url,
		name,
		format: input.format,
		bytes: content.byteLength,
		triangles: model.triangles,
		heads,
		warnings: run.logs.filter(line => /^WARNING\b/.test(line)).slice(0, 50),
	}
}

/** The task: `(input, ctx) => result`, as the Tasks package runs it. */
export default function exportTask(input: ExportInput, ctx: ExportCtx): Promise<ExportResult> {
	return exportModel(input, ctx)
}
