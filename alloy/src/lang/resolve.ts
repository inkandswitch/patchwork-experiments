import {
	AlloyError,
	type AssertDecl,
	type CommandDecl,
	type ConceptDecl,
	type FactDecl,
	type FieldDecl,
	type FunDecl,
	type Module,
	type Paragraph,
	type Pos,
	type PredDecl,
	type SigDecl,
} from "./ast"
import {elaborate, type ConceptInfo} from "../concept/elaborate"

export type SigInfo = {
	name: string
	abstract: boolean
	mult?: "one" | "lone" | "some"
	/** `extends`; absent for a top-level sig and for a subset sig */
	parent?: string
	/** `in A + B`: a subset sig */
	subsetOf?: string[]
	children: string[]
	fields: FieldInfo[]
	fact?: SigDecl["fact"]
	pos: Pos
}

export type FieldInfo = {name: string; sig: string; decl: FieldDecl; pos: Pos}

export type Ordering = {sig: string; alias?: string; pos: Pos}

/** A module with every name collected: what translation and the editor work from. */
export type Resolved = {
	sigs: Map<string, SigInfo>
	/** sigs in declaration order */
	sigOrder: string[]
	fields: Map<string, FieldInfo[]>
	preds: Map<string, PredDecl>
	funs: Map<string, FunDecl>
	facts: FactDecl[]
	asserts: Map<string, AssertDecl>
	commands: CommandDecl[]
	orderings: Ordering[]
	concepts: ConceptInfo[]
	/** the paragraphs after concepts are elaborated, for printing */
	paragraphs: Paragraph[]
}

export function resolve(mod: Module): Resolved {
	// concepts become sigs, preds, facts, asserts and commands first
	const paragraphs: Paragraph[] = []
	const concepts: ConceptInfo[] = []
	const declaredSigs = new Set<string>()
	for (const p of mod.paragraphs) if (p.kind === "sig") for (const n of p.names) declaredSigs.add(n.name)
	for (const p of mod.paragraphs) {
		if (p.kind === "concept") {
			const info = elaborate(p as ConceptDecl, declaredSigs)
			concepts.push(info)
			paragraphs.push(...info.paragraphs)
		} else paragraphs.push(p)
	}

	const r: Resolved = {
		sigs: new Map(),
		sigOrder: [],
		fields: new Map(),
		preds: new Map(),
		funs: new Map(),
		facts: [],
		asserts: new Map(),
		commands: [],
		orderings: [],
		concepts,
		paragraphs,
	}
	const taken = new Map<string, string>()
	const claim = (name: string, what: string, pos: Pos) => {
		const prev = taken.get(name)
		if (prev) throw new AlloyError(`"${name}" is already a ${prev}`, pos)
		taken.set(name, what)
	}

	for (const p of paragraphs) {
		switch (p.kind) {
			case "module":
				break
			case "open": {
				if (p.path !== "util/ordering") throw new AlloyError(`only util/ordering can be opened here, not ${p.path}`, p.pos)
				if (p.args.length !== 1) throw new AlloyError("util/ordering takes one sig", p.pos)
				r.orderings.push({sig: p.args[0], alias: p.alias, pos: p.pos})
				break
			}
			case "sig":
				for (const n of p.names) {
					claim(n.name, "sig", n.pos)
					r.sigs.set(n.name, {
						name: n.name,
						abstract: p.abstract,
						mult: p.mult,
						parent: p.extends,
						subsetOf: p.in,
						children: [],
						fields: [],
						fact: p.fact,
						pos: n.pos,
					})
					r.sigOrder.push(n.name)
					for (const f of p.fields) {
						for (const fn of f.names) {
							const info = {name: fn.name, sig: n.name, decl: f, pos: fn.pos}
							r.sigs.get(n.name)!.fields.push(info)
							const list = r.fields.get(fn.name) ?? []
							if (list.some(x => x.sig === n.name)) throw new AlloyError(`${n.name} already has a field "${fn.name}"`, fn.pos)
							list.push(info)
							r.fields.set(fn.name, list)
						}
					}
				}
				break
			case "pred":
				claim(p.name, "pred", p.pos)
				r.preds.set(p.name, p)
				break
			case "fun":
				claim(p.name, "fun", p.pos)
				r.funs.set(p.name, p)
				break
			case "fact":
				r.facts.push(p)
				break
			case "assert":
				claim(p.name, "assertion", p.pos)
				r.asserts.set(p.name, p)
				break
			case "command":
				r.commands.push(p)
				break
			case "concept":
				break
		}
	}

	for (const s of r.sigs.values()) {
		if (s.parent) {
			const parent = r.sigs.get(s.parent)
			if (!parent) throw new AlloyError(`no sig named ${s.parent}`, s.pos)
			if (parent.subsetOf) throw new AlloyError(`${s.name} cannot extend the subset sig ${s.parent}`, s.pos)
			parent.children.push(s.name)
		}
		for (const q of s.subsetOf ?? []) if (!r.sigs.has(q)) throw new AlloyError(`no sig named ${q}`, s.pos)
	}
	// no cycles in extends
	for (const s of r.sigs.values()) {
		const seen = new Set<string>()
		for (let x: SigInfo | undefined = s; x?.parent; x = r.sigs.get(x.parent)) {
			if (seen.has(x.name)) throw new AlloyError(`${s.name} extends itself`, s.pos)
			seen.add(x.name)
		}
	}
	for (const f of r.fields.keys()) {
		if (r.sigs.has(f)) throw new AlloyError(`"${f}" is both a sig and a field`, r.fields.get(f)![0].pos)
	}
	for (const o of r.orderings) {
		const s = r.sigs.get(o.sig)
		if (!s) throw new AlloyError(`no sig named ${o.sig}`, o.pos)
		if (s.parent || s.subsetOf || s.children.length) throw new AlloyError(`util/ordering here needs a top-level sig without subsigs (${o.sig})`, o.pos)
	}
	for (const c of r.commands) {
		if ("name" in c.target) {
			const t = c.target
			if (c.verb === "run" && !r.preds.has(t.name)) throw new AlloyError(`no pred named ${t.name}`, t.pos)
			if (c.verb === "check" && !r.asserts.has(t.name)) throw new AlloyError(`no assertion named ${t.name}`, t.pos)
		}
	}
	return r
}

/** a sig and everything above it, nearest first */
export function ancestors(r: Resolved, name: string): string[] {
	const out: string[] = []
	for (let s = r.sigs.get(name); s; s = s.parent ? r.sigs.get(s.parent) : undefined) out.push(s.name)
	return out
}

export function topOf(r: Resolved, name: string): string {
	const a = ancestors(r, name)
	return a[a.length - 1]
}

/** How a command reads in a list: `run show for 3`, or its label. */
export function commandTitle(c: CommandDecl): string {
	if (c.label) return c.label
	const target = "name" in c.target ? c.target.name : "{…}"
	return `${c.verb} ${target}`
}

export function scopeText(c: CommandDecl): string {
	const parts: string[] = []
	const s = c.scope
	if (s.default !== undefined) parts.push(String(s.default))
	const entries = s.entries.map(e => `${e.exactly ? "exactly " : ""}${e.n} ${e.sig}`)
	if (!parts.length && !entries.length) return ""
	if (parts.length && entries.length) return `for ${parts[0]} but ${entries.join(", ")}`
	return `for ${[...parts, ...entries].join(", ")}`
}
