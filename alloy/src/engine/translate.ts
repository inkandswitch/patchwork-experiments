/**
 * Bounded relational logic to a boolean circuit, after Kodkod.
 *
 * Each sig gets atoms from its scope. Each relation (a sig, a field, a run's
 * parameters) is a matrix: a map from every tuple it could hold to a literal
 * saying whether it does. Tuples it can never hold are absent, which is
 * false; tuples it must hold are TRUE. Expressions compute matrices from
 * matrices, formulas compute literals, and the command's formula plus every
 * structural constraint is the circuit handed to the SAT solver.
 */

import {AlloyError, type CommandDecl, type Decl, type Mult, type Node, type Pos} from "../lang/ast"
import {ancestors, type FieldInfo, type Resolved, type SigInfo} from "../lang/resolve"
import {Circuit, FALSE, TRUE, type Lit} from "./circuit"

export type Matrix = {arity: number; cells: Map<number, Lit>}
export type Val = {t: "rel"; m: Matrix} | {t: "int"; ge: Lit[]} | {t: "bool"; b: Lit}

type Env = {vars: Map<string, Val>; thisSig?: string; depth: number}

export type OrderingInfo = {sig: string; alias?: string; atoms: number[]; first: Matrix; last: Matrix; next: Matrix; prev: Matrix; nexts: Matrix; prevs: Matrix}

export type Primary = {m: Matrix; key: number; lit: Lit}

export type RelationRef = {kind: "sig"; name: string; m: Matrix} | {kind: "field"; name: string; sig: string; m: Matrix} | {kind: "skolem"; name: string; m: Matrix}

const DEFAULT_SCOPE = 3
const IGNORED_SCOPES = new Set(["Int", "int", "steps", "seq", "String"])
const ORDERING_OPS = new Set(["first", "last", "next", "prev", "nexts", "prevs", "lt", "gt", "lte", "gte", "min", "max"])

export class Translation {
	readonly c = new Circuit()
	U = 0
	/** per atom: its top-level sig, its starting name, and the one sig it is pinned to */
	atoms: {top: string; name: string; pinned?: string}[] = []
	sigM = new Map<string, Matrix>()
	fieldM = new Map<string, Matrix>()
	skolems: {name: string; param: string; m: Matrix}[] = []
	orderings: OrderingInfo[] = []
	primaries: Primary[] = []
	/** atoms that may be swapped for each other without changing the problem */
	partitions: number[][] = []
	constraints: Lit[] = []
	private pow: number[] = [1]
	private univ!: Matrix
	private iden!: Matrix

	constructor(
		readonly r: Resolved,
		readonly cmd: CommandDecl,
	) {
		this.bounds()
		this.buildFields()
		this.buildFacts()
	}

	/* ---------- keys ---------- */

	private p(k: number): number {
		while (this.pow.length <= k) this.pow.push(this.pow[this.pow.length - 1] * this.U)
		return this.pow[k]
	}
	encode(t: number[]): number {
		let k = 0
		for (const a of t) k = k * this.U + a
		return k
	}
	decode(key: number, arity: number): number[] {
		const t = new Array(arity)
		for (let i = arity - 1; i >= 0; i--) {
			t[i] = key % this.U
			key = Math.floor(key / this.U)
		}
		return t
	}
	private first(key: number, arity: number) {
		return Math.floor(key / this.p(arity - 1))
	}
	private last(key: number) {
		return key % this.U
	}

	private mat(arity: number, cells?: Map<number, Lit>): Matrix {
		return {arity, cells: cells ?? new Map()}
	}
	private single(t: number[]): Matrix {
		return this.mat(t.length, new Map([[this.encode(t), TRUE]]))
	}
	private input(m: Matrix, key: number): Lit {
		const lit = this.c.input()
		m.cells.set(key, lit)
		this.primaries.push({m, key, lit})
		return lit
	}

	/* ---------- scopes, atoms and sigs ---------- */

