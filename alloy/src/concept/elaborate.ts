/**
 * A concept specification, in Daniel Jackson's sense, elaborated into
 * ordinary Alloy:
 *
 *     concept Upvote [Item, User]
 *     purpose rank items by popularity
 *     state
 *       upvotes, downvotes: Item -> set User
 *     actions
 *       upvote (i: Item, u: User)
 *         when u not in i.upvotes
 *         upvotes += i -> u
 *         downvotes -= i -> u
 *     principle
 *       after upvote(i, u) then u in i.upvotes until downvote(i, u)
 *
 * becomes
 *
 * - a sig per type parameter not declared elsewhere (`sig Item {}`);
 * - `sig UpvoteState`, ordered (util/ordering, alias UpvoteOrd), with the
 *   state as fields and one more field per action recording the arguments
 *   it fired with from that state (`upvote: Item -> User`); an action
 *   without parameters is recorded by a subset sig (`Upvote_reset_fired`);
 * - per action, a pred over a pre and a post state (`Upvote_upvote`) and a
 *   pred for its guard (`Upvote_can_upvote`);
 * - a fact making the states a trace: everything empty at first, and each
 *   step either one action, firing as its pred says, or nothing at all
 *   (so short traces fit in a long scope);
 * - per principle and invariant, an assertion and a check; per action, a
 *   run showing it can happen.
 *
 * A principle `after a(x), b(y) then F until c(x) or d(_)` reads: whenever
 * a(x) happens and b(y) happens on the very next step, F holds in the state
 * after; with `until`, F holds in every later state up to the one in which
 * c(x) or d(anything) happens. Names in the `after` are quantified over
 * every value; `_` stands for any value.
 */

import {
	AlloyError,
	type ActionDecl,
	type ActionRef,
	type CommandDecl,
	type ConceptDecl,
	type Decl,
	type Node,
	type Paragraph,
	type Pos,
	type SigDecl,
} from "../lang/ast"

export type ConceptAction = {
	name: string
	params: {name: string; type: Node}[]
	/** the state field recording its firings, or the subset sig for an action without parameters */
	event: {field: string} | {sig: string}
	pred: string
	guard: string
}

export type ConceptInfo = {
	name: string
	purpose: string
	stateSig: string
	ordAlias: string
	fields: string[]
	actions: ConceptAction[]
	principles: {text: string; assert: string}[]
	invariants: {text: string; assert: string}[]
	paragraphs: Paragraph[]
	pos: Pos
}

const CHECK_STATES = 5
const RUN_STATES = 4
const PARAM_SCOPE = 3

