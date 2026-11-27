// "Run all" as work: what the view's Run all button asks of the task system
// (doWork, under a key naming the document and its text), so that the checks
// run on one of the person's machines, go on when the page closes, and are
// done once however many pages ask. It runs in a pool's worker, so it touches
// no DOM and imports by bare name only the plugin registry, which every pool
// has; the solver is in this file.
//
// Its input is { doc: <the Alloy document's url> }. Each verdict is written
// into the document as it is found (run-all.ts), so a page that closed and
// opened again, or another of the person's devices, shows them.

import {getRegistry} from "@inkandswitch/patchwork-plugins"
import type {DocHandle} from "@automerge/automerge-repo"
import type {AlloyDoc} from "./datatype"
import {runAll, type RunAllCtx} from "./run-all"

export const UNREACHABLE = "The Alloy model could not be opened to run its commands."

export default async function runAllTask(input: {doc?: string}, ctx: RunAllCtx & {repo: unknown}) {
	const url = input?.doc
	if (typeof url !== "string" || !url.startsWith("automerge:")) throw new Error("No Alloy model was named to run.")
	const {module: tasks} = (await getRegistry("patchwork:library").loadWhenReady("tasks-next")) as {module: {findWhenThere(repo: unknown, url: string): Promise<DocHandle<AlloyDoc>>}}
	// what findWhenThere throws names the doc by its url, which is no message for a person
	const handle = await tasks.findWhenThere(ctx.repo, url).catch(() => {
		throw new Error(UNREACHABLE)
	})
	return runAll(handle, ctx)
}