	private bounds() {
		const r = this.r
		const sc = this.cmd.scope
		const dflt = sc.default ?? DEFAULT_SCOPE
		const explicit = new Map<string, {n: number; exactly: boolean; pos: Pos}>()
		for (const e of sc.entries) {
			if (IGNORED_SCOPES.has(e.sig)) continue
			if (!r.sigs.has(e.sig)) throw new AlloyError(`no sig named ${e.sig}`, e.pos)
			explicit.set(e.sig, e)
		}
		const ordered = new Set(r.orderings.map(o => o.sig))
		const tops = r.sigOrder.filter(n => {
			const s = r.sigs.get(n)!
			return !s.parent && !s.subsetOf
		})
		const descendants = (s: SigInfo): SigInfo[] => s.children.flatMap(c => [r.sigs.get(c)!, ...descendants(r.sigs.get(c)!)])
		const isPinned = (s: SigInfo) => s.mult === "one" && !s.subsetOf
		/** how many atoms a sig must have, when that is fixed; else null */
		const fixed = (s: SigInfo): number | null => {
			if (isPinned(s)) return 1
			const e = explicit.get(s.name)
			if (e?.exactly) return e.n
			if (s.abstract && s.children.length) {
				let sum = 0
				for (const c of s.children) {
					const f = fixed(r.sigs.get(c)!)
					if (f === null) return null
					sum += f
				}
				return sum
			}
			return null
		}
		const atLeast = (s: SigInfo): number => {
			const f = fixed(s)
			if (f !== null) return f
			return s.children.reduce((a, c) => a + atLeast(r.sigs.get(c)!), 0)
		}

		const exactTops = new Set<string>()
		for (const t of tops) {
			const s = r.sigs.get(t)!
			let n: number
			let exact = false
			const e = explicit.get(t)
			if (isPinned(s)) {
				n = 1
				exact = true
			} else if (e) {
				n = e.n
				exact = e.exactly
			} else {
				const f = s.abstract ? fixed(s) : null
				if (f !== null) {
					n = f
					exact = true
				} else n = Math.max(dflt, atLeast(s))
			}
			if (s.mult === "lone") n = Math.min(n, 1)
			if (ordered.has(t)) exact = true
			const pinned = [s, ...descendants(s)].filter(isPinned)
			if (pinned.length > n) throw new AlloyError(`the scope of ${t} (${n}) is smaller than its ${pinned.length} one sigs`, s.pos)
			const start = this.atoms.length
			for (const ps of pinned) this.atoms.push({top: t, name: ps.name, pinned: ps.name})
			for (let i = pinned.length; i < n; i++) this.atoms.push({top: t, name: `${t}$${i - pinned.length}`})
			const free: number[] = []
			for (let i = start + pinned.length; i < start + n; i++) free.push(i)
			if (!ordered.has(t) && free.length > 1) this.partitions.push(free)
			if (exact) exactTops.add(t)
		}
		this.U = Math.max(1, this.atoms.length)
		this.pow = [1]

		const atomsOf = (top: string) => this.atoms.flatMap((a, i) => (a.top === top ? [i] : []))
		const pinnedAtom = new Map<string, number>()
		this.atoms.forEach((a, i) => a.pinned && pinnedAtom.set(a.pinned, i))
		/** is sig `x` the same as or below `s` */
		const under = (x: string, s: string) => ancestors(r, x).includes(s)

		const build = (s: SigInfo, domain: number[]): Matrix => {
			if (isPinned(s)) {
				const a = pinnedAtom.get(s.name)!
				const m = this.single([a])
				this.sigM.set(s.name, m)
				// a one sig's own children are empty
				for (const c of s.children) build(r.sigs.get(c)!, [])
				return m
			}
			// atoms pinned to one sigs outside this one are never in it
			const dom = domain.filter(a => {
				const p = this.atoms[a].pinned
				return !p || under(p, s.name)
			})
			let m: Matrix
			if (s.abstract && s.children.length) {
				const kids = s.children.map(c => build(r.sigs.get(c)!, dom))
				m = this.unionAll(kids, 1)
				if (exactTops.has(s.name)) for (const a of dom) this.constraints.push(m.cells.get(a) ?? FALSE)
			} else {
				m = this.mat(1)
				for (const a of dom) {
					const p = this.atoms[a].pinned
					if (p || exactTops.has(s.name)) m.cells.set(a, TRUE)
					else this.input(m, a)
				}
				const kids = s.children.map(c => build(r.sigs.get(c)!, [...m.cells.keys()]))
				for (const k of kids) for (const [a, l] of k.cells) this.constraints.push(this.c.implies(l, m.cells.get(a) ?? FALSE))
			}
			// siblings are disjoint
			if (s.children.length > 1) {
				for (const a of m.cells.keys()) {
					this.constraints.push(this.c.atMostOne(s.children.map(c => this.sigM.get(c)!.cells.get(a) ?? FALSE)))
				}
			}
			this.sigM.set(s.name, m)
			this.sigMult(s.mult, m)
			return m
		}
		for (const t of tops) build(r.sigs.get(t)!, atomsOf(t))

		// subset sigs, once whatever they are in exists
		const subsets = r.sigOrder.map(n => r.sigs.get(n)!).filter(s => s.subsetOf)
		for (let guard = 0; subsets.length && guard < 100; guard++) {
			for (let i = 0; i < subsets.length; i++) {
				const s = subsets[i]
				if (!s.subsetOf!.every(p => this.sigM.has(p))) continue
				subsets.splice(i--, 1)
				const parents = this.unionAll(s.subsetOf!.map(p => this.sigM.get(p)!), 1)
				const m = this.mat(1)
				for (const [a, pl] of parents.cells) {
					const l = this.input(m, a)
					this.constraints.push(this.c.implies(l, pl))
				}
				this.sigM.set(s.name, m)
				this.sigMult(s.mult, m)
			}
		}
		if (subsets.length) throw new AlloyError(`the subset sigs ${subsets.map(s => s.name).join(", ")} are in each other`, subsets[0].pos)

		// a scope on a sig below the top is a bound on its size
		for (const [name, e] of explicit) {
			const s = r.sigs.get(name)!
			if (!s.parent && !s.subsetOf) continue
			const n = this.count([...this.sigM.get(name)!.cells.values()])
			this.constraints.push(e.exactly ? this.intEq(n, this.intConst(e.n)) : this.intLe(n, this.intConst(e.n)))
		}

		this.univ = this.unionAll(tops.map(t => this.sigM.get(t)!), 1)
		this.iden = this.mat(2)
		for (const [a, l] of this.univ.cells) this.iden.cells.set(this.encode([a, a]), l)

		for (const o of r.orderings) {
			const atoms = atomsOf(o.sig)
			const next = this.mat(2)
			for (let i = 0; i + 1 < atoms.length; i++) next.cells.set(this.encode([atoms[i], atoms[i + 1]]), TRUE)
			const prev = this.transpose(next)
			this.orderings.push({
				sig: o.sig,
				alias: o.alias,
				atoms,
				first: atoms.length ? this.single([atoms[0]]) : this.mat(1),
				last: atoms.length ? this.single([atoms[atoms.length - 1]]) : this.mat(1),
				next,
				prev,
				nexts: this.closure(next),
				prevs: this.closure(prev),
			})
		}
	}

