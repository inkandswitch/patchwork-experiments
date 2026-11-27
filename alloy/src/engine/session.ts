import {AlloyError, type Pos} from "../lang/ast"
import {parse, parseExpression} from "../lang/parser"
import {ancestors, commandTitle, resolve, type Resolved} from "../lang/resolve"
import {toCnf, TRUE, type Lit} from "./circuit"
import {Sat} from "./sat"
import {relationsOf, Translation} from "./translate"

export type Instance = {
	/** atoms in the instance, by universe index */
	atoms: {id: number; label: string; sig: string}[]
	sigs: {name: string; atoms: number[]; parent?: string; subset: boolean; abstract: boolean}[]
	fields: {name: string; sig: string; tuples: number[][]}[]
	skolems: {name: string; tuples: number[][]}[]
	orderings: {sig: string; alias?: string; atoms: number[]}[]
}

export type Outcome = {
	title: string
	verb: "run" | "check"
	/** run: an instance or none; check: a counterexample or none */
	status: "found" | "none" | "unknown"
	instance?: Instance
	/** which instance of the enumeration this is, from 1 */
	index: number
	expectMismatch?: string
	stats: {primaries: number; vars: number; clauses: number; ms: number}
}

export type EvalResult = {kind: "tuples"; arity: number; tuples: string[][]} | {kind: "int"; value: number} | {kind: "bool"; value: boolean}

export type Problem = {message: string; pos?: Pos}

/** parse and resolve, reporting the first problem instead of throwing */
export function load(source: string): {resolved?: Resolved; problem?: Problem} {
	try {
		return {resolved: resolve(parse(source))}
	} catch (e) {
		if (e instanceof AlloyError) return {problem: {message: e.message, pos: e.pos}}
		throw e
	}
}

/**
 * One command being solved: the first instance, then the next ones, and
 * expressions evaluated in whichever instance is current.
 */
export class Session {
	readonly t: Translation
	private sat = new Sat()
	private varOf = new Map<number, number>()
	private primaryVars: number[] = []
	private index = 0
	private memo = new Map<number, boolean>()
	private done = false
	private stats = {primaries: 0, vars: 0, clauses: 0, ms: 0}

	readonly maxConflicts: number

	constructor(
		readonly resolved: Resolved,
		readonly commandIndex: number,
		opts: {maxConflicts?: number; symmetry?: boolean} = {},
	) {
		this.maxConflicts = opts.maxConflicts ?? 2_000_000
		const t0 = now()
		const cmd = resolved.commands[commandIndex]
		if (!cmd) throw new AlloyError(`there is no command ${commandIndex + 1}`)
		this.t = new Translation(resolved, cmd)
		const goal = this.t.commandFormula()
		const sym = opts.symmetry === false ? TRUE : this.t.symmetry()
		const roots: Lit[] = [...this.t.constraints, goal, sym]
		// primary variables first, so every one of them has a SAT variable
		for (const p of this.t.primaries) {
			const v = this.sat.newVar()
			this.varOf.set(p.lit, v)
			this.primaryVars.push(v)
		}
		toCnf(this.t.c, roots, () => this.sat.newVar(), c => this.sat.addClause(c), this.varOf)
		this.stats = {primaries: this.t.primaries.length, vars: this.sat.numVars, clauses: this.sat.numClauses, ms: now() - t0}
	}

	/** the next instance (the first, the first time) */
	next(): Outcome {
		const cmd = this.t.cmd
		const t0 = now()
		if (this.index > 0) {
			if (this.done) return this.outcome("none", t0)
			// block the instance just shown
			this.sat.addClause(this.primaryVars.map(v => (this.sat.model(v) ? -v : v)))
		}
		const res = this.done ? "unsat" : this.sat.solve(this.maxConflicts)
		if (res === "unsat") {
			this.done = true
			return this.outcome("none", t0)
		}
		if (res === "unknown") return this.outcome("unknown", t0)
		this.index++
		this.memo = new Map()
		const out = this.outcome("found", t0)
		out.instance = this.instance()
		void cmd
		return out
	}

