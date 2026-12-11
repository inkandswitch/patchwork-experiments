/**
 * The `run` method of the alloy interface (src/index.ts, tool alloy_run): the
 * agent's way to run an Alloy document's commands. The same solver the view
 * uses, run in place (the agent's tools already run off the page).
 */
import type {AlloyDoc} from "./datatype"
import {report, type ReportInput} from "./report"

type Handle = {doc(): AlloyDoc | undefined}

export async function run(handle: Handle, input: ReportInput) {
	const doc = handle.doc()
	if (typeof doc?.source !== "string") throw new Error("That document is not an Alloy model (it has no source text).")
	return report(doc.source, input)
}

/** The interface's methods by name. */
export const methods = {run}