	private sigMult(mult: SigInfo["mult"], m: Matrix) {
		if (!mult) return
		this.constraints.push(this.multOf(mult, [...m.cells.values()]))
	}

	private multOf(mult: Mult, lits: Lit[]): Lit {
		switch (mult) {
			case "one":
				return this.c.exactlyOne(lits)
			case "lone":
				return this.c.atMostOne(lits)
			case "some":
				return this.c.or(lits)
			case "set":
				return TRUE
		}
	}

	/* ---------- fields ---------- */

	private buildFields() {
		const r = this.r
		for (const sname of r.sigOrder) {
			const s = r.sigs.get(sname)!
			const sm = this.sigM.get(sname)!
			for (const f of s.fields) {
				let arity = -1
				const m = this.mat(0)
				const rows: {a: number; type: Matrix; env: Env}[] = []
				for (const a of sm.cells.keys()) {
					const env: Env = {vars: new Map([["this", {t: "rel", m: this.single([a])}]]), depth: 0}
					const type = this.rel(this.ev(f.decl.type, env), f.decl.type.pos)
					if (arity < 0) arity = type.arity + 1
					rows.push({a, type, env})
				}
				if (arity < 0) arity = 1 + this.arityOf(f.decl.type)
				m.arity = arity
				for (const {a, type} of rows) {
					const al = sm.cells.get(a)!
					for (const [k, tl] of type.cells) {
						const key = a * this.p(arity - 1) + k
						const l = this.input(m, key)
						this.constraints.push(this.c.implies(l, this.c.and([al, tl])))
					}
				}
				this.fieldM.set(`${sname}.${f.name}`, m)
				// multiplicities, per atom of the sig
				const mult = f.decl.mult ?? (arity === 2 ? "one" : "set")
				for (const {a, type, env} of rows) {
					const al = sm.cells.get(a)!
					const row = this.joinM(this.single([a]), m)
					if (mult !== "set") {
						if (arity !== 2) throw new AlloyError(`put the multiplicity of a relation-valued field on its arrow`, f.decl.pos)
						this.constraints.push(this.c.implies(al, this.multOf(mult, [...row.cells.values()])))
					}
					const t = f.decl.type
					if (t.k === "bin" && t.op === "->" && (t.lm || t.rm)) {
						void type
						this.constraints.push(this.c.implies(al, this.arrowMults(row, t, env)))
					}
				}
			}
		}
	}

	/** the arity an expression would have, for a sig with no atoms */
	private arityOf(n: Node): number {
		if (n.k === "bin" && n.op === "->") return this.arityOf(n.l) + this.arityOf(n.r)
		return 1
	}

	/** `A m -> n B`: each A maps to n Bs, each B is mapped to by m As */
	private arrowMults(row: Matrix, t: Node & {k: "bin"}, env: Env): Lit {
		const L = this.rel(this.ev(t.l, env), t.l.pos)
		const R = this.rel(this.ev(t.r, env), t.r.pos)
		const parts: Lit[] = []
		const split = this.p(R.arity)
		if (t.rm && t.rm !== "set") {
			for (const [x, xl] of L.cells) {
				const lits: Lit[] = []
				for (const [k, l] of row.cells) if (Math.floor(k / split) === x) lits.push(l)
				parts.push(this.c.implies(xl, this.multOf(t.rm, lits)))
			}
		}
		if (t.lm && t.lm !== "set") {
			for (const [y, yl] of R.cells) {
				const lits: Lit[] = []
				for (const [k, l] of row.cells) if (k % split === y) lits.push(l)
				parts.push(this.c.implies(yl, this.multOf(t.lm, lits)))
			}
		}
		return this.c.and(parts)
	}

	/* ---------- facts and the command ---------- */

	private buildFacts() {
		for (const f of this.r.facts) this.constraints.push(this.formula(f.body, this.topEnv()))
		for (const sname of this.r.sigOrder) {
			const s = this.r.sigs.get(sname)!
			if (!s.fact) continue
			for (const [a, al] of this.sigM.get(sname)!.cells) {
				const env: Env = {vars: new Map([["this", {t: "rel", m: this.single([a])}]]), thisSig: sname, depth: 0}
				this.constraints.push(this.c.implies(al, this.formula(s.fact, env)))
			}
		}
	}

	topEnv(): Env {
		const vars = new Map<string, Val>()
		for (const s of this.skolems) if (!vars.has(s.param)) vars.set(s.param, {t: "rel", m: s.m})
		return {vars, depth: 0}
	}

