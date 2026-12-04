import {
	AlloyError,
	type ActionDecl,
	type ActionRef,
	type BinOp,
	type CommandDecl,
	type ConceptDecl,
	type Decl,
	type FieldDecl,
	type Module,
	type Mult,
	type Node,
	type Paragraph,
	type Param,
	type Pos,
	type Principle,
	type Quant,
	type Scope,
	type SigDecl,
	type Update,
} from "./ast"
import {CONCEPT_SECTIONS, KEYWORDS, Lexer, PARAGRAPH_WORDS, type Token} from "./lexer"

const MULTS = new Set(["one", "lone", "some", "set"])
const QUANTS = new Set(["all", "some", "no", "lone", "one"])

export function parse(src: string): Module {
	return new Parser(src).module()
}

/** Parse a lone expression or formula, for the evaluator. */
export function parseExpression(src: string): Node {
	const p = new Parser(src)
	const e = p.expr()
	p.expectEof()
	return e
}

class Parser {
	private lex: Lexer
	private buf: Token[] = []
	private lastTo = 0
	/** inside a concept principle, where `can a(x)` is a formula */
	private inPrinciple = false

	constructor(private src: string) {
		this.lex = new Lexer(src)
	}

	/* ---- tokens ---- */

	peek(n = 0): Token {
		while (this.buf.length <= n) this.buf.push(this.lex.next())
		return this.buf[n]
	}
	take(): Token {
		const t = this.peek()
		this.buf.shift()
		this.lastTo = t.to
		return t
	}
	is(v: string, n = 0): boolean {
		const t = this.peek(n)
		return (t.t === "sym" || t.t === "id") && t.v === v
	}
	isId(n = 0): boolean {
		const t = this.peek(n)
		return t.t === "id" && !KEYWORDS.has(t.v)
	}
	accept(v: string): boolean {
		if (this.is(v)) {
			this.take()
			return true
		}
		return false
	}
	expect(v: string): Token {
		if (!this.is(v)) this.fail(`expected "${v}"`)
		return this.take()
	}
	ident(what = "a name"): {name: string; pos: Pos} {
		if (!this.isId()) this.fail(`expected ${what}`)
		const t = this.take()
		return {name: t.v, pos: {from: t.from, to: t.to}}
	}
	expectEof() {
		if (this.peek().t !== "eof") this.fail("expected the end")
	}
	fail(msg: string): never {
		const t = this.peek()
		const found = t.t === "eof" ? "the end" : `"${t.v}"`
		throw new AlloyError(`${msg}, found ${found}`, {from: t.from, to: Math.max(t.to, t.from + 1)})
	}
	span(from: number): Pos {
		return {from, to: this.lastTo}
	}
	/** take raw text from here up to the next line that starts with one of `words` */
	rawUntilLineStart(words: Set<string>): string {
		this.buf = []
		const start = this.lex.pos
		const re = /\n[ \t]*([A-Za-z_]+)/g
		re.lastIndex = start
		let end = this.src.length
		for (let m; (m = re.exec(this.src)); ) {
			if (words.has(m[1])) {
				end = m.index + 1
				break
			}
		}
		this.lex.pos = end
		this.lastTo = end
		return this.src.slice(start, end).trim()
	}

	/* ---- paragraphs ---- */

	module(): Module {
		const paragraphs: Paragraph[] = []
		while (this.peek().t !== "eof") paragraphs.push(this.paragraph())
		return {paragraphs}
	}

	paragraph(): Paragraph {
		const t = this.peek()
		const from = t.from
		if (this.is("module")) {
			this.take()
			const name = this.ident("a module name").name
			if (this.accept("[")) {
				while (!this.accept("]")) this.take()
			}
			return {kind: "module", name, pos: this.span(from)}
		}
		if (this.is("open")) return this.open()
		if (this.is("sig") || this.is("abstract") || ((this.is("one") || this.is("lone") || this.is("some")) && (this.is("sig", 1) || this.is("abstract", 1))))
			return this.sig()
		if (this.is("fact")) {
			this.take()
			const name = this.isId() ? this.take().v : undefined
			const body = this.block()
			return {kind: "fact", name, body, pos: this.span(from)}
		}
		if (this.is("pred")) return this.pred()
		if (this.is("fun")) return this.fun()
		if (this.is("assert")) {
			this.take()
			const name = this.ident("an assertion name").name
			const body = this.block()
			return {kind: "assert", name, body, pos: this.span(from)}
		}
		if (this.is("run") || this.is("check")) return this.command(from)
		if (this.isId() && this.is(":", 1) && (this.is("run", 2) || this.is("check", 2))) {
			const label = this.take().v
			this.take()
			return this.command(from, label)
		}
		if (this.is("concept")) return this.concept()
		this.fail("expected a paragraph (sig, fact, pred, fun, assert, run, check, concept)")
	}

