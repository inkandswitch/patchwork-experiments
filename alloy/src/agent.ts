/**
 * The agent's way to run an Alloy document's commands: the same solver the
 * view uses, run in place (the agent's tools already run off the page).
 */
import type {AlloyDoc} from "./datatype"
import {report, type ReportInput} from "./report"

type Input = ReportInput & {url: string}
type Ctx = {repo: {find(url: string): Promise<{doc(): AlloyDoc | undefined}>}}

export default {
	/** how a call reads in the agent's log */
	present: {
		verb: "Run",
		detail: (input: Input) => input.command ?? "every command",
	},
	async execute(input: Input, ctx: Ctx) {
		const handle = await ctx.repo.find(input.url)
		const doc = handle.doc()
		if (typeof doc?.source !== "string") throw new Error("That document is not an Alloy model (it has no source text).")
		return report(doc.source, input)
	},
	summarize(input: Input) {
		return input.command ? `ran ${input.command}` : "ran every command"
	},
}
