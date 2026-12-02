// openscad_export: an agent's way to export a model, beside a person's (the
// editor's Download buttons). Both ask for the same task (task.ts) under the
// same key, through client.ts, so an export a person already made of this
// version is the one the agent gets, and the other way round. A host tool: it
// asks through the Tasks client in a page.

import {exportInputFor, exportKey, exportViaTask} from "./client"
import {EXPORT_FORMATS, isExportFormat, type ExportResult} from "./types"

/** How long a call waits before returning with the export still going. */
export const WAIT_MS = 120_000

type Input = {url?: unknown; format?: unknown}
type Ctx = {repo: any; signal?: AbortSignal}

export async function execute(input: Input, ctx: Ctx, opts: {waitMs?: number; ask?: typeof exportViaTask} = {}) {
	const url = input?.url
	if (typeof url !== "string" || !url.startsWith("automerge:")) throw new Error("Give `url`, the automerge: url of an OpenSCAD document.")
	const format = String(input?.format ?? "").toLowerCase()
	if (!isExportFormat(format)) throw new Error(`Give \`format\`: one of ${EXPORT_FORMATS.join(", ")}.`)

	const asked = await exportInputFor(ctx.repo, url, format)
	const key = exportKey(asked)
	const stopWaiting = new AbortController()
	ctx.signal?.addEventListener("abort", () => stopWaiting.abort(), {once: true})
	let state = "waiting"
	const work = (opts.ask ?? exportViaTask)(ctx.repo, asked, {
		signal: stopWaiting.signal,
		onProgress: view => (state = String((view as {state?: unknown})?.state ?? state)),
	}).then(
		result => ({ended: true as const, ok: true as const, result}),
		error => ({ended: true as const, ok: false as const, error: String((error as Error)?.message ?? error)}),
	)
	let timer: ReturnType<typeof setTimeout> | undefined
	const patience = new Promise<{ended: false}>(resolve => (timer = setTimeout(() => resolve({ended: false}), opts.waitMs ?? WAIT_MS)))
	const outcome = await Promise.race([work, patience])
	clearTimeout(timer)

	if (!outcome.ended) {
		return {
			text: [
				`The ${format.toUpperCase()} export is still ${state} after ${Math.round((opts.waitMs ?? WAIT_MS) / 1000)} s; it goes on (task key "${key}").`,
				state === "waiting" ? "Waiting means no pool serving the person's queue has taken it yet; the queue browser (the Tasks badge in the title bar) says why." : "",
				"Call openscad_export again with the same url and format, while the document is unchanged, to wait for this same export.",
			].filter(Boolean).join("\n"),
			facts: {key, state},
		}
	}
	if (!outcome.ok) throw new Error(outcome.error)
	const r: ExportResult = outcome.result
	const lines = [
		`Exported ${r.name}: ${r.triangles} triangles, ${r.bytes} bytes.`,
		`File document: ${r.url} (in no folder; link it wherever it should go).`,
	]
	if (r.warnings.length) lines.push("", "OpenSCAD warnings:", ...r.warnings.map(w => `  ${w}`))
	return {text: lines.join("\n"), facts: {key, ...r}}
}

export const present = {
	verb: "export",
	detail: (input: Input) => (input?.format ? String(input.format).toUpperCase() : null),
}

export function summarize(_input: unknown, _output: unknown, facts: {name?: string; state?: string} | undefined) {
	return facts?.name ? `exported ${facts.name}` : `export ${facts?.state ?? "asked"}`
}

export default {execute, present, summarize}
