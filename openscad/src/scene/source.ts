// scene:source "openscad-model": compile an OpenSCAD doc with the same engine
// the editor uses, and hand the scene a GLB (Y-up, metres, flat normals).
//
// Loaded on the main thread by the scene host via the plugin's load(). The
// engine starts its own worker; its URL is resolved against this package's
// bundle (import.meta.url in render/engine.ts), not against the page.
//
// Renders go through the engine's shared cache (render/engine.ts), the same
// one the editor uses: with the editor and a scene both open on a doc, the
// source compiles once, and a unit change only re-encodes the cached model.
//
// A model's top-level variables are settings of each placement
// (src/parameters.ts): the provider's params(doc) lists them, and the ones a
// placement changes are set over the source's own for that placement's
// render. The source doesn't change, and nor does any other placement.

import type {AutomergeUrl} from "@automerge/automerge-repo"
import type {OpenscadDoc} from "../types"
import {resolveImports, type LoadDatatype, type RepoLike} from "../linkedSources"

export {resolveImports}
import type {Render, RenderImportInput} from "../render/engine"
import {allPositions, toHexColor, type Model} from "../render/model"
import {chainOf, labelOf, type SourceMap} from "../render/sourceMap"
import {computeBounds, computeNormals, encodeGLB} from "./glb.js"
import {zUpToYUpMeters, UNIT_METERS, type Unit} from "./axes"
import {hash53} from "../hash"
import {cleanError} from "../render/run"
import {definesFor, parameterSpecs} from "../parameters"

export {hash53, cleanError}

/** `unit`, and the model's own parameters under `var.<name>` (src/parameters.ts). */
export type BuildParams = {unit?: Unit; [key: string]: unknown}

export type BuildResult = {
	kind: "glb"
	glb: Uint8Array
	meta?: {bounds?: {min: number[]; max: number[]}; notes?: string}
}


export type BuildArgs = {
	doc: OpenscadDoc
	params?: BuildParams
	repo?: RepoLike
	handle?: unknown
	url?: string
	/** The host's (scene README, "Writing a provider"): aborted, the result isn't wanted. */
	signal?: AbortSignal
}

/**
 * Everything build() reads from the OpenSCAD doc itself: the source text and
 * the import bindings, in order (name -> doc url; the order is the order the
 * engine binds them in). build() does not read the title (the GLB mesh has a
 * fixed name) or an import's display label, so neither ever rebuilds.
 *
 * The *content* of imported docs is deliberately not in here: fingerprint()
 * only sees this doc, and the scene host covers the imported docs itself by
 * recording the heads of every doc dependencies() lists.
 *
 * It describes the *inputs* only. When build() starts making different output
 * from the same inputs (a new engine flag, a changed transform), bump the
 * provider's `version` in src/index.ts rather than the `scad1:` prefix: the
 * host restales every render built by an older version, once, and a render
 * built by a newer version is never stale to an older one.
 */
export function fingerprint(doc: OpenscadDoc | undefined): string {
	const source = String(doc?.source ?? "")
	const imports = (doc?.imports ?? []).map(imp => [String(imp.name), String(imp.docUrl)])
	return `scad1:${hash53(JSON.stringify([source, imports]))}`
}

/**
 * The other docs build() reads: every imported doc, once each, in binding
 * order. Not transitive, because build() isn't: each import is read once with
 * repo.find() and bound as that doc's JSON, and any urls inside it are just
 * data to OpenSCAD. The host subscribes to these and rebuilds when their heads
 * move; one that can't be loaded binds to {} (see resolveImports).
 */
export function dependencies(doc: OpenscadDoc | undefined): AutomergeUrl[] {
	const urls = (doc?.imports ?? []).map(imp => imp?.docUrl).filter((u): u is AutomergeUrl => typeof u === "string" && u !== "")
	return [...new Set(urls)]
}

/**
 * What a part's node says about its source, in `extras.source` (the glTF
 * slot for anything else): its label (the innermost of the model's own
 * modules that placed it, else the shape), the chain of calls that placed it
 * as "name:line" (outermost first; a library's with "file:" in front), and
 * the call in the document's own source that made it, to show in its code.
 */
export type PartSource = {
	label: string
	chain: string[]
	at?: {line: number; col: number; from: number; to: number}
}

/** Each part's triangles, by colour: the meshes of a GLB with a node per part. */
function partsOf(model: Model, map: SourceMap): {record: number; byColour: Map<number, number[]>}[] {
	const parts = new Map<number, Map<number, number[]>>()
	model.parts.forEach((part, pi) => {
		const ids = map.faces[pi]
		for (let t = 0; t < part.positions.length / 9; t++) {
			const r = ids?.[t] ?? -1
			let byColour = parts.get(r)
			if (!byColour) parts.set(r, (byColour = new Map()))
			let tris = byColour.get(pi)
			if (!tris) byColour.set(pi, (tris = []))
			tris.push(t)
		}
	})
	return [...parts].sort((a, b) => a[0] - b[0]).map(([record, byColour]) => ({record, byColour}))
}