	open(): Paragraph {
		const from = this.take().from
		const path = this.ident("a module path").name
		const args: string[] = []
		if (this.accept("[")) {
			do args.push(this.ident("a sig name").name)
			while (this.accept(","))
			this.expect("]")
		}
		const alias = this.accept("as") ? this.ident("an alias").name : undefined
		return {kind: "open", path, args, alias, pos: this.span(from)}
	}

	sig(): SigDecl {
		const from = this.peek().from
		let abstract = false
		let mult: SigDecl["mult"]
		for (;;) {
			if (this.accept("abstract")) abstract = true
			else if (this.is("one") || this.is("lone") || this.is("some")) mult = this.take().v as SigDecl["mult"]
			else break
		}
		this.expect("sig")
		const names = [this.ident("a sig name")]
		while (this.accept(",")) names.push(this.ident("a sig name"))
		let ext: string | undefined
		let inn: string[] | undefined
		if (this.accept("extends")) ext = this.ident("a sig name").name
		else if (this.accept("in")) {
			inn = [this.ident("a sig name").name]
			while (this.accept("+")) inn.push(this.ident("a sig name").name)
		}
		this.expect("{")
		const fields: FieldDecl[] = []
		while (!this.is("}")) {
			fields.push(this.fieldDecl())
			if (!this.accept(",")) break
		}
		this.expect("}")
		const fact = this.is("{") ? this.block() : undefined
		return {kind: "sig", names, abstract, mult, extends: ext, in: inn, fields, fact, pos: this.span(from)}
	}

	fieldDecl(): FieldDecl {
		const from = this.peek().from
		this.accept("var")
		this.accept("disj")
		const names = [this.ident("a field name")]
		while (this.accept(",")) names.push(this.ident("a field name"))
		this.expect(":")
		this.accept("disj")
		const mult = this.multWord()
		const type = this.expr()
		return {names, mult, type, pos: this.span(from)}
	}

	multWord(): Mult | undefined {
		// `some x: A` would be a quantifier, but a bound never starts with one
		if (MULTS.has(this.peek().v) && this.peek().t === "id") return this.take().v as Mult
		return undefined
	}

	params(): Param[] {
		const params: Param[] = []
		const close = this.accept("[") ? "]" : this.accept("(") ? ")" : null
		if (!close) return params
		while (!this.is(close)) {
			const from = this.peek().from
			this.accept("disj")
			const names = [this.ident("a parameter name")]
			while (this.accept(",")) names.push(this.ident("a parameter name"))
			this.expect(":")
			this.accept("disj")
			const mult = this.multWord()
			const type = this.expr()
			for (const n of names) params.push({name: n.name, mult, type, pos: this.span(from)})
			if (!this.accept(",")) break
		}
		this.expect(close)
		return params
	}

	/** `pred Sig.name`: a receiver becomes the first parameter, `this` */
	receiver(): Param[] {
		if (this.isId() && this.is(".", 1)) {
			const r = this.ident()
			this.take()
			return [{name: "this", type: {k: "name", name: r.name, pos: r.pos}, pos: r.pos}]
		}
		return []
	}

	pred(): Paragraph {
		const from = this.take().from
		const recv = this.receiver()
		const name = this.ident("a predicate name").name
		const params = [...recv, ...this.params()]
		const body = this.block()
		return {kind: "pred", name, params, body, pos: this.span(from)}
	}

	fun(): Paragraph {
		const from = this.take().from
		const recv = this.receiver()
		const name = this.ident("a function name").name
		const params = [...recv, ...this.params()]
		this.expect(":")
		const retMult = this.multWord()
		const ret = this.expr()
		this.expect("{")
		const body = this.expr()
		this.expect("}")
		return {kind: "fun", name, params, ret, retMult, body, pos: this.span(from)}
	}

	command(from: number, label?: string): CommandDecl {
		const verb = this.take().v as "run" | "check"
		let target: CommandDecl["target"]
		if (this.is("{")) target = {body: this.block()}
		else target = this.ident(verb === "run" ? "a predicate name" : "an assertion name")
		const scope = this.scope()
		let expect: number | undefined
		if (this.accept("expect")) expect = Number(this.expectNum())
		return {kind: "command", verb, label, target, scope, expect, pos: this.span(from)}
	}

