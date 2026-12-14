/**
 * A boolean circuit of AND gates and negation, hash-consed so the same
 * subformula is built once.
 *
 * A literal is a signed node id: `n` is node n, `-n` its negation. Node 1 is
 * the constant true, so TRUE = 1 and FALSE = -1. Inputs are the primary
 * variables (one per tuple a relation may hold); gates are ANDs of literals.
 * OR is an AND under De Morgan.
 */

export type Lit = number

export const TRUE: Lit = 1
export const FALSE: Lit = -1

const CONST = 0
const INPUT = 1
const AND = 2

export class Circuit {
	private kind: number[] = [-1, CONST]
	private inputs: (Lit[] | null)[] = [null, null]
	private cache = new Map<string, Lit>()

	get size() {
		return this.kind.length - 1
	}

	input(): Lit {
		this.kind.push(INPUT)
		this.inputs.push(null)
		return this.kind.length - 1
	}

	isInput(l: Lit): boolean {
		return this.kind[Math.abs(l)] === INPUT
	}

	gateInputs(id: number): Lit[] | null {
		return this.kind[id] === AND ? this.inputs[id] : null
	}

	and(xs: Lit[]): Lit {
		const out: Lit[] = []
		const seen = new Set<Lit>()
		for (const x of xs) {
			if (x === TRUE) continue
			if (x === FALSE) return FALSE
			if (seen.has(-x)) return FALSE
			if (seen.has(x)) continue
			seen.add(x)
			out.push(x)
		}
		if (out.length === 0) return TRUE
		if (out.length === 1) return out[0]
		out.sort((a, b) => a - b)
		const key = out.join(",")
		const hit = this.cache.get(key)
		if (hit !== undefined) return hit
		this.kind.push(AND)
		this.inputs.push(out)
		const id = this.kind.length - 1
		this.cache.set(key, id)
		return id
	}

	or(xs: Lit[]): Lit {
		return -this.and(xs.map(x => -x))
	}

	and2(a: Lit, b: Lit): Lit {
		return this.and([a, b])
	}

	or2(a: Lit, b: Lit): Lit {
		return this.or([a, b])
	}

	implies(a: Lit, b: Lit): Lit {
		return this.or([-a, b])
	}

	iff(a: Lit, b: Lit): Lit {
		if (a === b) return TRUE
		if (a === -b) return FALSE
		return this.and([this.or([-a, b]), this.or([a, -b])])
	}

	ite(c: Lit, t: Lit, e: Lit): Lit {
		if (c === TRUE) return t
		if (c === FALSE) return e
		if (t === e) return t
		return this.or([this.and([c, t]), this.and([-c, e])])
	}

	/** at most one of xs, by a sequential counter (linear, not pairwise) */
	atMostOne(xs: Lit[]): Lit {
		const parts: Lit[] = []
		let seen: Lit = FALSE
		for (const x of xs) {
			if (x === FALSE) continue
			parts.push(-this.and([seen, x]))
			seen = this.or([seen, x])
		}
		return this.and(parts)
	}

	exactlyOne(xs: Lit[]): Lit {
		return this.and([this.atMostOne(xs), this.or(xs)])
	}

	/**
	 * The value of a literal when the inputs take `value(inputId)`. Memoized
	 * per call through `memo`, so evaluating many literals of one model is
	 * linear in the circuit.
	 */
	evaluate(l: Lit, value: (input: number) => boolean, memo: Map<number, boolean> = new Map()): boolean {
		const id = Math.abs(l)
		const stack = [id]
		while (stack.length) {
			const n = stack[stack.length - 1]
			if (memo.has(n)) {
				stack.pop()
				continue
			}
			const k = this.kind[n]
			if (k === CONST) {
				memo.set(n, true)
				stack.pop()
			} else if (k === INPUT) {
				memo.set(n, value(n))
				stack.pop()
			} else {
				const ins = this.inputs[n]!
				let pending = false
				for (const x of ins) {
					if (!memo.has(Math.abs(x))) {
						stack.push(Math.abs(x))
						pending = true
					}
				}
				if (pending) continue
				let v = true
				for (const x of ins) {
					const xv = memo.get(Math.abs(x))!
					if ((x > 0 ? xv : !xv) === false) {
						v = false
						break
					}
				}
				memo.set(n, v)
				stack.pop()
			}
		}
		const v = memo.get(id)!
		return l > 0 ? v : !v
	}
}

/**
 * Tseitin's encoding of the circuit cone under `root` into clauses: one SAT
 * variable per node reached, an equivalence per gate, and `root` asserted.
 * `varOf` names the SAT variable of each node it has already given one.
 */
export function toCnf(
	c: Circuit,
	roots: Lit[],
	newVar: () => number,
	addClause: (lits: number[]) => void,
	varOf: Map<number, number>,
): void {
	const satLit = (l: Lit) => (l > 0 ? varOf.get(l)! : -varOf.get(-l)!)
	const stack: number[] = []
	const visit = (id: number) => {
		if (varOf.has(id)) return
		stack.push(id)
		while (stack.length) {
			const n = stack[stack.length - 1]
			if (varOf.has(n)) {
				stack.pop()
				continue
			}
			const ins = c.gateInputs(n)
			if (!ins) {
				// an input or the constant
				const v = newVar()
				varOf.set(n, v)
				if (n === 1) addClause([v])
				stack.pop()
				continue
			}
			let pending = false
			for (const x of ins) {
				const a = Math.abs(x)
				if (!varOf.has(a)) {
					stack.push(a)
					pending = true
				}
			}
			if (pending) continue
			stack.pop()
			const g = newVar()
			varOf.set(n, g)
			const lits = ins.map(satLit)
			for (const x of lits) addClause([-g, x])
			addClause([g, ...lits.map(x => -x)])
		}
	}
	for (const r of roots) {
		if (r === TRUE) continue
		if (r === FALSE) {
			addClause([])
			continue
		}
		visit(Math.abs(r))
		addClause([satLit(r)])
	}
}
