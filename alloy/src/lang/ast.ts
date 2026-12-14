/**
 * The syntax tree for the Alloy subset this package reads, and for concept
 * specifications, which elaborate into ordinary Alloy paragraphs
 * (src/concept/elaborate.ts).
 *
 * Every node carries the source range it came from, so an error found while
 * translating a command points back at the text. Nodes a concept generates
 * carry the range of the concept text they came from.
 */

export type Pos = {from: number; to: number}

/** quantifiers and the multiplicity tests on an expression share these words */
export type Quant = "all" | "some" | "no" | "lone" | "one"
export type Mult = "one" | "lone" | "some" | "set"

export type BinOp =
	| "+" | "-" | "&" | "++" | "." | "->" | "<:" | ":>"
	| "and" | "or" | "implies" | "iff"
	| "in" | "=" | "!=" | "!in" | "<" | ">" | "=<" | ">="

export type Decl = {
	names: {name: string; pos: Pos}[]
	disj: boolean
	/** the multiplicity written before the bound (`x: set A`), if any */
	mult?: Mult
	bound: Node
	pos: Pos
}

export type Node =
	| {k: "name"; name: string; pos: Pos}
	/** `@f`: a field by name, without the implicit `this.` of a sig fact */
	| {k: "raw"; name: string; pos: Pos}
	| {k: "this"; pos: Pos}
	| {k: "const"; v: "none" | "univ" | "iden"; pos: Pos}
	| {k: "int"; v: number; pos: Pos}
	| {k: "bin"; op: BinOp; l: Node; r: Node; pos: Pos; lm?: Mult; rm?: Mult}
	| {k: "un"; op: "~" | "^" | "*" | "#" | "not"; e: Node; pos: Pos}
	/** `no e`, `some e`, `lone e`, `one e` */
	| {k: "mult"; q: Quant; e: Node; pos: Pos}
	/** `e[a, b]`: a box join, or a call when e names a pred or fun */
	| {k: "box"; e: Node; args: Node[]; pos: Pos}
	| {k: "quant"; q: Quant; decls: Decl[]; body: Node; pos: Pos}
	| {k: "comp"; decls: Decl[]; body: Node; pos: Pos}
	| {k: "ite"; c: Node; t: Node; e: Node; pos: Pos}
	| {k: "let"; binds: {name: string; value: Node; pos: Pos}[]; body: Node; pos: Pos}
	/** `{ f g h }`: the conjunction; empty is true */
	| {k: "block"; body: Node[]; pos: Pos}
	/** only in a concept principle's `then`: `can a(x)`, the action's guard holds */
	| {k: "can"; ref: ActionRef; pos: Pos}

export type FieldDecl = {
	names: {name: string; pos: Pos}[]
	mult?: Mult
	type: Node
	pos: Pos
}

export type SigDecl = {
	kind: "sig"
	names: {name: string; pos: Pos}[]
	abstract: boolean
	mult?: "one" | "lone" | "some"
	extends?: string
	/** `sig A in B + C` */
	in?: string[]
	fields: FieldDecl[]
	fact?: Node
	pos: Pos
}

export type Param = {name: string; mult?: Mult; type: Node; pos: Pos}

export type PredDecl = {kind: "pred"; name: string; params: Param[]; body: Node; pos: Pos}
export type FunDecl = {kind: "fun"; name: string; params: Param[]; ret: Node; retMult?: Mult; body: Node; pos: Pos}
export type FactDecl = {kind: "fact"; name?: string; body: Node; pos: Pos}
export type AssertDecl = {kind: "assert"; name: string; body: Node; pos: Pos}

export type ScopeEntry = {sig: string; n: number; exactly: boolean; pos: Pos}
export type Scope = {default?: number; entries: ScopeEntry[]}

export type CommandDecl = {
	kind: "command"
	verb: "run" | "check"
	label?: string
	/** a pred (run) or assert (check) by name, or an inline body */
	target: {name: string; pos: Pos} | {body: Node}
	scope: Scope
	expect?: number
	pos: Pos
	/** set when a concept generated the command */
	from?: string
}

export type OpenDecl = {kind: "open"; path: string; args: string[]; alias?: string; pos: Pos}

/* ---- concepts ---- */

/** `name(a, b)`: an action occurrence in a principle; `_` matches anything */
export type ActionRef = {action: string; args: {name: string; pos: Pos}[]; pos: Pos}

export type Update = {field: string; op: ":=" | "+=" | "-="; value: Node; pos: Pos}

export type ActionDecl = {
	name: string
	params: Param[]
	when: Node[]
	updates: Update[]
	pos: Pos
}

/**
 * `after a(x), b(y) then F until c(x) or d(y)`: once the actions happen, on
 * consecutive steps, F holds in the next state, and with `until`, in every
 * state after it until one of the listed actions happens.
 */
export type Principle = {
	after: ActionRef[]
	then: Node
	until: ActionRef[]
	text: string
	pos: Pos
}

export type ConceptDecl = {
	kind: "concept"
	name: string
	params: {name: string; pos: Pos}[]
	purpose: string
	state: FieldDecl[]
	actions: ActionDecl[]
	principles: Principle[]
	invariants: {node: Node; text: string}[]
	pos: Pos
}

export type Paragraph =
	| SigDecl
	| PredDecl
	| FunDecl
	| FactDecl
	| AssertDecl
	| CommandDecl
	| OpenDecl
	| ConceptDecl
	| {kind: "module"; name: string; pos: Pos}

export type Module = {paragraphs: Paragraph[]}

export class AlloyError extends Error {
	constructor(
		message: string,
		public pos?: Pos,
	) {
		super(message)
	}
}