	/** the command's own formula: a run's pred with its parameters made relations, or an assertion's negation */
	commandFormula(): Lit {
		const cmd = this.cmd
		const t = cmd.target
		if ("body" in t) {
			const f = this.formula(t.body, this.topEnv())
			return cmd.verb === "run" ? f : -f
		}
		if (cmd.verb === "check") return -this.formula(this.r.asserts.get(t.name)!.body, this.topEnv())
		const pred = this.r.preds.get(t.name)!
		const env: Env = {vars: new Map(), depth: 0}
		for (const p of pred.params) {
			const type = this.rel(this.ev(p.type, env), p.type.pos)
			const m = this.mat(type.arity)
			for (const [k, tl] of type.cells) {
				const l = this.input(m, k)
				this.constraints.push(this.c.implies(l, tl))
			}
			const mult = p.mult ?? (type.arity === 1 ? "one" : "set")
			this.constraints.push(this.multOf(mult, [...m.cells.values()]))
			this.skolems.push({name: `$${pred.name}_${p.name}`, param: p.name, m})
			env.vars.set(p.name, {t: "rel", m})
		}
		return this.formula(pred.body, env)
	}

	/* ---------- matrix operations ---------- */

	private compatible(a: Matrix, b: Matrix, pos: Pos, what: string) {
		if (a.arity !== b.arity && a.cells.size && b.cells.size) throw new AlloyError(`${what} needs two relations of the same arity (${a.arity} and ${b.arity})`, pos)
	}

	unionAll(ms: Matrix[], arity: number): Matrix {
		const acc = new Map<number, Lit[]>()
		for (const m of ms) {
			arity = m.cells.size ? m.arity : arity
			for (const [k, l] of m.cells) {
				const list = acc.get(k)
				if (list) list.push(l)
				else acc.set(k, [l])
			}
		}
		const out = this.mat(arity)
		for (const [k, ls] of acc) out.cells.set(k, ls.length === 1 ? ls[0] : this.c.or(ls))
		return out
	}

	private intersect(a: Matrix, b: Matrix): Matrix {
		const out = this.mat(a.arity)
		for (const [k, l] of a.cells) {
			const r = b.cells.get(k)
			if (r !== undefined) this.put(out, k, this.c.and2(l, r))
		}
		return out
	}

	private diff(a: Matrix, b: Matrix): Matrix {
		const out = this.mat(a.arity)
		for (const [k, l] of a.cells) {
			const r = b.cells.get(k)
			this.put(out, k, r === undefined ? l : this.c.and2(l, -r))
		}
		return out
	}

	private put(m: Matrix, k: number, l: Lit) {
		if (l !== FALSE) m.cells.set(k, l)
	}

	joinM(a: Matrix, b: Matrix): Matrix {
		const arity = a.arity + b.arity - 2
		const restPow = this.p(b.arity - 1)
		const byFirst = new Map<number, [number, Lit][]>()
		for (const [k, l] of b.cells) {
			const f = Math.floor(k / restPow)
			const list = byFirst.get(f)
			if (list) list.push([k % restPow, l])
			else byFirst.set(f, [[k % restPow, l]])
		}
		const acc = new Map<number, Lit[]>()
		for (const [k, l] of a.cells) {
			const mid = k % this.U
			const prefix = Math.floor(k / this.U)
			const rs = byFirst.get(mid)
			if (!rs) continue
			for (const [rest, rl] of rs) {
				const key = prefix * restPow + rest
				const lit = this.c.and2(l, rl)
				if (lit === FALSE) continue
				const list = acc.get(key)
				if (list) list.push(lit)
				else acc.set(key, [lit])
			}
		}
		const out = this.mat(arity)
		for (const [k, ls] of acc) this.put(out, k, ls.length === 1 ? ls[0] : this.c.or(ls))
		return out
	}

	private product(a: Matrix, b: Matrix): Matrix {
		const out = this.mat(a.arity + b.arity)
		const shift = this.p(b.arity)
		for (const [ka, la] of a.cells) for (const [kb, lb] of b.cells) this.put(out, ka * shift + kb, this.c.and2(la, lb))
		return out
	}

	transpose(m: Matrix): Matrix {
		const out = this.mat(2)
		for (const [k, l] of m.cells) out.cells.set(this.last(k) * this.U + Math.floor(k / this.U), l)
		return out
	}

	closure(m: Matrix): Matrix {
		const atoms = new Set<number>()
		for (const k of m.cells.keys()) {
			atoms.add(Math.floor(k / this.U))
			atoms.add(k % this.U)
		}
		let r = m
		for (let reach = 1; reach < atoms.size; reach *= 2) r = this.unionAll([r, this.joinM(r, r)], 2)
		return r
	}

	private override(a: Matrix, b: Matrix): Matrix {
		const firstsOfB = new Map<number, Lit[]>()
		for (const [k, l] of b.cells) {
			const f = this.first(k, b.arity)
			const list = firstsOfB.get(f)
			if (list) list.push(l)
			else firstsOfB.set(f, [l])
		}
		const keep = this.mat(a.arity)
		for (const [k, l] of a.cells) {
			const shadow = firstsOfB.get(this.first(k, a.arity))
			this.put(keep, k, shadow ? this.c.and2(l, -this.c.or(shadow)) : l)
		}
		return this.unionAll([keep, b], a.arity)
	}

