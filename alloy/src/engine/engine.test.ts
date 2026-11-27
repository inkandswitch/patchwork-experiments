import {describe, expect, it} from "vitest"
import {parse} from "../lang/parser"
import {resolve} from "../lang/resolve"
import {Session, type Outcome} from "./session"

function session(src: string, index = 0, opts: {symmetry?: boolean} = {}) {
	return new Session(resolve(parse(src)), index, opts)
}

/** the outcome of every command in the source, in order */
function outcomes(src: string): Outcome[] {
	const r = resolve(parse(src))
	return r.commands.map((_, i) => new Session(r, i).next())
}

function count(src: string, opts: {symmetry?: boolean} = {}): number {
	const s = session(src, 0, opts)
	let n = 0
	while (s.next().status === "found") n++
	return n
}

/** each `check` in the source must hold, and each `run` must have an instance */
function expectAllHold(src: string) {
	for (const o of outcomes(src)) {
		const want = o.verb === "check" ? "none" : "found"
		expect(`${o.title}: ${o.status}`).toBe(`${o.title}: ${want}`)
	}
}

describe("instances, counted exactly", () => {
	it("counts subsets of a sig, with and without symmetry breaking", () => {
		// 0..3 atoms: four instances up to isomorphism, eight labelled ones
		expect(count("sig A {} run {} for 3")).toBe(4)
		expect(count("sig A {} run {} for 3", {symmetry: false})).toBe(8)
	})

	it("counts directed graphs with loops on at most two nodes", () => {
		// unlabelled: 1 (empty) + 2 (one node) + 10 (two nodes)
		expect(count("sig N { e: set N } run {} for 2")).toBe(13)
		// labelled: 1 + 2*2 + 16
		expect(count("sig N { e: set N } run {} for 2", {symmetry: false})).toBe(21)
	})

	it("counts total functions", () => {
		// exactly 2 As and 3 Bs, f: one B: 3^2 labelled functions; up to renaming, two
		// (both As map to one B, or to different ones). Breaking symmetry by
		// neighbouring swaps alone may keep more than one of a class, never fewer.
		const src = "sig A { f: one B } sig B {} run {} for exactly 2 A, exactly 3 B"
		expect(count(src, {symmetry: false})).toBe(9)
		const broken = count(src)
		expect(broken).toBeGreaterThanOrEqual(2)
		expect(broken).toBeLessThan(9)
	})
})

describe("relational laws hold within scope", () => {
	it("joins, closures, transposes, overrides and restrictions", () => {
		expectAllHold(`
			sig A { r, s: set A }
			check { ~~r = r } for 3
			check { ^r = r + r.^r } for 3
			check { *r = ^r + iden } for 3
			check { r.(s.r) = (r.s).r } for 3
			check { ~(r.s) = ~s.~r } for 3
			check { r ++ s = s + ((A - s.A) <: r) } for 3
			check { (A <: r) = r and (r :> A) = r } for 3
			check { {x, y: A | x -> y in r} = r } for 3
			check { all x: A | x.r = r[x] } for 3
			check { let t = r & s | t in r and t in s } for 3
			check { r - s = r - (r & s) } for 3
			check { no r or some x: A | some x.r } for 3
			check { all x: A | x in A.*r } for 3
		`)
	})

	it("finds counterexamples to laws that do not hold", () => {
		for (const o of outcomes(`
			sig A { r, s: set A }
			check { r.s = s.r } for 2
			check { ^r = r } for 3
			check { r ++ s = r + s } for 2
		`))
			expect(o.status).toBe("found")
	})
})

