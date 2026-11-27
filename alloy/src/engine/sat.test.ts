import {describe, expect, it} from "vitest"
import {Circuit, toCnf, type Lit} from "./circuit"
import {Sat} from "./sat"

/** every model of a clause set over n variables, by truth table */
function truthTable(n: number, clauses: number[][]): number {
	let count = 0
	for (let m = 0; m < 1 << n; m++) {
		const val = (l: number) => (((m >> (Math.abs(l) - 1)) & 1) === 1) === l > 0
		if (clauses.every(c => c.some(val))) count++
	}
	return count
}

/** every model, by the solver: solve, block, repeat; each model is checked against the clauses */
function enumerate(n: number, clauses: number[][]): number {
	const s = new Sat()
	for (let i = 0; i < n; i++) s.newVar()
	for (const c of clauses) s.addClause(c)
	let count = 0
	for (;;) {
		const r = s.solve()
		if (r === "unsat") return count
		expect(r).toBe("sat")
		const model = (l: number) => s.model(Math.abs(l)) === l > 0
		for (const c of clauses) expect(c.some(model)).toBe(true)
		count++
		s.addClause(Array.from({length: n}, (_, i) => (s.model(i + 1) ? -(i + 1) : i + 1)))
	}
}

describe("Sat", () => {
	it("agrees with the truth table on every set of up to three clauses over three variables", () => {
		// each variable absent, positive or negative: 26 non-empty clauses
		const all: number[][] = []
		for (let code = 1; code < 27; code++) {
			const c: number[] = []
			let x = code
			for (let v = 1; v <= 3; v++, x = Math.floor(x / 3)) if (x % 3) c.push(x % 3 === 1 ? v : -v)
			all.push(c)
		}
		let cases = 0
		for (let i = -1; i < all.length; i++)
			for (let j = i; j < all.length; j++)
				for (let k = j; k < all.length; k++) {
					const cs = [i, j, k].filter(x => x >= 0).map(x => all[x])
					expect(enumerate(3, cs)).toBe(truthTable(3, cs))
					cases++
				}
		expect(cases).toBeGreaterThan(3000)
	})

	it("finds the pigeonhole principle unsatisfiable", () => {
		for (let holes = 1; holes <= 6; holes++) {
			const s = new Sat()
			const v = (p: number, h: number) => p * holes + h + 1
			for (let i = 0; i < (holes + 1) * holes; i++) s.newVar()
			for (let p = 0; p <= holes; p++) s.addClause(Array.from({length: holes}, (_, h) => v(p, h)))
			for (let h = 0; h < holes; h++) for (let p = 0; p <= holes; p++) for (let q = p + 1; q <= holes; q++) s.addClause([-v(p, h), -v(q, h)])
			expect(s.solve()).toBe("unsat")
		}
	})

	it("counts the n-queens solutions", () => {
		const known: Record<number, number> = {1: 1, 2: 0, 3: 0, 4: 2, 5: 10, 6: 4, 7: 40, 8: 92}
		for (const [n, want] of Object.entries(known).map(([a, b]) => [Number(a), b])) {
			const v = (r: number, c: number) => r * n + c + 1
			const clauses: number[][] = []
			for (let r = 0; r < n; r++) clauses.push(Array.from({length: n}, (_, c) => v(r, c)))
			for (let r1 = 0; r1 < n; r1++)
				for (let c1 = 0; c1 < n; c1++)
					for (let r2 = 0; r2 < n; r2++)
						for (let c2 = 0; c2 < n; c2++) {
							if (v(r2, c2) <= v(r1, c1)) continue
							if (r1 === r2 || c1 === c2 || Math.abs(r1 - r2) === Math.abs(c1 - c2)) clauses.push([-v(r1, c1), -v(r2, c2)])
						}
			expect(enumerate(n * n, clauses)).toBe(want)
		}
	})
})

describe("Circuit and its CNF", () => {
	/** models of `root` over the inputs, by the solver and by evaluating the circuit on every assignment */
	function both(c: Circuit, inputs: Lit[], root: Lit) {
		let byEval = 0
		for (let m = 0; m < 1 << inputs.length; m++) {
			const val = new Map(inputs.map((x, i) => [x, ((m >> i) & 1) === 1]))
			if (c.evaluate(root, id => val.get(id)!)) byEval++
		}
		const s = new Sat()
		const varOf = new Map<number, number>()
		const vs = inputs.map(x => {
			const v = s.newVar()
			varOf.set(x, v)
			return v
		})
		toCnf(c, [root], () => s.newVar(), cl => s.addClause(cl), varOf)
		let bySat = 0
		while (s.solve() === "sat") {
			const val = new Map(inputs.map((x, i) => [x, s.model(vs[i])]))
			expect(c.evaluate(root, id => val.get(id)!)).toBe(true)
			bySat++
			s.addClause(vs.map(v => (s.model(v) ? -v : v)))
		}
		return {byEval, bySat}
	}

	it("encodes at-most-one and exactly-one, for up to eight inputs", () => {
		for (let n = 0; n <= 8; n++) {
			const c = new Circuit()
			const xs = Array.from({length: n}, () => c.input())
			const amo = both(c, xs, c.atMostOne(xs))
			expect(amo).toEqual({byEval: n + 1, bySat: n + 1})
			const c2 = new Circuit()
			const ys = Array.from({length: n}, () => c2.input())
			const one = both(c2, ys, c2.exactlyOne(ys))
			expect(one).toEqual({byEval: n, bySat: n})
		}
	})

	it("encodes parity, whose CNF has no shortcuts", () => {
		for (let n = 1; n <= 8; n++) {
			const c = new Circuit()
			const xs = Array.from({length: n}, () => c.input())
			let p: Lit = -1
			for (const x of xs) p = c.or([c.and([p, -x]), c.and([-p, x])])
			expect(both(c, xs, p)).toEqual({byEval: 2 ** (n - 1), bySat: 2 ** (n - 1)})
		}
	})

	it("simplifies constants, duplicates and complements away", () => {
		const c = new Circuit()
		const x = c.input()
		const y = c.input()
		expect(c.and([x, -x])).toBe(-1)
		expect(c.and([x, 1, x])).toBe(x)
		expect(c.or([x, -x])).toBe(1)
		expect(c.and([x, y])).toBe(c.and([y, x]))
		expect(c.ite(1, x, y)).toBe(x)
	})
})