	/* ---------- integers, as unary counters: ge[k-1] says the value is at least k ---------- */

	intConst(n: number): Lit[] {
		return new Array(Math.max(0, n)).fill(TRUE)
	}

	count(lits: Lit[]): Lit[] {
		const live = lits.filter(l => l !== FALSE)
		if (live.length === 0) return []
		if (live.length === 1) return [live[0]]
		const mid = live.length >> 1
		return this.intAdd(this.count(live.slice(0, mid)), this.count(live.slice(mid)))
	}

	private intAdd(a: Lit[], b: Lit[]): Lit[] {
		const ge = (x: Lit[], i: number) => (i === 0 ? TRUE : i <= x.length ? x[i - 1] : FALSE)
		const out: Lit[] = []
		for (let k = 1; k <= a.length + b.length; k++) {
			const terms: Lit[] = []
			for (let i = Math.max(0, k - b.length); i <= Math.min(k, a.length); i++) terms.push(this.c.and2(ge(a, i), ge(b, k - i)))
			out.push(this.c.or(terms))
		}
		return out
	}

	/** a - b, stopping at zero */
	private intSub(a: Lit[], b: Lit[]): Lit[] {
		const ge = (x: Lit[], i: number) => (i === 0 ? TRUE : i <= x.length ? x[i - 1] : FALSE)
		const out: Lit[] = []
		for (let k = 1; k <= a.length; k++) {
			const terms: Lit[] = []
			// b is exactly j and a is at least j + k
			for (let j = 0; j <= b.length; j++) terms.push(this.c.and([ge(b, j), -ge(b, j + 1), ge(a, j + k)]))
			out.push(this.c.or(terms))
		}
		return out
	}

	intLe(a: Lit[], b: Lit[]): Lit {
		const parts: Lit[] = []
		for (let k = 1; k <= a.length; k++) parts.push(this.c.implies(a[k - 1], k <= b.length ? b[k - 1] : FALSE))
		return this.c.and(parts)
	}

	intEq(a: Lit[], b: Lit[]): Lit {
		return this.c.and2(this.intLe(a, b), this.intLe(b, a))
	}

	/* ---------- evaluation ---------- */

	rel(v: Val, pos: Pos): Matrix {
		if (v.t !== "rel") throw new AlloyError(v.t === "int" ? "expected a relation, found an integer" : "expected a relation, found a formula", pos)
		return v.m
	}
	int(v: Val, pos: Pos): Lit[] {
		if (v.t !== "int") throw new AlloyError("expected an integer", pos)
		return v.ge
	}
	formula(n: Node, env: Env): Lit {
		const v = this.ev(n, env)
		if (v.t !== "bool") throw new AlloyError("expected a formula, found an expression", n.pos)
		return v.b
	}
	private bool(b: Lit): Val {
		return {t: "bool", b}
	}
	private relv(m: Matrix): Val {
		return {t: "rel", m}
	}

	private isCallable(name: string, env: Env): boolean {
		if (env.vars.has(name) || this.r.sigs.has(name) || this.r.fields.has(name)) return false
		return this.r.preds.has(name) || this.r.funs.has(name) || this.orderingOp(name) !== null
	}

	/** `Ord/first`, or a bare `first` when there is one ordering */
	private orderingOp(name: string): {o: OrderingInfo; op: string} | null {
		const slash = name.lastIndexOf("/")
		const op = slash >= 0 ? name.slice(slash + 1) : name
		if (!ORDERING_OPS.has(op)) return null
		if (slash >= 0) {
			const q = name.slice(0, slash)
			const o = this.orderings.find(o => o.alias === q || o.sig === q || `ordering[${o.sig}]` === q)
			return o ? {o, op} : null
		}
		if (this.orderings.length === 1) return {o: this.orderings[0], op}
		return null
	}

	private call(name: string, args: Val[], pos: Pos, env: Env): Val {
		if (env.depth > 40) throw new AlloyError(`${name} calls itself`, pos)
		const ord = this.orderingOp(name)
		if (ord && !this.r.preds.has(name) && !this.r.funs.has(name)) {
			const {o, op} = ord
			const R = (i: number) => this.rel(args[i], pos)
			const need = (k: number) => {
				if (args.length !== k) throw new AlloyError(`${op} takes ${k} argument${k === 1 ? "" : "s"}`, pos)
			}
			switch (op) {
				case "first":
				case "last":
				case "next":
				case "prev":
				case "nexts":
				case "prevs": {
					const m = o[op as "first"]
					if (args.length === 0) return this.relv(m)
					need(1)
					return this.relv(this.joinM(R(0), m))
				}
				case "lt":
				case "gt":
				case "lte":
				case "gte": {
					need(2)
					const a = R(0)
					const b = R(1)
					const rel = op === "lt" || op === "lte" ? o.nexts : o.prevs
					const strict = this.subset(this.product(a, b), rel)
					return this.bool(op.endsWith("e") ? this.c.or2(strict, this.equal(a, b)) : strict)
				}
				case "min":
				case "max": {
					need(1)
					const s = R(0)
					return this.relv(this.diff(s, this.joinM(s, op === "min" ? o.nexts : o.prevs)))
				}
			}
		}
		const decl = this.r.preds.get(name) ?? this.r.funs.get(name)
		if (!decl) throw new AlloyError(`no pred or fun named ${name}`, pos)
		if (decl.params.length !== args.length) throw new AlloyError(`${name} takes ${decl.params.length} argument${decl.params.length === 1 ? "" : "s"}, given ${args.length}`, pos)
		const inner: Env = {vars: new Map(), depth: env.depth + 1}
		decl.params.forEach((p, i) => inner.vars.set(p.name, args[i]))
		return this.ev(decl.body, inner)
	}

