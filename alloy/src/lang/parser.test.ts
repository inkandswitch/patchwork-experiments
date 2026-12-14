import {describe, expect, it} from "vitest"
import {parse, parseExpression} from "./parser"
import {printExpr} from "./print"
import {AlloyError} from "./ast"

/** parse, then print: the shape the parser gave an expression, with only the parentheses it needs */
const shape = (src: string) => printExpr(parseExpression(src))

describe("precedence, as Alloy's reference gives it", () => {
	it("binds join tighter than box, box than arrow, arrow than intersection, and so on down", () => {
		const cases: [string, string][] = [
			["a.b[c]", "a.b[c]"],
			["(a.b)[c]", "a.b[c]"],
			["a.(b[c])", "a.(b[c])"],
			["a + b & c", "a + b & c"],
			["(a + b) & c", "(a + b) & c"],
			["a -> b & c", "a -> b & c"],
			["a & b -> c", "a & b -> c"],
			["#a + #b", "#a + #b"],
			["#(a + b)", "#(a + b)"],
			["~a.b", "~a.b"],
			["~(a.b)", "~(a.b)"],
			["a in b and c in d", "a in b and c in d"],
			["not a in b", "not a in b"],
			["a not in b", "a not in b"],
			["a !in b", "a not in b"],
			["a => b => c", "a implies b implies c"],
			["(a => b) => c", "(a implies b) implies c"],
			["a or b and c", "a or b and c"],
			["(a or b) and c", "(a or b) and c"],
			["a => b else c", "a implies b else c"],
			["some a.b", "some a.b"],
			["all x: A | x in B or x in C", "all x: A | x in B or x in C"],
			["a ++ b <: c", "a ++ b <: c"],
			["A lone -> one B", "A lone -> one B"],
		]
		for (const [src, want] of cases) expect([src, shape(src)]).toEqual([src, want])
	})
})

describe("paragraphs", () => {
	it("reads sigs, fields, facts, preds, funs, asserts and commands", () => {
		const m = parse(`
			module m
			open util/ordering[S] as O
			abstract sig A { f: lone B, g: B -> set B } { some f }
			one sig B extends A {}
			sig S in A + B {}
			fact named { all a: A | a in A }
			pred A.p[x: A] { x in this.f }
			fun q[x: A]: set B { x.f }
			assert ok { all a: A | lone a.f }
			label: run p for 3 but exactly 2 A, 1 B expect 1
			check ok for 4
			run { some A }
		`)
		expect(m.paragraphs.map(p => p.kind)).toEqual(["module", "open", "sig", "sig", "sig", "fact", "pred", "fun", "assert", "command", "command", "command"])
		const label = m.paragraphs[9]
		expect(label.kind === "command" && label.label).toBe("label")
		expect(label.kind === "command" && label.scope).toMatchObject({default: 3, entries: [{sig: "A", n: 2, exactly: true}, {sig: "B", n: 1, exactly: false}]})
	})

	it("does not take the next line's paragraph for a scope", () => {
		const m = parse("run {} for 3\nconcept C [T]\nstate\n  s: set T\n")
		expect(m.paragraphs.map(p => p.kind)).toEqual(["command", "concept"])
	})

	it("keeps a concept's purpose as written, with any punctuation", () => {
		const m = parse("concept C [T]\npurpose\n  it's free text: (anything) -> goes\nstate\n  s: set T\n")
		const c = m.paragraphs[0]
		expect(c.kind === "concept" && c.purpose).toBe("it's free text: (anything) -> goes")
	})

	it("points at the token where it stops", () => {
		try {
			parse("sig A {\n  f: B ->\n}")
			expect.unreachable()
		} catch (e) {
			expect(e).toBeInstanceOf(AlloyError)
			expect((e as AlloyError).pos!.from).toBe("sig A {\n  f: B ->\n".length)
		}
	})
})
