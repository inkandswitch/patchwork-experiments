import {HighlightStyle, StreamLanguage, syntaxHighlighting} from "@codemirror/language"
import {tags as t} from "@lezer/highlight"

const KEYWORDS = new Set([
	"abstract", "all", "and", "as", "assert", "but", "check", "disj", "else", "exactly", "expect", "extends",
	"fact", "for", "fun", "iff", "implies", "in", "let", "lone", "module", "no", "not", "one", "open", "or",
	"pred", "run", "set", "sig", "some",
])
const CONSTANTS = new Set(["none", "univ", "iden", "this"])
const CONCEPT = new Set(["concept", "purpose", "state", "actions", "principle", "principles", "invariant", "invariants", "when", "after", "then", "until", "can"])

type State = {inPurpose: boolean}

/** Alloy and concept syntax, token by token; the parser does the real work */
export const alloyLanguage = StreamLanguage.define<State>({
	name: "alloy",
	startState: () => ({inPurpose: false}),
	token(stream, state) {
		if (stream.sol() && state.inPurpose && stream.match(/^\s*(state|actions|principles?|invariants?)\b/, false)) state.inPurpose = false
		if (state.inPurpose) {
			stream.skipToEnd()
			return "string"
		}
		if (stream.eatSpace()) return null
		if (stream.match("//") || stream.match("--")) {
			stream.skipToEnd()
			return "comment"
		}
		if (stream.match("/*")) {
			while (!stream.eol()) {
				if (stream.match("*/")) break
				stream.next()
			}
			return "comment"
		}
		if (stream.match(/^[0-9]+/)) return "number"
		const word = stream.match(/^[A-Za-z_][A-Za-z0-9_'"$]*(\/[A-Za-z_][A-Za-z0-9_'"$]*)*/) as RegExpMatchArray | null
		if (word) {
			const w = word[0]
			if (w === "purpose") {
				state.inPurpose = true
				return "keyword"
			}
			if (KEYWORDS.has(w)) return "keyword"
			if (CONCEPT.has(w)) return "keyword"
			if (CONSTANTS.has(w)) return "atom"
			return stream.match(/^\s*[[(]/, false) ? "function" : "variableName"
		}
		if (stream.match(/^(<=>|=>|->|<:|:>|\+\+|&&|\|\||!=|=<|>=|:=|\+=|-=|[-+&.~^*#=<>!|])/)) return "operator"
		stream.next()
		return "punctuation"
	},
	languageData: {commentTokens: {line: "--", block: {open: "/*", close: "*/"}}},
})

const v = (name: string, fallback: string) => `var(--syntax-${name}, ${fallback})`

export const alloyHighlighting = syntaxHighlighting(
	HighlightStyle.define([
		{tag: t.keyword, color: v("keyword", "#a626a4"), fontWeight: "600"},
		{tag: t.comment, color: v("comment", "#8a8f98"), fontStyle: "italic"},
		{tag: t.string, color: v("string", "#50a14f"), fontStyle: "italic"},
		{tag: t.number, color: v("number", "#986801")},
		{tag: t.atom, color: v("atom", "#0184bc")},
		{tag: t.operator, color: v("operator", "inherit")},
		{tag: t.function(t.variableName), color: v("function--variable-name", "#4078f2")},
		{tag: t.variableName, color: v("variable-name", "inherit")},
	]),
)
