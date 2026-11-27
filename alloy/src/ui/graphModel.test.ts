import {describe, expect, it} from "vitest"
import {parse} from "../lang/parser"
import {resolve} from "../lang/resolve"
import {Session} from "../engine/session"
import {graphOf} from "./graphModel"

function instanceOf(src: string, index = 0) {
	const s = new Session(resolve(parse(src)), index)
	return s.next().instance!
}

describe("the graph of an instance", () => {
	it("draws binary fields as edges and subset sigs as tags", () => {
		const inst = instanceOf("sig A { r: set A } sig Hot in A {} run { some r and some Hot } for 2")
		const g = graphOf(inst, null)
		expect(g.edges.length).toBeGreaterThan(0)
		expect(g.edges.every(e => e.label.split(", ").every(l => l === "r"))).toBe(true)
		expect(g.nodes.some(n => n.tags.includes("Hot"))).toBe(true)
	})

	it("projected over a concept's states, shows each state's components and nothing of the others", () => {
		const src = `
			concept Tag [Item]
			state
			  tagged: set Item
			actions
			  tag (i: Item)
			    tagged += i
			run { some s: TagState | some s.tagged } for 2 but 3 TagState
		`
		const r = resolve(parse(src))
		const s = new Session(r, r.commands.findIndex(c => !c.from))
		const inst = s.next().instance!
		const order = inst.orderings[0]
		const hidden = new Set(["TagState.tag"])
		const views = order.atoms.map(atom => graphOf(inst, {sig: "TagState", atom}, hidden))
		// no state atoms drawn, the first state empty, and some later state tags an item
		for (const g of views) expect(g.nodes.every(n => n.sig !== "TagState")).toBe(true)
		expect(views[0].nodes.every(n => n.tags.length === 0)).toBe(true)
		expect(views.some(g => g.nodes.some(n => n.tags.includes("tagged")))).toBe(true)
		// the action's own field is hidden: the stepper names it instead
		expect(views.every(g => g.nodes.every(n => !n.tags.includes("tag")))).toBe(true)
	})
})