export function elaborate(c: ConceptDecl, declaredSigs: Set<string>): ConceptInfo {
	const P = c.pos
	const name = (n: string, pos: Pos = P): Node => ({k: "name", name: n, pos})
	const join = (l: Node, r: Node): Node => ({k: "bin", op: ".", l, r, pos: l.pos})
	const bin = (op: Node & {k: "bin"} extends {op: infer O} ? O : never, l: Node, r: Node, pos: Pos = P): Node => ({k: "bin", op, l, r, pos})
	const and = (xs: Node[], pos: Pos = P): Node => (xs.length === 1 ? xs[0] : {k: "block", body: xs, pos})
	const or = (xs: Node[]): Node => xs.reduce((a, b) => bin("or", a, b))
	const mult = (q: "no" | "some", e: Node): Node => ({k: "mult", q, e, pos: e.pos})
	const decl = (n: string, bound: Node): Decl => ({names: [{name: n, pos: bound.pos}], disj: false, bound, pos: bound.pos})
	const quant = (q: "all" | "some" | "no", decls: Decl[], body: Node): Node => (decls.length ? {k: "quant", q, decls, body, pos: body.pos} : body)
	const product = (xs: Node[]): Node => xs.reduce((a, b) => bin("->", a, b))

	const C = c.name
	const State = `${C}State`
	const Ord = `${C}Ord`
	const first = name(`${Ord}/first`)
	const last = name(`${Ord}/last`)
	const nextOf = (s: Node) => join(s, name(`${Ord}/next`))
	const nextsOf = (s: Node) => join(s, name(`${Ord}/nexts`))
	const prevsOf = (s: Node) => join(s, name(`${Ord}/prevs`))
	const out: Paragraph[] = []

	for (const p of c.params) {
		if (declaredSigs.has(p.name)) continue
		declaredSigs.add(p.name)
		out.push({kind: "sig", names: [p], abstract: false, fields: [], pos: p.pos})
	}

	const fields = c.state.flatMap(f => f.names.map(n => n.name))
	const fieldSet = new Set(fields)
	const actionNames = new Set<string>()
	for (const a of c.actions) {
		if (actionNames.has(a.name)) throw new AlloyError(`${C} already has an action named ${a.name}`, a.pos)
		if (fieldSet.has(a.name)) throw new AlloyError(`${a.name} is both a state component and an action of ${C}`, a.pos)
		actionNames.add(a.name)
		for (const p of a.params) if (p.mult && p.mult !== "one") throw new AlloyError(`an action's parameters are single values (${p.name})`, p.pos)
	}

	const actions: ConceptAction[] = c.actions.map(a => ({
		name: a.name,
		params: a.params.map(p => ({name: p.name, type: p.type})),
		event: a.params.length ? {field: a.name} : {sig: `${C}_${a.name}_fired`},
		pred: `${C}_${a.name}`,
		guard: `${C}_can_${a.name}`,
	}))
	const actionOf = (ref: ActionRef) => {
		const a = actions.find(x => x.name === ref.action)
		if (!a) throw new AlloyError(`${C} has no action named ${ref.action}`, ref.pos)
		if (a.params.length !== ref.args.length) throw new AlloyError(`${ref.action} takes ${a.params.length} argument${a.params.length === 1 ? "" : "s"}`, ref.pos)
		return a
	}

	/* ---- the state sig, ordered ---- */
	const stateSig: SigDecl = {
		kind: "sig",
		names: [{name: State, pos: P}],
		abstract: false,
		fields: [
			// a unary state component is a set unless it says otherwise, since it starts empty
			...c.state.map(f => ({...f, mult: f.mult ?? (isArrow(f.type) ? undefined : ("set" as const))})),
			...actions
				.filter(a => a.params.length)
				.map(a => ({names: [{name: a.name, pos: P}], mult: a.params.length === 1 ? ("set" as const) : undefined, type: product(a.params.map(p => p.type)), pos: P})),
		],
		pos: P,
	}
	out.push({kind: "open", path: "util/ordering", args: [State], alias: Ord, pos: P})
	out.push(stateSig)
	for (const a of actions) if ("sig" in a.event) out.push({kind: "sig", names: [{name: a.event.sig, pos: P}], abstract: false, in: [State], fields: [], pos: P})

	/* ---- the state of s, for a formula written about "the" state ---- */
	const at = (n: Node, s: Node, bound: Set<string> = new Set()): Node => rewrite(n, s, fieldSet, bound, ref => canCall(ref, s, bound))
	const canCall = (ref: ActionRef, s: Node, bound: Set<string>): Node => {
		const a = actionOf(ref)
		for (const arg of ref.args) if (arg.name === "_" || !bound.has(arg.name)) throw new AlloyError(`"can" needs the action's arguments named (${arg.name})`, arg.pos)
		return {k: "box", e: name(a.guard, ref.pos), args: [s, ...ref.args.map(x => name(x.name, x.pos))], pos: ref.pos}
	}

	/* ---- per action: the transition, and its guard ---- */
	// the generated variables keep clear of every name the concept uses
	const used = new Set([...fields, ...c.actions.flatMap(a => a.params.map(p => p.name)), ...c.principles.flatMap(pr => [...pr.after, ...pr.until].flatMap(r => r.args.map(x => x.name)))])
	const fresh = (base: string) => {
		let x = base
		while (used.has(x) || used.has(`${x}'`)) x += "0"
		used.add(x)
		return x
	}
	const S = fresh("s")
	const T = fresh("t")
	const M = fresh("m")
	const s = name(S)
	const s2 = name(`${S}'`)
	for (const [i, a] of c.actions.entries()) {
		const info = actions[i]
		const locals = new Set(a.params.map(p => p.name))
		const updated = new Set<string>()
		const body: Node[] = a.when.map(w => at(w, s, locals))
		for (const u of a.updates) {
			if (!fieldSet.has(u.field)) throw new AlloyError(`${u.field} is not part of ${C}'s state`, u.pos)
			if (updated.has(u.field)) throw new AlloyError(`${a.name} updates ${u.field} twice`, u.pos)
			updated.add(u.field)
			const pre = join(s, name(u.field, u.pos))
			const v = at(u.value, s, locals)
			const post = u.op === ":=" ? v : bin(u.op === "+=" ? "+" : "-", pre, v, u.pos)
			body.push(bin("=", join(s2, name(u.field, u.pos)), post, u.pos))
		}
		for (const f of fields) if (!updated.has(f)) body.push(bin("=", join(s2, name(f)), join(s, name(f))))
		const params = [
			{name: S, type: name(State), pos: a.pos},
			{name: `${S}'`, type: name(State), pos: a.pos},
			...a.params,
		]
		out.push({kind: "pred", name: info.pred, params, body: {k: "block", body, pos: a.pos}, pos: a.pos})
		out.push({
			kind: "pred",
			name: info.guard,
			params: [{name: S, type: name(State), pos: a.pos}, ...a.params],
			body: {k: "block", body: a.when.map(w => at(w, s, locals)), pos: a.pos},
			pos: a.pos,
		})
	}

	/* ---- traces ---- */
	const fired = (a: ConceptAction, st: Node): Node => ("sig" in a.event ? bin("in", st, name(a.event.sig)) : mult("some", join(st, name(a.event.field))))
	const quiet = (a: ConceptAction, st: Node): Node => ("sig" in a.event ? bin("!in", st, name(a.event.sig)) : mult("no", join(st, name(a.event.field))))
	const traces: Node[] = []
	for (const f of fields) traces.push(mult("no", join(first, name(f))))
	for (const a of actions) traces.push(quiet(a, last))
	const steps: Node[] = actions.map((a, i) => {
		const others = actions.filter((_, j) => j !== i).map(b => quiet(b, s))
		const args = a.params.map(p => name(p.name))
		const record = "sig" in a.event ? bin("in", s, name(a.event.sig)) : bin("=", join(s, name(a.event.field)), product(args))
		const call: Node = {k: "box", e: name(a.pred), args: [s, s2, ...args], pos: P}
		return quant("some", a.params.map(p => decl(p.name, p.type)), and([record, call, ...others]))
	})
	steps.push(and([...actions.map(a => quiet(a, s)), ...fields.map(f => bin("=", join(s2, name(f)), join(s, name(f))))]))
	traces.push(
		quant("all", [decl(S, bin("-", name(State), last))], {
			k: "let",
			binds: [{name: `${S}'`, value: nextOf(s), pos: P}],
			body: or(steps),
			pos: P,
		}),
	)
	out.push({kind: "fact", name: `${C}_traces`, body: {k: "block", body: traces, pos: P}, pos: P})

	/* ---- principles ---- */
	const principles: ConceptInfo["principles"] = []
	const scope = (states: number): CommandDecl["scope"] => ({default: PARAM_SCOPE, entries: [{sig: State, n: states, exactly: false, pos: P}]})
	const commands: CommandDecl[] = []
	for (const [i, pr] of c.principles.entries()) {
		const vars = new Map<string, Node>()
		let anon = 0
		const trigger: Node[] = []
		const sAt = (k: number) => {
			let st: Node = name(S)
			for (let j = 0; j < k; j++) st = nextOf(st)
			return st
		}
		pr.after.forEach((ref, k) => {
			const a = actionOf(ref)
			const args = ref.args.map((arg, j) => {
				const n = arg.name === "_" ? `_${++anon}` : arg.name
				if (!vars.has(n)) vars.set(n, a.params[j].type)
				return name(n, arg.pos)
			})
			trigger.push("sig" in a.event ? bin("in", sAt(k), name(a.event.sig)) : bin("in", product(args), join(sAt(k), name(a.event.field)), ref.pos))
		})
		const bound = new Set(vars.keys())
		const lastAfter = sAt(pr.after.length - 1)
		let post: Node
		if (!pr.until.length) post = at(pr.then, nextOf(lastAfter), bound)
		else {
			const t = name(T)
			const m = name(M)
			const stops = pr.until.map(ref => {
				const a = actionOf(ref)
				if ("sig" in a.event) return bin("in", m, name(a.event.sig))
				const parts = ref.args.map((arg, j) => {
					if (arg.name === "_") return a.params[j].type
					if (!bound.has(arg.name)) throw new AlloyError(`${arg.name} is not named in the principle's "after"; use _ for any value`, arg.pos)
					return name(arg.name, arg.pos)
				})
				return mult("some", bin("&", product(parts), join(m, name(a.event.field)), ref.pos))
			})
			const between = bin("&", nextsOf(lastAfter), prevsOf(t))
			post = quant("all", [decl(T, nextsOf(lastAfter))], bin("implies", quant("no", [decl(M, between)], or(stops)), at(pr.then, t, new Set([...bound, T, M]))))
		}
		const body = quant(
			"all",
			[decl(S, name(State)), ...[...vars].map(([n, type]) => decl(n, type))],
			bin("implies", and(trigger), post, pr.pos),
		)
		const assertName = `${C}_principle_${i + 1}`
		out.push({kind: "assert", name: assertName, body: {k: "block", body: [body], pos: pr.pos}, pos: pr.pos})
		commands.push({kind: "command", verb: "check", target: {name: assertName, pos: pr.pos}, scope: scope(CHECK_STATES), pos: pr.pos, from: C})
		principles.push({text: pr.text, assert: assertName})
	}

	const invariants: ConceptInfo["invariants"] = []
	for (const [i, {node: inv, text}] of c.invariants.entries()) {
		const assertName = `${C}_invariant_${i + 1}`
		invariants.push({text, assert: assertName})
		out.push({kind: "assert", name: assertName, body: {k: "block", body: [quant("all", [decl(S, name(State))], at(inv, s))], pos: inv.pos}, pos: inv.pos})
		commands.push({kind: "command", verb: "check", target: {name: assertName, pos: inv.pos}, scope: scope(CHECK_STATES), pos: inv.pos, from: C})
	}

	const runs: CommandDecl[] = actions.map((a, i) => ({
		kind: "command",
		verb: "run",
		label: `${C}_${a.name}_happens`,
		target: {body: {k: "block", body: [quant("some", [decl(S, name(State))], fired(a, s))], pos: c.actions[i].pos}},
		scope: scope(RUN_STATES),
		pos: c.actions[i].pos,
		from: C,
	}))
	out.push(...runs, ...commands)

	return {name: C, purpose: c.purpose, stateSig: State, ordAlias: Ord, fields, actions, principles, invariants, paragraphs: out, pos: P}
}