	private subset(a: Matrix, b: Matrix): Lit {
		const parts: Lit[] = []
		for (const [k, l] of a.cells) parts.push(this.c.implies(l, b.cells.get(k) ?? FALSE))
		return this.c.and(parts)
	}

	private equal(a: Matrix, b: Matrix): Lit {
		return this.c.and2(this.subset(a, b), this.subset(b, a))
	}

	private name(name: string, env: Env, pos: Pos): Val {
		const v = env.vars.get(name)
		if (v) return v
		if (env.thisSig) {
			const ups = ancestors(this.r, env.thisSig)
			const f = this.r.fields.get(name)?.find(f => ups.includes(f.sig))
			if (f) return this.relv(this.joinM(this.rel(env.vars.get("this")!, pos), this.fieldM.get(`${f.sig}.${f.name}`)!))
		}
		const s = this.sigM.get(name)
		if (s) return this.relv(s)
		if (this.r.fields.has(name)) return this.relv(this.fieldUnion(name, pos))
		if (this.isCallable(name, env)) return this.call(name, [], pos, env)
		throw new AlloyError(`no sig, field, pred or fun named ${name}`, pos)
	}

	private fieldUnion(name: string, pos: Pos): Matrix {
		const fs = this.r.fields.get(name) as FieldInfo[]
		const ms = fs.map(f => {
			const m = this.fieldM.get(`${f.sig}.${f.name}`)
			if (!m) throw new AlloyError(`the field ${name} is used before it is declared`, pos)
			return m
		})
		for (const m of ms) this.compatible(ms[0], m, pos, `the fields named ${name}`)
		return ms.length === 1 ? ms[0] : this.unionAll(ms, ms[0].arity)
	}

	/** bind each declared variable to each tuple it may take: [env, guard] per combination */
	private bindings(decls: Decl[], env: Env, pos: Pos): {env: Env; guard: Lit}[] {
		let out: {env: Env; guard: Lit; taken: Map<string, number>}[] = [{env, guard: TRUE, taken: new Map()}]
		for (const d of decls) {
			if (d.mult && d.mult !== "one") throw new AlloyError(`quantifying over ${d.mult} is higher-order, which is not supported`, d.pos)
			for (const n of d.names) {
				const next: typeof out = []
				for (const b of out) {
					const bound = this.rel(this.ev(d.bound, b.env), d.bound.pos)
					for (const [k, l] of bound.cells) {
						if (d.disj && d.names.some(o => b.taken.get(o.name) === k)) continue
						const vars = new Map(b.env.vars)
						vars.set(n.name, this.relv(this.mat(bound.arity, new Map([[k, TRUE]]))))
						const taken = new Map(b.taken)
						taken.set(n.name, k)
						const guard = this.c.and2(b.guard, l)
						if (guard !== FALSE) next.push({env: {...b.env, vars}, guard, taken})
					}
				}
				out = next
			}
		}
		void pos
		return out
	}