describe("sigs, fields and scopes", () => {
	it("keeps subsigs disjoint and an abstract sig the union of its children", () => {
		expectAllHold(`
			abstract sig Animal {}
			sig Cat, Dog extends Animal {}
			check { no Cat & Dog } for 4
			check { Animal = Cat + Dog } for 4
			run { some Cat and some Dog } for 2
		`)
	})

	it("pins one sigs and sizes an abstract sig of them", () => {
		expectAllHold(`
			abstract sig Color {}
			one sig Red, Green, Blue extends Color {}
			check { #Color = 3 } for 2
			check { Red != Green } for 2
		`)
	})

	it("honours field multiplicities", () => {
		const src = `
			sig A { f: one B, g: lone B, h: some B } sig B {}
			check { all a: A | one a.f and lone a.g and some a.h } for 3
			check { all b: B | one f.b } for 3
		`
		const [hold, fails] = outcomes(src)
		expect(hold.status).toBe("none")
		expect(fails.status).toBe("found")
	})

	it("honours multiplicities on an arrow", () => {
		expectAllHold(`
			sig K {} sig V {}
			one sig M { map: K -> lone V, inj: K lone -> V }
			check { all k: K | lone k.(M.map) } for 3
			check { all v: V | lone (M.inj).v } for 3
		`)
	})

	it("bounds a subsig by a scope after but", () => {
		const [small, big] = outcomes(`
			sig A {} sig B extends A {}
			run { #B = 2 } for 4 but 1 B
			run { #B = 2 } for 4 but 2 B
		`)
		expect(small.status).toBe("none")
		expect(big.status).toBe("found")
	})

	it("counts", () => {
		expectAllHold(`
			sig A {} sig B {}
			check { #(A + B) = #A + #B } for 3
			check { #A =< 3 } for 3
			run { #A = 3 } for 3
			check { #A > 1 implies some disj x, y: A | x != y } for 3
		`)
		expect(outcomes("sig A {} run { #A = 4 } for 3")[0].status).toBe("none")
	})

	it("takes sig facts with an implicit this", () => {
		expectAllHold(`
			sig Node { next: lone Node } { this not in next }
			check { no n: Node | n in n.next } for 4
		`)
	})

	it("treats a subset sig as a subset", () => {
		expectAllHold(`
			sig A {} sig Marked in A {}
			check { Marked in A } for 3
			run { some Marked and some A - Marked } for 2
		`)
	})
})

describe("orderings", () => {
	it("makes the ordered sig exact and totally ordered", () => {
		expectAllHold(`
			open util/ordering[S]
			sig S {}
			check { #S = 3 } for 3
			check { S = first.*next } for 4
			check { no last.next and no first.prev } for 4
			check { all s: S - last | lt[s, s.next] } for 4
		`)
		expect(outcomes("open util/ordering[S] sig S {} check { lt[first, last] } for 1")[0].status).toBe("found")
	})

	it("resolves qualified names when there are two orderings", () => {
		expectAllHold(`
			open util/ordering[S] as SO
			open util/ordering[T] as TO
			sig S {} sig T {}
			check { #SO/first = 1 and #TO/first = 1 } for 3
			check { SO/first.SO/next in S } for 3
		`)
	})
})

describe("preds, funs and the evaluator", () => {
	it("runs a pred with its parameters as relations", () => {
		const s = session(`
			sig A { r: set A }
			pred loop[x: A] { x in x.r }
			run loop for 2
		`)
		const o = s.next()
		expect(o.status).toBe("found")
		expect(o.instance!.skolems).toHaveLength(1)
		expect(s.evaluate("x in x.r")).toEqual({kind: "bool", value: true})
	})

	it("calls funs and preds, with box and receiver syntax", () => {
		expectAllHold(`
			sig A { r: set A }
			fun succ[x: A]: set A { x.r }
			pred linked[x, y: A] { y in x.r }
			check { all x, y: A | linked[x, y] iff y in succ[x] } for 3
			check { all x, y: A | x.linked[y] iff y in x.succ } for 3
		`)
	})

	it("evaluates expressions in the instance shown", () => {
		const s = session("sig A {} run { #A = 2 } for 3")
		s.next()
		expect(s.evaluate("#A")).toEqual({kind: "int", value: 2})
		expect(s.evaluate("A")).toEqual({kind: "tuples", arity: 1, tuples: [["A$0"], ["A$1"]]})
		expect(s.evaluate("some A")).toEqual({kind: "bool", value: true})
	})

	it("reports an expect mismatch", () => {
		const [o] = outcomes("sig A {} run { some A and no A } for 3 expect 1")
		expect(o.expectMismatch).toBeTruthy()
	})
})

describe("a classic: no one is their own grandpa", () => {
	it("holds with biology, and fails with marriage alone", () => {
		const model = (extra: string) => `
			abstract sig Person { father: lone Man, mother: lone Woman }
			sig Man extends Person { wife: lone Woman }
			sig Woman extends Person { husband: lone Man }
			fact {
				no p: Person | p in p.^(mother + father)
				wife = ~husband
			}
			${extra}
			fun grandpas[p: Person]: set Person {
				let parent = mother + father + father.wife + mother.husband |
					p.parent.parent & Man
			}
			pred ownGrandpa[p: Man] { p in grandpas[p] }
			run ownGrandpa for 4
		`
		// with step-parents, Mark Twain's song comes true
		expect(outcomes(model(""))[0].status).toBe("found")
		// no one marries a parent: still possible at 4 people
		expect(outcomes(model("fact { no p: Person | some p.wife & p.^(mother + father) }"))[0].status).toBe("found")
	})
})
