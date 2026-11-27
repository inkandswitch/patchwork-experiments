import {describe, expect, it} from "vitest"
import {Repo, initSubduction} from "@automerge/automerge-repo"
import {EXAMPLE, type AlloyDoc} from "./datatype"
import {runAll, type RunAllCtx} from "./run-all"
import {hashSource} from "./results"

await initSubduction()

const quiet = (over: Partial<RunAllCtx> = {}): RunAllCtx => ({log: () => {}, progress: () => {}, ...over})

function fresh(source = EXAMPLE) {
	const repo = new Repo({network: []})
	return repo.create<AlloyDoc>({title: "t", source, results: {}})
}

describe("Run all", () => {
	it("records every command's verdict, stamped with the text's hash", async () => {
		const h = fresh()
		const r = await runAll(h, quiet())
		expect(r).toMatchObject({done: 6, of: 6, stale: false})
		const results = h.doc()!.results!
		expect(Object.keys(results).sort()).toEqual([
			"Upvote_downvote_happens#0",
			"Upvote_unvote_happens#0",
			"Upvote_upvote_happens#0",
			"check Upvote_invariant_1#0",
			"check Upvote_principle_1#0",
			"show_popular#0",
		])
		for (const v of Object.values(results)) expect(v.hash).toBe(hashSource(EXAMPLE))
		expect(results["check Upvote_principle_1#0"].status).toBe("none")
		expect(results["show_popular#0"].status).toBe("found")
	})

	it("writes nothing the second time for the same text, as a task run twice would", async () => {
		const h = fresh()
		await runAll(h, quiet())
		const heads = h.heads()
		await runAll(h, quiet())
		expect(h.heads()).toEqual(heads)
	})

	it("leaves the rest when the text changes under it", async () => {
		const h = fresh()
		let edited = false
		const r = await runAll(
			h,
			quiet({
				progress: () => {
					if (edited) return
					edited = true
					h.change(d => {
						d.source = d.source + "\n-- edited\n"
					})
				},
			}),
		)
		expect(r.stale).toBe(true)
		expect(Object.keys(h.doc()!.results!)).toHaveLength(0)
	})

	it("forgets verdicts of commands the text no longer has", async () => {
		const h = fresh()
		await runAll(h, quiet())
		h.change(d => {
			d.source = d.source.replace(/show_popular: run .*\n/, "")
		})
		await runAll(h, quiet())
		const keys = Object.keys(h.doc()!.results!)
		expect(keys).not.toContain("show_popular#0")
		expect(keys).toHaveLength(5)
	})

	it("stops when told to", async () => {
		const h = fresh()
		const stop = new AbortController()
		stop.abort()
		const r = await runAll(h, quiet({signal: stop.signal}))
		expect(r.done).toBe(0)
	})

	it("records an error as a verdict, and says when the text does not parse", async () => {
		const h = fresh("sig A {}\nrun { some B } for 2\n")
		await runAll(h, quiet())
		expect(Object.values(h.doc()!.results!)[0]).toMatchObject({status: "error", message: expect.stringContaining("no sig, field, pred or fun named B")})
		const bad = fresh("sig A {")
		expect((await runAll(bad, quiet())).message).toMatch(/does not parse/)
	})
})