	ev(n: Node, env: Env): Val {
		switch (n.k) {
			case "name":
				return this.name(n.name, env, n.pos)
			case "raw":
				if (!this.r.fields.has(n.name)) throw new AlloyError(`no field named ${n.name}`, n.pos)
				return this.relv(this.fieldUnion(n.name, n.pos))
			case "this": {
				const v = env.vars.get("this")
				if (!v) throw new AlloyError(`"this" is only meaningful in a sig fact or a receiver`, n.pos)
				return v
			}
			case "const":
				return this.relv(n.v === "none" ? this.mat(1) : n.v === "univ" ? this.univ : this.iden)
			case "int":
				return {t: "int", ge: this.intConst(n.v)}
			case "un":
				return this.unary(n, env)
			case "bin":
				return this.binary(n, env)
			case "mult": {
				const m = this.rel(this.ev(n.e, env), n.e.pos)
				const lits = [...m.cells.values()]
				switch (n.q) {
					case "no":
						return this.bool(-this.c.or(lits))
					case "some":
						return this.bool(this.c.or(lits))
					case "lone":
						return this.bool(this.c.atMostOne(lits))
					case "one":
						return this.bool(this.c.exactlyOne(lits))
					case "all":
						throw new AlloyError(`"all" needs a declaration`, n.pos)
				}
				break
			}
			case "box": {
				const e = n.e
				if (e.k === "name" && this.isCallable(e.name, env)) return this.call(e.name, n.args.map(a => this.ev(a, env)), n.pos, env)
				if (e.k === "bin" && e.op === "." && e.r.k === "name" && this.isCallable(e.r.name, env))
					return this.call(e.r.name, [this.ev(e.l, env), ...n.args.map(a => this.ev(a, env))], n.pos, env)
				let m = this.rel(this.ev(e, env), e.pos)
				for (const a of n.args) {
					const am = this.rel(this.ev(a, env), a.pos)
					m = this.joinM(am, m)
				}
				return this.relv(m)
			}
			case "quant": {
				const bs = this.bindings(n.decls, env, n.pos)
				const body = bs.map(b => ({g: b.guard, f: this.formula(n.body, b.env)}))
				switch (n.q) {
					case "all":
						return this.bool(this.c.and(body.map(x => this.c.implies(x.g, x.f))))
					case "some":
						return this.bool(this.c.or(body.map(x => this.c.and2(x.g, x.f))))
					case "no":
						return this.bool(-this.c.or(body.map(x => this.c.and2(x.g, x.f))))
					case "lone":
						return this.bool(this.c.atMostOne(body.map(x => this.c.and2(x.g, x.f))))
					case "one":
						return this.bool(this.c.exactlyOne(body.map(x => this.c.and2(x.g, x.f))))
				}
				break
			}
			case "comp": {
				const bs = this.bindings(n.decls, env, n.pos)
				const names = n.decls.flatMap(d => d.names.map(x => x.name))
				let arity = 0
				const acc = new Map<number, Lit[]>()
				for (const b of bs) {
					const t = names.flatMap(nm => {
						const m = this.rel(b.env.vars.get(nm)!, n.pos)
						return this.decode([...m.cells.keys()][0], m.arity)
					})
					arity = t.length
					const key = this.encode(t)
					const lit = this.c.and2(b.guard, this.formula(n.body, b.env))
					const list = acc.get(key) ?? []
					list.push(lit)
					acc.set(key, list)
				}
				const out = this.mat(arity || names.length)
				for (const [k, ls] of acc) this.put(out, k, this.c.or(ls))
				return this.relv(out)
			}
			case "ite": {
				const c = this.formula(n.c, env)
				const t = this.ev(n.t, env)
				const e = this.ev(n.e, env)
				if (t.t === "bool" && e.t === "bool") return this.bool(this.c.ite(c, t.b, e.b))
				if (t.t === "rel" && e.t === "rel") {
					this.compatible(t.m, e.m, n.pos, "if-then-else")
					const out = this.mat(t.m.cells.size ? t.m.arity : e.m.arity)
					const keys = new Set([...t.m.cells.keys(), ...e.m.cells.keys()])
					for (const k of keys) this.put(out, k, this.c.ite(c, t.m.cells.get(k) ?? FALSE, e.m.cells.get(k) ?? FALSE))
					return this.relv(out)
				}
				if (t.t === "int" && e.t === "int") {
					const len = Math.max(t.ge.length, e.ge.length)
					const ge: Lit[] = []
					for (let i = 0; i < len; i++) ge.push(this.c.ite(c, t.ge[i] ?? FALSE, e.ge[i] ?? FALSE))
					return {t: "int", ge}
				}
				throw new AlloyError("both branches must be the same kind of thing", n.pos)
			}
			case "let": {
				const vars = new Map(env.vars)
				let inner: Env = {...env, vars}
				for (const b of n.binds) {
					vars.set(b.name, this.ev(b.value, inner))
					inner = {...inner, vars}
				}
				return this.ev(n.body, inner)
			}
			case "block":
				return this.bool(this.c.and(n.body.map(f => this.formula(f, env))))
			case "can":
				throw new AlloyError(`"can" is only meaningful in a concept's principle`, n.pos)
		}
		throw new AlloyError("cannot evaluate this", (n as Node).pos)
	}

	private unary(n: Node & {k: "un"}, env: Env): Val {
		if (n.op === "not") return this.bool(-this.formula(n.e, env))
		if (n.op === "#") return {t: "int", ge: this.count([...this.rel(this.ev(n.e, env), n.e.pos).cells.values()])}
		const m = this.rel(this.ev(n.e, env), n.e.pos)
		if (m.arity !== 2 && m.cells.size) throw new AlloyError(`${n.op} needs a binary relation`, n.pos)
		if (n.op === "~") return this.relv(this.transpose(m))
		const tc = this.closure(m)
		if (n.op === "^") return this.relv(tc)
		return this.relv(this.unionAll([tc, this.iden], 2))
	}