function isArrow(n: Node): boolean {
	return n.k === "bin" && n.op === "->"
}

/**
 * A formula about "the" state, made about the state `s`: each state
 * component `f` not shadowed by a local becomes `s.f`, and `can a(x)` the
 * guard of `a` in `s`.
 */
function rewrite(n: Node, s: Node, fields: Set<string>, bound: Set<string>, can: (ref: ActionRef) => Node): Node {
	const go = (x: Node, b: Set<string>): Node => rewrite(x, s, fields, b, can)
	const bindDecls = (decls: Decl[], b: Set<string>) => {
		const inner = new Set(b)
		const ds = decls.map(d => {
			const out = {...d, bound: go(d.bound, inner)}
			for (const nm of d.names) inner.add(nm.name)
			return out
		})
		return {ds, inner}
	}
	switch (n.k) {
		case "name":
			if (fields.has(n.name) && !bound.has(n.name)) return {k: "bin", op: ".", l: s, r: n, pos: n.pos}
			return n
		case "raw":
		case "this":
		case "const":
		case "int":
			return n
		case "bin":
			return {...n, l: go(n.l, bound), r: go(n.r, bound)}
		case "un":
		case "mult":
			return {...n, e: go(n.e, bound)}
		case "box":
			return {...n, e: go(n.e, bound), args: n.args.map(a => go(a, bound))}
		case "quant":
		case "comp": {
			const {ds, inner} = bindDecls(n.decls, bound)
			return {...n, decls: ds, body: go(n.body, inner)}
		}
		case "ite":
			return {...n, c: go(n.c, bound), t: go(n.t, bound), e: go(n.e, bound)}
		case "let": {
			const inner = new Set(bound)
			const binds = n.binds.map(b => {
				const v = {...b, value: go(b.value, inner)}
				inner.add(b.name)
				return v
			})
			return {...n, binds, body: go(n.body, inner)}
		}
		case "block":
			return {...n, body: n.body.map(x => go(x, bound))}
		case "can":
			return can(n.ref)
	}
}

export type {ActionDecl}
