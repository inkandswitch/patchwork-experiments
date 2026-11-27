import {AlloyError} from "./ast"

export type Token = {
	t: "id" | "num" | "sym" | "eof"
	v: string
	from: number
	to: number
	/** a line break comes between this token and the one before it */
	nl: boolean
}

const SYMBOLS = [
	"<=>", "=>", "=<", ">=", "->", "<:", ":>", "++", "&&", "||", "!=", ":=", "+=", "-=",
	"{", "}", "[", "]", "(", ")", ",", ":", "|", ".", "~", "^", "*", "#", "+", "-", "&", "=", "<", ">", "!", "@",
]

const isIdStart = (c: string) => /[A-Za-z_]/.test(c)
const isIdChar = (c: string) => /[A-Za-z0-9_'"$]/.test(c)

/** Reads tokens one at a time, so a parser can stop and take raw text (a concept's purpose). */
export class Lexer {
	pos = 0
	constructor(readonly src: string) {}

	/** skip spaces and comments; true when a line break was crossed */
	private skip(): boolean {
		const s = this.src
		let nl = this.pos === 0
		while (this.pos < s.length) {
			const c = s[this.pos]
			if (c === "\n") {
				nl = true
				this.pos++
			} else if (c === " " || c === "\t" || c === "\r") this.pos++
			else if (s.startsWith("//", this.pos) || s.startsWith("--", this.pos)) {
				while (this.pos < s.length && s[this.pos] !== "\n") this.pos++
			} else if (s.startsWith("/*", this.pos)) {
				const end = s.indexOf("*/", this.pos + 2)
				if (end < 0) throw new AlloyError("unterminated comment", {from: this.pos, to: s.length})
				if (s.slice(this.pos, end).includes("\n")) nl = true
				this.pos = end + 2
			} else break
		}
		return nl
	}

	next(): Token {
		const nl = this.skip()
		const s = this.src
		const from = this.pos
		if (from >= s.length) return {t: "eof", v: "", from, to: from, nl: true}
		const c = s[from]
		if (isIdStart(c)) {
			let i = from + 1
			for (;;) {
				while (i < s.length && isIdChar(s[i])) i++
				// util/ordering, Ord/first: a qualified name
				if (s[i] === "/" && i + 1 < s.length && isIdStart(s[i + 1])) {
					i++
					continue
				}
				break
			}
			this.pos = i
			return {t: "id", v: s.slice(from, i), from, to: i, nl}
		}
		if (/[0-9]/.test(c)) {
			let i = from
			while (i < s.length && /[0-9]/.test(s[i])) i++
			this.pos = i
			return {t: "num", v: s.slice(from, i), from, to: i, nl}
		}
		for (const sym of SYMBOLS) {
			if (s.startsWith(sym, from)) {
				this.pos = from + sym.length
				return {t: "sym", v: sym, from, to: this.pos, nl}
			}
		}
		throw new AlloyError(`unexpected character ${JSON.stringify(c)}`, {from, to: from + 1})
	}
}

export const KEYWORDS = new Set([
	"abstract", "all", "and", "as", "assert", "but", "check", "disj", "else", "exactly", "expect",
	"extends", "fact", "for", "fun", "iden", "iff", "implies", "in", "let", "lone", "module", "no",
	"none", "not", "one", "open", "or", "pred", "run", "set", "sig", "some", "this", "univ",
])

/** words that start a paragraph: where a concept, or a run of formulas, ends */
export const PARAGRAPH_WORDS = new Set([
	"module", "open", "abstract", "sig", "fact", "pred", "fun", "assert", "run", "check", "concept",
])

/** the sections of a concept; contextual, so `state` still works as a name elsewhere */
export const CONCEPT_SECTIONS = new Set(["purpose", "state", "actions", "principle", "principles", "invariant", "invariants"])
