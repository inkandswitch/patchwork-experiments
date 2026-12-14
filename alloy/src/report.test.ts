import {describe, expect, it} from "vitest"
import {report} from "./report"
import {EXAMPLE} from "./datatype"

describe("the agent's report", () => {
	it("runs every command of the example and says how each went", () => {
		const {text, facts} = report(EXAMPLE)
		expect(text).toContain("6 commands:")
		expect(text).toContain("check Upvote_principle_1 for 3 but 5 UpvoteState: no counterexample within scope")
		expect(text).toContain("show_popular for 3 but 4 UpvoteState: instance found")
		expect((facts as {commands: {status: string}[]}).commands.map(c => c.status)).toEqual(["found", "found", "found", "none", "none", "found"])
	})

	it("shows a counterexample as a trace, with evaluations", () => {
		const broken = EXAMPLE.replace(" or unvote(i, u)", "")
		const {text} = report(broken, {command: "check Upvote_principle_1", evaluate: ["#Item", "some UpvoteState.upvote"]})
		expect(text).toMatch(/COUNTEREXAMPLE found/)
		expect(text).toMatch(/Upvote trace:/)
		expect(text).toMatch(/upvote\(Item\$\d, User\$\d\)/)
		expect(text).toMatch(/unvote\(Item\$\d, User\$\d\)/)
		expect(text).toMatch(/#Item {2}⟹ {2}\d/)
		expect(text).toContain("some UpvoteState.upvote  ⟹  true")
	})

	it("finds a command by its bare name too", () => {
		expect(report(EXAMPLE, {command: "Upvote_invariant_1"}).text).toContain("no counterexample within scope")
	})

	it("says where the source stops parsing, and what to do", () => {
		expect(() => report("sig A { f: }")).toThrow(/does not parse: .* at line 1, column 12\. Fix the source/)
	})

	it("names the commands when asked for one that is not there", () => {
		expect(() => report(EXAMPLE, {command: "nope"})).toThrow(/The commands are: Upvote_upvote_happens;/)
	})
})
