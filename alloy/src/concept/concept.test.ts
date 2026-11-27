import {describe, expect, it} from "vitest"
import {parse} from "../lang/parser"
import {printModule} from "../lang/print"
import {commandTitle, resolve} from "../lang/resolve"
import {Session} from "../engine/session"

const UPVOTE = `
concept Upvote [Item, User]
purpose rank items by popularity, so that
  the best ones float to the top
state
  upvotes, downvotes: Item -> set User
actions
  upvote (i: Item, u: User)
    when u not in i.upvotes
    upvotes += i -> u
    downvotes -= i -> u
  downvote (i: Item, u: User)
    when u not in i.downvotes
    downvotes += i -> u
    upvotes -= i -> u
  unvote (i: Item, u: User)
    upvotes -= i -> u
    downvotes -= i -> u
principle
  after upvote(i, u) then u in i.upvotes until downvote(i, u) or unvote(i, u)
  after upvote(i, u) then u not in i.downvotes
invariant
  no upvotes & downvotes
`

function results(src: string) {
	const r = resolve(parse(src))
	return Object.fromEntries(r.commands.map((c, i) => [commandTitle(c), new Session(r, i).next().status]))
}

describe("a concept elaborates into Alloy that checks", () => {
	it("keeps its purpose, state and actions", () => {
		const r = resolve(parse(UPVOTE))
		const c = r.concepts[0]
		expect(c.purpose).toBe("rank items by popularity, so that\n  the best ones float to the top")
		expect(c.fields).toEqual(["upvotes", "downvotes"])
		expect(c.actions.map(a => a.name)).toEqual(["upvote", "downvote", "unvote"])
		expect(r.sigs.has("Item") && r.sigs.has("User") && r.sigs.has("UpvoteState")).toBe(true)
	})

	it("shows every action can happen, and holds its principles and invariants", () => {
		expect(results(UPVOTE)).toEqual({
			Upvote_upvote_happens: "found",
			Upvote_downvote_happens: "found",
			Upvote_unvote_happens: "found",
			"check Upvote_principle_1": "none",
			"check Upvote_principle_2": "none",
			"check Upvote_invariant_1": "none",
		})
	})

	it("finds the counterexample when a principle forgets an action", () => {
		const broken = UPVOTE.replace("until downvote(i, u) or unvote(i, u)", "until downvote(i, u)")
		expect(results(broken)["check Upvote_principle_1"]).toBe("found")
	})

	it("finds the counterexample when an action breaks an invariant", () => {
		const broken = UPVOTE.replace("    downvotes -= i -> u\n  downvote", "  downvote")
		expect(results(broken)["check Upvote_invariant_1"]).toBe("found")
	})

	it("starts every trace empty and records one action a step", () => {
		const r = resolve(parse(UPVOTE))
		const s = new Session(r, 0)
		const o = s.next()
		expect(o.status).toBe("found")
		expect(s.evaluate("no UpvoteOrd/first.upvotes")).toEqual({kind: "bool", value: true})
		expect(s.evaluate("all s: UpvoteState | lone s.upvote and lone s.downvote and lone s.unvote")).toEqual({kind: "bool", value: true})
		expect(s.evaluate("no UpvoteOrd/last.upvote")).toEqual({kind: "bool", value: true})
	})
})

const RESERVATION = `
concept Reservation [User, Resource]
purpose manage efficient use of shared resources
state
  available: set Resource
  reservations: User -> set Resource
actions
  provide (r: Resource)
    when r not in available + User.reservations
    available += r
  retract (r: Resource)
    when r in available
    available -= r
  reserve (u: User, r: Resource)
    when r in available
    reservations += u -> r
    available -= r
  cancel (u: User, r: Resource)
    when r in u.reservations
    reservations -= u -> r
    available += r
  use (u: User, r: Resource)
    when r in u.reservations
principle
  after reserve(u, r) then can use(u, r) until cancel(u, r)
`

describe("principles with can, until and _", () => {
	it("holds when the actions respect the reservation", () => {
		expect(results(RESERVATION)["check Reservation_principle_1"]).toBe("none")
	})

	it("fails when another action takes the resource away", () => {
		const broken = RESERVATION.replace("    when r in available\n    available -= r\n  reserve", "    available -= r\n    reservations := reservations - User -> r\n  reserve")
		expect(results(broken)["check Reservation_principle_1"]).toBe("found")
		// naming every action that can take it away mends the principle
		const mended = broken.replace("until cancel(u, r)", "until cancel(u, r) or retract(r)")
		expect(results(mended)["check Reservation_principle_1"]).toBe("none")
	})

	it("reads _ as any value", () => {
		const anyCancel = RESERVATION.replace("until cancel(u, r)", "until cancel(_, r)")
		expect(results(anyCancel)["check Reservation_principle_1"]).toBe("none")
	})

	it("chains actions on consecutive steps", () => {
		const chained = RESERVATION.replace(
			"after reserve(u, r) then can use(u, r) until cancel(u, r)",
			"after reserve(u, r), cancel(u, r) then r in available",
		)
		expect(results(chained)["check Reservation_principle_1"]).toBe("none")
	})
})

describe("the generated Alloy", () => {
	it("prints to text that parses and checks the same", () => {
		for (const src of [UPVOTE, RESERVATION]) {
			const text = printModule(resolve(parse(src)).paragraphs)
			expect(results(text)).toEqual(results(src))
		}
	})

	it("mixes with plain Alloy about the concept", () => {
		const src = `${UPVOTE}
			assert NoVoteTwice { all s: UpvoteState | no s.upvote & s.downvote }
			check NoVoteTwice for 3 but 4 UpvoteState
		`
		expect(results(src)["check NoVoteTwice"]).toBe("none")
	})

	it("points at the concept text when something is wrong", () => {
		const bad = UPVOTE.replace("upvotes += i -> u", "votes += i -> u")
		expect(() => resolve(parse(bad))).toThrow(/votes is not part of Upvote's state/)
	})
})