	private binary(n: Node & {k: "bin"}, env: Env): Val {
		const op = n.op
		switch (op) {
			case "and":
				return this.bool(this.c.and2(this.formula(n.l, env), this.formula(n.r, env)))
			case "or":
				return this.bool(this.c.or2(this.formula(n.l, env), this.formula(n.r, env)))
			case "implies":
				return this.bool(this.c.implies(this.formula(n.l, env), this.formula(n.r, env)))
			case "iff":
				return this.bool(this.c.iff(this.formula(n.l, env), this.formula(n.r, env)))
			case ".": {
				if (n.r.k === "name" && this.isCallable(n.r.name, env)) return this.call(n.r.name, [this.ev(n.l, env)], n.pos, env)
				const a = this.rel(this.ev(n.l, env), n.l.pos)
				const b = this.rel(this.ev(n.r, env), n.r.pos)
				if (a.arity + b.arity < 3) throw new AlloyError("joining two sets gives nothing: one side must be a relation", n.pos)
				return this.relv(this.joinM(a, b))
			}
		}
		const L = this.ev(n.l, env)
		const R = this.ev(n.r, env)
		if (L.t === "int" || R.t === "int") {
			const a = this.int(L, n.l.pos)
			const b = this.int(R, n.r.pos)
			switch (op) {
				case "+":
					return {t: "int", ge: this.intAdd(a, b)}
				case "-":
					return {t: "int", ge: this.intSub(a, b)}
				case "=":
					return this.bool(this.intEq(a, b))
				case "!=":
					return this.bool(-this.intEq(a, b))
				case "<":
					return this.bool(-this.intLe(b, a))
				case ">":
					return this.bool(-this.intLe(a, b))
				case "=<":
					return this.bool(this.intLe(a, b))
				case ">=":
					return this.bool(this.intLe(b, a))
			}
			throw new AlloyError(`${op} does not apply to integers`, n.pos)
		}
		const a = this.rel(L, n.l.pos)
		const b = this.rel(R, n.r.pos)
		switch (op) {
			case "+":
				this.compatible(a, b, n.pos, "+")
				return this.relv(this.unionAll([a, b], a.cells.size ? a.arity : b.arity))
			case "-":
				this.compatible(a, b, n.pos, "-")
				return this.relv(this.diff(a, b))
			case "&":
				this.compatible(a, b, n.pos, "&")
				return this.relv(this.intersect(a, b))
			case "++":
				this.compatible(a, b, n.pos, "++")
				return this.relv(this.override(a, b))
			case "->":
				return this.relv(this.product(a, b))
			case "<:": {
				const out = this.mat(b.arity)
				for (const [k, l] of b.cells) {
					const s = a.cells.get(this.first(k, b.arity))
					if (s !== undefined) this.put(out, k, this.c.and2(s, l))
				}
				return this.relv(out)
			}
			case ":>": {
				const out = this.mat(a.arity)
				for (const [k, l] of a.cells) {
					const s = b.cells.get(this.last(k))
					if (s !== undefined) this.put(out, k, this.c.and2(s, l))
				}
				return this.relv(out)
			}
			case "in":
				this.compatible(a, b, n.pos, "in")
				return this.bool(this.subset(a, b))
			case "!in":
				this.compatible(a, b, n.pos, "in")
				return this.bool(-this.subset(a, b))
			case "=":
				this.compatible(a, b, n.pos, "=")
				return this.bool(this.equal(a, b))
			case "!=":
				this.compatible(a, b, n.pos, "!=")
				return this.bool(-this.equal(a, b))
			case "<":
			case ">":
			case "=<":
			case ">=":
				throw new AlloyError(`${op} compares integers`, n.pos)
		}
		throw new AlloyError(`unknown operator ${op}`, n.pos)
	}

	/* ---------- symmetry ---------- */

	/**
	 * Lex-leader symmetry breaking (Shlyakhter; Kodkod): for each pair of
	 * neighbouring interchangeable atoms, the assignment must be no smaller
	 * than the one with the two swapped. Every class of isomorphic instances
	 * keeps its lexically largest member, so no instance is lost up to
	 * isomorphism. Only a prefix of each comparison is built.
	 */
	symmetry(limit = 60): Lit {
		const parts: Lit[] = []
		for (const part of this.partitions) {
			for (let i = 0; i + 1 < part.length; i++) {
				const a = part[i]
				const b = part[i + 1]
				const xs: Lit[] = []
				const ys: Lit[] = []
				let symmetric = true
				for (const pr of this.primaries) {
					const t = this.decode(pr.key, pr.m.arity)
					if (!t.includes(a) && !t.includes(b)) continue
					const swapped = this.encode(t.map(x => (x === a ? b : x === b ? a : x)))
					const other = pr.m.cells.get(swapped)
					if (other === undefined || !this.c.isInput(other)) {
						symmetric = false
						break
					}
					if (other === pr.lit) continue
					xs.push(pr.lit)
					ys.push(other)
				}
				if (!symmetric || !xs.length) continue
				parts.push(this.lexGeq(xs.slice(0, limit), ys.slice(0, limit)))
			}
		}
		return this.c.and(parts)
	}

	private lexGeq(xs: Lit[], ys: Lit[]): Lit {
		let r: Lit = TRUE
		for (let i = xs.length - 1; i >= 0; i--) {
			const x = xs[i]
			const y = ys[i]
			r = this.c.or2(this.c.and2(x, -y), this.c.and2(this.c.or2(x, -y), r))
		}
		return r
	}
}

export function relationsOf(t: Translation): RelationRef[] {
	const out: RelationRef[] = []
	for (const name of t.r.sigOrder) out.push({kind: "sig", name, m: t.sigM.get(name)!})
	for (const name of t.r.sigOrder)
		for (const f of t.r.sigs.get(name)!.fields) out.push({kind: "field", name: f.name, sig: name, m: t.fieldM.get(`${name}.${f.name}`)!})
	for (const s of t.skolems) out.push({kind: "skolem", name: s.name, m: s.m})
	return out
}
