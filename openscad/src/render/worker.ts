/// <reference lib="webworker" />
// Runs OpenSCAD off the main thread for the editor and the scene. The engine
// is vendored into this package (dist/<ENGINE_DIR>/, see engineFiles.ts); the
// main thread resolves its URLs against the package bundle and sends them
// with each render. Each render is one run of the engine (run.ts), then a
// second, labelled run for the source map.

import {parseOFF, type Model} from "./model"
import {sourceFiles} from "./includes"
import type {RenderImportInput as ImportInput} from "./engine"
import {buildSourceMap, labelAll, type SourceMap} from "./sourceMap"
import {onEngineProgress, runOpenscad as run, type EngineUrls, type LoadProgress} from "./run"

declare const self: DedicatedWorkerGlobalScope

type RenderRequest = {
	id: number
	type: "render"
	source: string
	imports?: ImportInput[]
	/** `name=value` definitions set over the source's own (render/args.ts) */
	defines?: string[]
	engine: EngineUrls
}

type OutgoingMessage =
	| {type: "progress"; progress: LoadProgress}
	| {type: "result"; id: number; ok: true; model: Model; logs: string[]; elapsedMillis: number}
	| {type: "result"; id: number; ok: false; error: string; logs: string[]}
	// after an ok result, from a second, labelled render (render/sourceMap.ts); null if that failed
	| {type: "sourcemap"; id: number; map: SourceMap | null; error?: string}

function post(msg: OutgoingMessage, transfer?: Transferable[]) {
	// @ts-expect-error structured-clone postMessage overload
	self.postMessage(msg, transfer)
}

onEngineProgress(progress => post({type: "progress", progress}))

/**
 * Which source made which of `model`'s triangles: the same render again,
 * every file labelled (render/sourceMap.ts), with the same definitions.
 */
async function sourceMapFor(model: Model, source: string, imports: ImportInput[], urls: EngineUrls, defines: string[]): Promise<SourceMap> {
	const labelled = labelAll(source, sourceFiles(imports))
	const out = await run(labelled.source.text, imports, urls, labelled.files, defines)
	return buildSourceMap(
		model.parts.map(p => p.positions),
		parseOFF(out.off),
		out.logs,
		[labelled.source, ...labelled.files],
	)
}

/** The newest request's id: a source map for an older one is skipped rather than make it wait. */
let latest = 0

self.addEventListener("message", async (e: MessageEvent<RenderRequest>) => {
	const {id, source, imports = [], defines = [], engine} = e.data
	latest = Math.max(latest, id)
	let model: Model
	try {
		const out = await run(source, imports, engine, undefined, defines)
		// parsed here, off the main thread; the editor and the scene both want the mesh
		model = parseOFF(out.off)
		// the buffers go to the page; the source map needs its own copy
		const kept: Model = {...model, parts: model.parts.map(p => ({...p, positions: p.positions.slice()}))}
		post({type: "result", id, ok: true, model, logs: out.logs, elapsedMillis: out.elapsedMillis}, model.parts.map(p => p.positions.buffer))
		model = kept
	} catch (err) {
		post({type: "result", id, ok: false, error: String((err as Error)?.message ?? err), logs: []})
		return
	}
	// Second: the source map. The model is already on its way, and this never
	// fails it. Let any request that came in meanwhile go first: someone typing
	// wants the next model, not this one's map.
	await new Promise(resolve => setTimeout(resolve, 0))
	if (latest > id) {
		post({type: "sourcemap", id, map: null, error: "superseded"})
		return
	}
	try {
		const map = await sourceMapFor(model, source, imports, engine, defines)
		post({type: "sourcemap", id, map}, map.faces.map(f => f.buffer))
	} catch (err) {
		post({type: "sourcemap", id, map: null, error: String((err as Error)?.message ?? err)})
	}
})
