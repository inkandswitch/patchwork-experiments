/**
 * A small CDCL SAT solver: two watched literals, first-UIP clause learning,
 * VSIDS branching with phase saving, and Luby restarts.
 *
 * Variables are numbered from 1 and literals are DIMACS-style signed ints.
 * Clauses may be added between calls to `solve`, which is how the next
 * instance is found: block the last one and solve again.
 */

const UNDEF = 0

export type SolveResult = "sat" | "unsat" | "unknown"

export class Sat {
	private nVars = 0
	/** per variable (index v): 1 true, -1 false, 0 unassigned */
	private assign: Int8Array = new Int8Array(16)
	private level: Int32Array = new Int32Array(16)
	private reason: Int32Array = new Int32Array(16)
	private phase: Int8Array = new Int8Array(16)
	private seen: Uint8Array = new Uint8Array(16)
	private activity: Float64Array = new Float64Array(16)
	private heap: VarHeap
	private varInc = 1

	private clauses: Int32Array[] = []
	/** internal literal code (2v + sign) -> clauses watching it */
	private watches: number[][] = [[], []]
	private trail: number[] = []
	private trailLim: number[] = []
	private qhead = 0
	private ok = true
	private modelBits: Int8Array = new Int8Array(0)

	conflicts = 0
	decisions = 0

	constructor() {
		this.heap = new VarHeap(v => this.activity[v])
	}

	get numVars() {
		return this.nVars
	}
	get numClauses() {
		return this.clauses.length
	}

	newVar(): number {
		const v = ++this.nVars
		if (v >= this.assign.length) this.grow(v * 2)
		this.watches.push([], [])
		this.reason[v] = -1
		this.phase[v] = -1
		this.heap.insert(v)
		return v
	}

	private grow(n: number) {
		const g = <T extends Int8Array | Int32Array | Uint8Array | Float64Array>(a: T, C: new (n: number) => T): T => {
			const b = new C(n)
			b.set(a)
			return b
		}
		this.assign = g(this.assign, Int8Array)
		this.level = g(this.level, Int32Array)
		this.reason = g(this.reason, Int32Array)
		this.phase = g(this.phase, Int8Array)
		this.seen = g(this.seen, Uint8Array)
		this.activity = g(this.activity, Float64Array)
	}

	/* literal codes: DIMACS l -> 2|l| + (l < 0) */
	private code(l: number) {
		return l > 0 ? 2 * l : -2 * l + 1
	}
	private value(c: number): number {
		const a = this.assign[c >> 1]
		return a === UNDEF ? UNDEF : c & 1 ? -a : a
	}
	private get decisionLevel() {
		return this.trailLim.length
	}

	/** false when the clause set is already unsatisfiable */
	addClause(lits: number[]): boolean {
		if (!this.ok) return false
		this.cancelUntil(0)
		const codes: number[] = []
		const seen = new Set<number>()
		for (const l of lits) {
			if (Math.abs(l) > this.nVars || l === 0) throw new Error(`literal ${l} out of range`)
			const c = this.code(l)
			if (seen.has(c ^ 1)) return true // tautology
			if (seen.has(c)) continue
			const v = this.value(c)
			if (v === 1) return true // satisfied at level 0
			if (v === -1) continue // false at level 0
			seen.add(c)
			codes.push(c)
		}
		if (codes.length === 0) return (this.ok = false)
		if (codes.length === 1) {
			this.enqueue(codes[0], -1)
			if (this.propagate() >= 0) this.ok = false
			return this.ok
		}
		this.attach(Int32Array.from(codes))
		return true
	}

	private attach(c: Int32Array): number {
		const ci = this.clauses.length
		this.clauses.push(c)
		this.watches[c[0]].push(ci)
		this.watches[c[1]].push(ci)
		return ci
	}

	private enqueue(c: number, from: number) {
		const v = c >> 1
		this.assign[v] = c & 1 ? -1 : 1
		this.level[v] = this.decisionLevel
		this.reason[v] = from
		this.trail.push(c)
	}

	/** unit propagation; the index of a conflicting clause, or -1 */
	private propagate(): number {
		while (this.qhead < this.trail.length) {
			const p = this.trail[this.qhead++]
			const falseLit = p ^ 1
			const ws = this.watches[falseLit]
			let i = 0
			let j = 0
			while (i < ws.length) {
				const ci = ws[i++]
				const c = this.clauses[ci]
				if (c[0] === falseLit) {
					c[0] = c[1]
					c[1] = falseLit
				}
				if (this.value(c[0]) === 1) {
					ws[j++] = ci
					continue
				}
				let moved = false
				for (let k = 2; k < c.length; k++) {
					if (this.value(c[k]) !== -1) {
						c[1] = c[k]
						c[k] = falseLit
						this.watches[c[1]].push(ci)
						moved = true
						break
					}
				}
				if (moved) continue
				ws[j++] = ci
				if (this.value(c[0]) === -1) {
					while (i < ws.length) ws[j++] = ws[i++]
					ws.length = j
					this.qhead = this.trail.length
					return ci
				}
				this.enqueue(c[0], ci)
			}
			ws.length = j
		}
		return -1
	}

	private cancelUntil(lvl: number) {
		if (this.decisionLevel <= lvl) return
		const stop = this.trailLim[lvl]
		for (let i = this.trail.length - 1; i >= stop; i--) {
			const c = this.trail[i]
			const v = c >> 1
			this.phase[v] = c & 1 ? -1 : 1
			this.assign[v] = UNDEF
			this.reason[v] = -1
			if (!this.heap.has(v)) this.heap.insert(v)
		}
		this.trail.length = stop
		this.trailLim.length = lvl
		this.qhead = stop
	}

