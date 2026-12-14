/**
 * Run every command of an Alloy document and record each verdict in it as
 * it comes (results.ts). What the "run all" task does (run-all-task.ts),
 * kept free of the task system so it can be tested on its own.
 *
 * It stops early, recording nothing more, when the document's text changes
 * under it (a newer text is another asking) or when it is told to stop. Run
 * twice for one text, as tasks may be, it writes the same verdicts again.
 */
import type {DocHandle} from "@automerge/automerge-repo"
import type {AlloyDoc} from "./datatype"
import {load, Session} from "./engine/session"
import {AlloyError} from "./lang/ast"
import {commandTitle} from "./lang/resolve"
import {commandKey, hashSource, recordOf, sameVerdict, type Recorded} from "./results"

export type RunAllCtx = {
	log: (...a: unknown[]) => void
	progress: (v: unknown) => void
	signal?: AbortSignal
}

export type RunAllResult = {hash: string; done: number; of: number; stale: boolean; message: string}

export async function runAll(handle: DocHandle<AlloyDoc>, ctx: RunAllCtx, opts: {maxConflicts?: number} = {}): Promise<RunAllResult> {
	const source = handle.doc()?.source ?? ""
	const hash = hashSource(source)
	const {resolved, problem} = load(source)
	if (!resolved) {
		ctx.log(problem?.message ?? "The model does not parse.")
		return {hash, done: 0, of: 0, stale: false, message: `The model does not parse: ${problem?.message}`}
	}
	const cmds = resolved.commands
	const moved = () => hashSource(handle.doc()?.source ?? "") !== hash
	let done = 0
	for (let i = 0; i < cmds.length; i++) {
		// the solver holds the thread while it works: let a stop, an edit and the writes so far through between commands
		await new Promise(r => setTimeout(r, 0))
		if (ctx.signal?.aborted) break
		if (moved()) {
			ctx.log("The model changed, so the rest were left for the newer text.")
			return {hash, done, of: cmds.length, stale: true, message: "The model changed while its commands ran."}
		}
		const title = commandTitle(cmds[i])
		ctx.progress({done, of: cmds.length, now: title})
		const t0 = Date.now()
		let rec: Recorded
		try {
			const o = new Session(resolved, i, {maxConflicts: opts.maxConflicts}).next()
			rec = recordOf(o, undefined, hash, cmds[i].verb, Date.now() - t0)
		} catch (e) {
			if (!(e instanceof AlloyError)) throw e
			rec = recordOf(undefined, e.message, hash, cmds[i].verb, Date.now() - t0)
		}
		const key = commandKey(cmds, i)
		if (!moved() && !sameVerdict(handle.doc()?.results?.[key], rec)) {
			handle.change(d => {
				d.results ??= {}
				d.results[key] = rec
			})
		}
		ctx.log(`${title}: ${rec.status}`)
		done++
	}
	// forget verdicts for commands this text no longer has
	if (!moved()) {
		const keep = new Set(cmds.map((_, i) => commandKey(cmds, i)))
		const gone = Object.keys(handle.doc()?.results ?? {}).filter(k => !keep.has(k))
		if (gone.length) handle.change(d => gone.forEach(k => delete d.results![k]))
	}
	ctx.progress({done, of: cmds.length})
	return {hash, done, of: cmds.length, stale: false, message: `Ran ${done} of ${cmds.length} commands.`}
}