	expectNum(): string {
		if (this.peek().t !== "num") this.fail("expected a number")
		return this.take().v
	}

	scope(): Scope {
		const scope: Scope = {entries: []}
		if (!this.accept("for")) return scope
		const entries = () => {
			do {
				const from = this.peek().from
				const exactly = this.accept("exactly")
				const n = Number(this.expectNum())
				const sig = this.peek().t === "id" ? this.take().v : this.fail("expected a sig name")
				scope.entries.push({sig, n, exactly, pos: this.span(from)})
			} while (this.accept(","))
		}
		const n1 = this.peek(1)
		if (this.peek().t === "num" && !(n1.t === "id" && !n1.nl && !KEYWORDS.has(n1.v))) {
			scope.default = Number(this.take().v)
			if (this.accept("but")) entries()
		} else entries()
		return scope
	}

	/* ---- concepts ---- */

	concept(): ConceptDecl {
		const from = this.take().from
		const name = this.ident("a concept name").name
		const params: {name: string; pos: Pos}[] = []
		if (this.accept("[")) {
			do params.push(this.ident("a type parameter"))
			while (this.accept(","))
			this.expect("]")
		}
		const c: ConceptDecl = {kind: "concept", name, params, purpose: "", state: [], actions: [], principles: [], invariants: [], pos: {from, to: from}}
		const ends = new Set([...PARAGRAPH_WORDS, ...CONCEPT_SECTIONS])
		const atSection = () => {
			const t = this.peek()
			return t.t === "eof" || (t.t === "id" && t.nl && ends.has(t.v))
		}
		const atParagraph = () => {
			const t = this.peek()
			return t.t === "eof" || (t.t === "id" && t.nl && (PARAGRAPH_WORDS.has(t.v) || (MULTS.has(t.v) && this.is("sig", 1))))
		}
		while (!atParagraph() || CONCEPT_SECTIONS.has(this.peek().v)) {
			const sec = this.peek()
			if (!(sec.t === "id" && CONCEPT_SECTIONS.has(sec.v))) this.fail("expected a concept section (purpose, state, actions, principle)")
			this.take()
			switch (sec.v) {
				case "purpose":
					c.purpose = this.rawUntilLineStart(ends)
					break
				case "state":
					while (!atSection()) {
						c.state.push(this.fieldDecl())
						this.accept(",")
					}
					break
				case "actions":
					while (!atSection()) c.actions.push(this.action())
					break
				case "principle":
				case "principles":
					while (!atSection()) c.principles.push(this.principle())
					break
				case "invariant":
				case "invariants":
					while (!atSection()) {
						const node = this.expr()
						c.invariants.push({node, text: this.src.slice(node.pos.from, node.pos.to)})
					}
					break
			}
		}
		c.pos = this.span(from)
		return c
	}

	action(): ActionDecl {
		const from = this.peek().from
		const name = this.ident("an action name").name
		if (!this.is("(")) this.fail(`expected "(" after the action name`)
		const params = this.params()
		const a: ActionDecl = {name, params, when: [], updates: [], pos: {from, to: from}}
		for (;;) {
			if (this.is("when")) {
				this.take()
				a.when.push(this.expr())
			} else if (this.isId() && (this.is(":=", 1) || this.is("+=", 1) || this.is("-=", 1))) {
				const ufrom = this.peek().from
				const field = this.take().v
				const op = this.take().v as Update["op"]
				const value = this.expr()
				a.updates.push({field, op, value, pos: this.span(ufrom)})
			} else break
		}
		a.pos = this.span(from)
		return a
	}

	actionRef(): ActionRef {
		const from = this.peek().from
		const action = this.ident("an action name").name
		this.expect("(")
		const args: {name: string; pos: Pos}[] = []
		while (!this.is(")")) {
			const t = this.peek()
			if (t.t !== "id") this.fail("expected an argument name")
			this.take()
			args.push({name: t.v, pos: {from: t.from, to: t.to}})
			if (!this.accept(",")) break
		}
		this.expect(")")
		return {action, args, pos: this.span(from)}
	}