	private bump(v: number) {
		if ((this.activity[v] += this.varInc) > 1e100) {
			for (let i = 1; i <= this.nVars; i++) this.activity[i] *= 1e-100
			this.varInc *= 1e-100
		}
		if (this.heap.has(v)) this.heap.increased(v)
	}

	/** first-UIP learning: the learnt clause (asserting literal first) and the level to go back to */
	private analyze(confl: number): {learnt: number[]; back: number} {
		const learnt: number[] = [0]
		let pathC = 0
		let p = -1
		let idx = this.trail.length - 1
		do {
			const c = this.clauses[confl]
			for (let k = p === -1 ? 0 : 1; k < c.length; k++) {
				const q = c[k]
				const v = q >> 1
				if (!this.seen[v] && this.level[v] > 0) {
					this.seen[v] = 1
					this.bump(v)
					if (this.level[v] >= this.decisionLevel) pathC++
					else learnt.push(q)
				}
			}
			while (!this.seen[this.trail[idx] >> 1]) idx--
			p = this.trail[idx--]
			confl = this.reason[p >> 1]
			this.seen[p >> 1] = 0
			pathC--
		} while (pathC > 0)
		learnt[0] = p ^ 1
		for (let k = 1; k < learnt.length; k++) this.seen[learnt[k] >> 1] = 0
		let back = 0
		if (learnt.length > 1) {
			let max = 1
			for (let k = 2; k < learnt.length; k++) if (this.level[learnt[k] >> 1] > this.level[learnt[max] >> 1]) max = k
			const t = learnt[1]
			learnt[1] = learnt[max]
			learnt[max] = t
			back = this.level[learnt[1] >> 1]
		}
		return {learnt, back}
	}

	/**
	 * Search for a model. `maxConflicts` bounds the effort; past it the
	 * answer is "unknown". The trail is left at level 0 either way, so
	 * clauses can be added before the next call.
	 */
	solve(maxConflicts = Infinity): SolveResult {
		if (!this.ok) return "unsat"
		this.cancelUntil(0)
		if (this.propagate() >= 0) {
			this.ok = false
			return "unsat"
		}
		let restart = 1
		let budget = luby(restart) * 100
		let sinceRestart = 0
		const start = this.conflicts
		for (;;) {
			const confl = this.propagate()
			if (confl >= 0) {
				this.conflicts++
				sinceRestart++
				if (this.decisionLevel === 0) {
					this.ok = false
					return "unsat"
				}
				const {learnt, back} = this.analyze(confl)
				this.cancelUntil(back)
				if (learnt.length === 1) this.enqueue(learnt[0], -1)
				else this.enqueue(learnt[0], this.attach(Int32Array.from(learnt)))
				this.varInc /= 0.95
				if (this.conflicts - start >= maxConflicts) {
					this.cancelUntil(0)
					return "unknown"
				}
			} else {
				if (sinceRestart >= budget) {
					sinceRestart = 0
					budget = luby(++restart) * 100
					this.cancelUntil(0)
					continue
				}
				let v = 0
				while (!this.heap.empty()) {
					const u = this.heap.pop()
					if (this.assign[u] === UNDEF) {
						v = u
						break
					}
				}
				if (v === 0) {
					this.modelBits = this.assign.slice(0, this.nVars + 1)
					this.cancelUntil(0)
					return "sat"
				}
				this.decisions++
				this.trailLim.push(this.trail.length)
				this.enqueue(this.phase[v] === 1 ? 2 * v : 2 * v + 1, -1)
			}
		}
	}

	/** the value of variable v in the last model */
	model(v: number): boolean {
		return this.modelBits[v] === 1
	}
}

function luby(i: number): number {
	// the i-th term (1-based) of 1 1 2 1 1 2 4 1 1 2 ...
	let k = 1
	while ((1 << k) - 1 < i) k++
	while ((1 << k) - 1 !== i) {
		i -= (1 << (k - 1)) - 1
		k = 1
		while ((1 << k) - 1 < i) k++
	}
	return 1 << (k - 1)
}

/** a binary max-heap of variables by activity */
class VarHeap {
	private h: number[] = []
	private pos: number[] = []
	constructor(private key: (v: number) => number) {}
	has(v: number) {
		return this.pos[v] !== undefined && this.pos[v] >= 0
	}
	empty() {
		return this.h.length === 0
	}
	insert(v: number) {
		this.pos[v] = this.h.length
		this.h.push(v)
		this.up(this.h.length - 1)
	}
	increased(v: number) {
		this.up(this.pos[v])
	}
	pop(): number {
		const top = this.h[0]
		const last = this.h.pop()!
		this.pos[top] = -1
		if (this.h.length) {
			this.h[0] = last
			this.pos[last] = 0
			this.down(0)
		}
		return top
	}
	private up(i: number) {
		const v = this.h[i]
		const k = this.key(v)
		while (i > 0) {
			const p = (i - 1) >> 1
			if (this.key(this.h[p]) >= k) break
			this.h[i] = this.h[p]
			this.pos[this.h[i]] = i
			i = p
		}
		this.h[i] = v
		this.pos[v] = i
	}
	private down(i: number) {
		const v = this.h[i]
		const k = this.key(v)
		const n = this.h.length
		for (;;) {
			let c = 2 * i + 1
			if (c >= n) break
			if (c + 1 < n && this.key(this.h[c + 1]) > this.key(this.h[c])) c++
			if (this.key(this.h[c]) <= k) break
			this.h[i] = this.h[c]
			this.pos[this.h[i]] = i
			i = c
		}
		this.h[i] = v
		this.pos[v] = i
	}
}