/**
 * OpenSCAD model (Z-up, `unit`) -> GLB (Y-up, metres) with flat per-face
 * normals, a primitive per colour. Uncoloured triangles get no material, so
 * the viewer's default applies; a colour with alpha < 1 blends. Colours go to
 * glb.js as sRGB hex, which it linearises.
 *
 * With a source map, a mesh and node per part, the node named by the part's
 * label and saying where it came from in `extras.source` (PartSource); the
 * triangles no part claims go in a last node named `name`. Without one, a
 * single mesh named `name`.
 */
export function modelToGLB(model: Model, unit: Unit = "mm", name = "OpenSCAD", map: SourceMap | null = null): BuildResult & {triangles: number} {
	const primitive = (pi: number, positions: Float32Array) => {
		const p = zUpToYUpMeters(positions, unit)
		const color = model.parts[pi].color
		return {positions: p, normals: computeNormals(p), ...(color ? {color: toHexColor(color)} : {})}
	}
	let glb: Uint8Array
	if (!map) {
		glb = encodeGLB({meshes: [{name, primitives: model.parts.map((part, pi) => primitive(pi, part.positions))}]})
	} else {
		const meshes: {name: string; primitives: ReturnType<typeof primitive>[]}[] = []
		const nodes: {name: string; mesh: number; extras?: {source: PartSource}}[] = []
		for (const {record, byColour} of partsOf(model, map)) {
			const primitives = [...byColour].map(([pi, tris]) => {
				const src = model.parts[pi].positions
				const out = new Float32Array(tris.length * 9)
				tris.forEach((t, k) => out.set(src.subarray(t * 9, t * 9 + 9), k * 9))
				return primitive(pi, out)
			})
			if (record < 0) {
				meshes.push({name, primitives})
				nodes.push({name, mesh: meshes.length - 1})
				continue
			}
			const chain = chainOf(map, record)
			const own = chain.filter(s => s.file === "").at(-1)
			const source: PartSource = {
				label: labelOf(map, record),
				chain: chain.map(s => `${s.file ? `${s.file}:` : ""}${s.name}:${s.line}`),
				...(own ? {at: {line: own.line, col: own.col, from: own.from, to: own.to}} : {}),
			}
			meshes.push({name: source.label, primitives})
			nodes.push({name: source.label, mesh: meshes.length - 1, extras: {source}})
		}
		glb = encodeGLB({meshes, nodes})
	}
	const bounds = computeBounds(zUpToYUpMeters(allPositions(model), unit))
	return {kind: "glb", glb, triangles: model.triangles, meta: bounds ? {bounds} : {}}
}

function countWarnings(logs: string[]): number {
	return logs.filter(line => /^\s*WARNING:/i.test(line)).length
}

/**
 * Build a SourceImpl around a renderer. This keeps no cache of its own: the
 * default export passes the engine's shared renderScad, whose cache is keyed
 * by source + import JSON, so changing only the unit re-encodes without
 * running OpenSCAD again (and a render the editor already did is reused).
 */
export function createOpenscadSource(render: () => Promise<Render>, loadDatatype?: LoadDatatype) {
	return {
		fingerprint,
		dependencies,

		/**
		 * The model's own parameters (src/parameters.ts), after the metadata's
		 * `unit`: what its source sets at the top, each a setting of the
		 * placement. Reads the source, which the fingerprint covers.
		 */
		params(doc: OpenscadDoc | undefined) {
			return parameterSpecs(String(doc?.source ?? ""))
		},

		async build({doc, params, repo, url, handle, signal}: BuildArgs): Promise<BuildResult> {
			if (!doc) throw new Error("OpenSCAD document is not available")
			signal?.throwIfAborted()
			const unit: Unit = params?.unit && params.unit in UNIT_METERS ? params.unit : "mm"
			const source = String(doc.source ?? "")
			const {imports, missing} = await resolveImports(doc, repo, loadDatatype, url ?? (handle as {url?: string} | undefined)?.url)
			// the parameters this placement sets to something else than the source does; with none,
			// the render is the source's own, the one the editor asks for
			const defines = definesFor(source, params)

			let result
			try {
				const run = await render()
				result = await (defines.length ? run(source, imports, defines) : run(source, imports))
			} catch (err) {
				throw cleanError(err)
			}
			// (the render ran out in the shared engine, whose cache keeps it; what is no longer wanted isn't encoded)
			signal?.throwIfAborted()

			// A fixed mesh name: the title is not in the fingerprint, so a name
			// taken from it would go stale on rename. The scene outline shows
			// the scene object's own name anyway.
			// a node per part, named by its label, when the second render says which source made what
			const map = (await result.sourceMap) ?? null
			const {triangles, ...out} = modelToGLB(result.model, unit, "OpenSCAD", map)
			const notes = [`${triangles} triangles`]
			if (defines.length) notes.push(`set here: ${defines.join("; ")}`)
			if (!result.cached) notes.push(`rendered in ${(result.elapsedMillis / 1000).toFixed(1)} s`)
			const warnings = countWarnings(result.logs)
			if (warnings) notes.push(`${warnings} warning${warnings === 1 ? "" : "s"}`)
			if (missing.length) notes.push(`import${missing.length === 1 ? "" : "s"} unavailable: ${missing.join(", ")}`)
			if (triangles === 0) notes.push("no geometry")
			return {...out, meta: {...out.meta, notes: notes.join(", ")}}
		},
	}
}

export default createOpenscadSource(async () => (await import("../render/engine")).renderScad)