	principle(): Principle {
		const from = this.peek().from
		if (!this.is("after")) this.fail(`expected "after"`)
		this.take()
		const after = [this.actionRef()]
		while (this.accept(",")) after.push(this.actionRef())
		if (!this.is("then")) this.fail(`expected "then"`)
		this.take()
		this.inPrinciple = true
		let then: Node
		try {
			then = this.expr()
		} finally {
			this.inPrinciple = false
		}
		const until: ActionRef[] = []
		if (this.is("until")) {
			this.take()
			until.push(this.actionRef())
			while (this.accept("or")) until.push(this.actionRef())
		}
		const pos = this.span(from)
		return {after, then, until, text: this.src.slice(pos.from, pos.to), pos}
	}

	/* ---- formulas and expressions, loosest first ---- */

	block(): Node {
		const from = this.expect("{").from
		const body: Node[] = []
		while (!this.is("}")) body.push(this.expr())
		this.take()
		return {k: "block", body, pos: this.span(from)}
	}

	expr(): Node {
		return this.or()
	}

	private bin(op: BinOp, l: Node, r: Node): Node {
		return {k: "bin", op, l, r, pos: {from: l.pos.from, to: r.pos.to}}
	}

	or(): Node {
		let l = this.iff()
		while (this.is("||") || this.is("or")) {
			this.take()
			l = this.bin("or", l, this.iff())
		}
		return l
	}

	iff(): Node {
		let l = this.implies()
		while (this.is("<=>") || this.is("iff")) {
			this.take()
			l = this.bin("iff", l, this.implies())
		}
		return l
	}

	implies(): Node {
		const l = this.and()
		if (this.is("=>") || this.is("implies")) {
			this.take()
			const t = this.implies()
			if (this.accept("else")) {
				const e = this.implies()
				return {k: "ite", c: l, t, e, pos: {from: l.pos.from, to: e.pos.to}}
			}
			return this.bin("implies", l, t)
		}
		return l
	}

	and(): Node {
		let l = this.not()
		while (this.is("&&") || this.is("and")) {
			this.take()
			l = this.bin("and", l, this.not())
		}
		return l
	}

	not(): Node {
		const t = this.peek()
		if ((this.is("!") || this.is("not")) && !this.isCompareOp(1)) {
			this.take()
			const e = this.not()
			return {k: "un", op: "not", e, pos: {from: t.from, to: e.pos.to}}
		}
		return this.compare()
	}

	isCompareOp(n = 0): boolean {
		return ["in", "=", "!=", "<", ">", "=<", ">="].some(v => this.is(v, n))
	}

	compare(): Node {
		const l = this.multExpr()
		let neg = false
		if ((this.is("!") || this.is("not")) && this.isCompareOp(1)) {
			this.take()
			neg = true
		}
		if (!this.isCompareOp()) {
			if (neg) this.fail("expected a comparison")
			return l
		}
		let op = this.take().v as BinOp
		const r = this.multExpr()
		if (neg) {
			if (op === "in") op = "!in"
			else if (op === "=") op = "!="
			else {
				const inner = this.bin(op, l, r)
				return {k: "un", op: "not", e: inner, pos: inner.pos}
			}
		}
		return this.bin(op, l, r)
	}

	/** a quantifier: `all x: e | f`, `some disj a, b: e { f }` */
	isQuantStart(): boolean {
		const t = this.peek()
		if (t.t !== "id" || !QUANTS.has(t.v)) return false
		if (t.v === "all") return true
		if (this.is("disj", 1)) return true
		return this.isId(1) && (this.is(":", 2) || this.is(",", 2))
	}

	decls(): Decl[] {
		const decls: Decl[] = []
		do {
			const from = this.peek().from
			let disj = this.accept("disj")
			const names = [this.ident()]
			while (this.accept(",")) names.push(this.ident())
			this.expect(":")
			if (this.accept("disj")) disj = true
			const mult = this.multWord()
			const bound = this.union()
			decls.push({names, disj, mult, bound, pos: this.span(from)})
		} while (this.accept(","))
		return decls
	}

	quantBody(): Node {
		if (this.is("{")) return this.block()
		this.expect("|")
		return this.expr()
	}

	multExpr(): Node {
		const t = this.peek()
		if (this.isQuantStart()) {
			const q = this.take().v as Quant
			const decls = this.decls()
			const body = this.quantBody()
			return {k: "quant", q, decls, body, pos: this.span(t.from)}
		}
		if (this.is("let")) {
			this.take()
			const binds: {name: string; value: Node; pos: Pos}[] = []
			do {
				const n = this.ident()
				this.expect("=")
				const value = this.expr()
				binds.push({name: n.name, value, pos: n.pos})
			} while (this.accept(","))
			const body = this.quantBody()
			return {k: "let", binds, body, pos: this.span(t.from)}
		}
		if (t.t === "id" && (t.v === "no" || t.v === "some" || t.v === "lone" || t.v === "one" || t.v === "set")) {
			this.take()
			const e = this.union()
			if (t.v === "set") return e
			return {k: "mult", q: t.v as Quant, e, pos: {from: t.from, to: e.pos.to}}
		}
		return this.union()
	}