	private outcome(status: Outcome["status"], t0: number): Outcome {
		const cmd = this.t.cmd
		const out: Outcome = {
			title: commandTitle(cmd),
			verb: cmd.verb,
			status,
			index: this.index,
			stats: {...this.stats, ms: this.stats.ms + (now() - t0)},
		}
		if (cmd.expect !== undefined && this.index <= 1 && status !== "unknown") {
			const got = status === "found" ? 1 : 0
			if (got !== (cmd.expect ? 1 : 0)) out.expectMismatch = `expected ${cmd.expect ? "an instance" : "no instance"}, got ${got ? "one" : "none"}`
		}
		return out
	}

	private holds(l: Lit): boolean {
		return this.t.c.evaluate(l, id => this.sat.model(this.varOf.get(id) ?? 0) === true, this.memo)
	}

	private tuples(m: {arity: number; cells: Map<number, Lit>}): number[][] {
		const out: number[][] = []
		for (const [k, l] of m.cells) if (this.holds(l)) out.push(this.t.decode(k, m.arity))
		out.sort(cmpTuple)
		return out
	}

	private labels: string[] = []

	instance(): Instance {
		const t = this.t
		const r = this.resolved
		const sigs: Instance["sigs"] = []
		const member = new Map<string, Set<number>>()
		for (const name of r.sigOrder) {
			const s = r.sigs.get(name)!
			const atoms = this.tuples(t.sigM.get(name)!).map(x => x[0])
			member.set(name, new Set(atoms))
			sigs.push({name, atoms, parent: s.parent, subset: !!s.subsetOf, abstract: s.abstract})
		}
		// each atom is named for the most specific sig it is in
		const present = new Set<number>()
		for (const s of sigs) if (!r.sigs.get(s.name)!.parent && !s.subset) s.atoms.forEach(a => present.add(a))
		const depth = (n: string) => ancestors(r, n).length
		const atoms: Instance["atoms"] = []
		const counter = new Map<string, number>()
		this.labels = []
		for (const id of [...present].sort((a, b) => a - b)) {
			let best = ""
			for (const s of sigs) if (!s.subset && member.get(s.name)!.has(id) && (!best || depth(s.name) > depth(best))) best = s.name
			const pinned = t.atoms[id].pinned
			let label: string
			if (pinned) label = pinned
			else {
				const i = counter.get(best) ?? 0
				counter.set(best, i + 1)
				label = `${best}$${i}`
			}
			this.labels[id] = label
			atoms.push({id, label, sig: best})
		}
		const fields: Instance["fields"] = []
		const skolems: Instance["skolems"] = []
		for (const rel of relationsOf(t)) {
			if (rel.kind === "field") fields.push({name: rel.name, sig: rel.sig, tuples: this.tuples(rel.m)})
			if (rel.kind === "skolem") skolems.push({name: rel.name, tuples: this.tuples(rel.m)})
		}
		return {atoms, sigs, fields, skolems, orderings: t.orderings.map(o => ({sig: o.sig, alias: o.alias, atoms: o.atoms}))}
	}

	/** evaluate an expression or formula in the current instance */
	evaluate(text: string): EvalResult {
		if (this.index === 0) throw new AlloyError("there is no instance to evaluate in")
		const node = parseExpression(text)
		const v = this.t.ev(node, this.t.topEnv())
		if (v.t === "bool") return {kind: "bool", value: this.holds(v.b)}
		if (v.t === "int") return {kind: "int", value: v.ge.filter(l => this.holds(l)).length}
		return {kind: "tuples", arity: v.m.arity, tuples: this.tuples(v.m).map(tp => tp.map(a => this.labels[a] ?? t_name(this.t, a)))}
	}
}

function t_name(t: Translation, a: number) {
	return t.atoms[a]?.name ?? `atom${a}`
}

function cmpTuple(a: number[], b: number[]) {
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
	return 0
}

function now() {
	return typeof performance !== "undefined" ? performance.now() : Date.now()
}