	union(): Node {
		let l = this.card()
		while ((this.is("+") || this.is("-")) && !this.is("=", 1)) {
			const op = this.take().v as BinOp
			l = this.bin(op, l, this.card())
		}
		return l
	}

	card(): Node {
		const t = this.peek()
		if (this.is("#")) {
			this.take()
			const e = this.override()
			return {k: "un", op: "#", e, pos: {from: t.from, to: e.pos.to}}
		}
		return this.override()
	}

	override(): Node {
		let l = this.intersect()
		while (this.accept("++")) l = this.bin("++", l, this.intersect())
		return l
	}

	intersect(): Node {
		let l = this.arrow()
		while (this.accept("&")) l = this.bin("&", l, this.arrow())
		return l
	}

	arrow(): Node {
		let l = this.domRestrict()
		for (;;) {
			let lm: Mult | undefined
			if (this.is("->")) {
				// plain arrow
			} else if (this.peek().t === "id" && MULTS.has(this.peek().v) && this.is("->", 1)) {
				lm = this.take().v as Mult
			} else break
			this.expect("->")
			const rm = this.peek().t === "id" && MULTS.has(this.peek().v) ? (this.take().v as Mult) : undefined
			const r = this.domRestrict()
			l = {k: "bin", op: "->", l, r, lm, rm, pos: {from: l.pos.from, to: r.pos.to}}
		}
		return l
	}

	domRestrict(): Node {
		let l = this.rangeRestrict()
		while (this.accept("<:")) l = this.bin("<:", l, this.rangeRestrict())
		return l
	}

	rangeRestrict(): Node {
		let l = this.join()
		while (this.accept(":>")) l = this.bin(":>", l, this.join())
		return l
	}

	/** `.` and `[]`, left to right: `a.b[c]` is `(a.b)[c]` */
	join(): Node {
		let l = this.unary()
		for (;;) {
			if (this.is(".") ) {
				this.take()
				l = this.bin(".", l, this.unary())
			} else if (this.is("[") && !this.peek().nl) {
				this.take()
				const args: Node[] = []
				while (!this.is("]")) {
					args.push(this.expr())
					if (!this.accept(",")) break
				}
				this.expect("]")
				l = {k: "box", e: l, args, pos: this.span(l.pos.from)}
			} else return l
		}
	}

	unary(): Node {
		const t = this.peek()
		if (this.is("~") || this.is("^") || this.is("*")) {
			this.take()
			const e = this.unary()
			return {k: "un", op: t.v as "~" | "^" | "*", e, pos: {from: t.from, to: e.pos.to}}
		}
		return this.primary()
	}

	primary(): Node {
		const t = this.peek()
		const pos = {from: t.from, to: t.to}
		if (t.t === "num") {
			this.take()
			return {k: "int", v: Number(t.v), pos}
		}
		if (this.is("(")) {
			this.take()
			const e = this.expr()
			this.expect(")")
			return e
		}
		if (this.is("{")) {
			// a comprehension {x: A | f}, or a block of formulas
			let i = 1
			while (this.isId(i) && this.is(",", i + 1)) i += 2
			if (this.isId(i) && this.is(":", i + 1)) {
				this.take()
				const decls = this.decls()
				this.expect("|")
				const body = this.expr()
				this.expect("}")
				return {k: "comp", decls, body, pos: this.span(t.from)}
			}
			return this.block()
		}
		if (this.is("@")) {
			this.take()
			const n = this.ident("a field name")
			return {k: "raw", name: n.name, pos: this.span(t.from)}
		}
		if (t.t === "id") {
			if (t.v === "this") return this.take(), {k: "this", pos}
			if (t.v === "none" || t.v === "univ" || t.v === "iden") return this.take(), {k: "const", v: t.v, pos}
			if (this.inPrinciple && t.v === "can" && this.isId(1) && this.is("(", 2)) {
				this.take()
				const ref = this.actionRef()
				return {k: "can", ref, pos: this.span(t.from)}
			}
			if (!KEYWORDS.has(t.v)) {
				this.take()
				return {k: "name", name: t.v, pos}
			}
		}
		this.fail("expected an expression")
	}
}
