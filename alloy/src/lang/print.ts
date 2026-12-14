/** Alloy text from a syntax tree: how a concept's elaboration is shown. */

import type {CommandDecl, Decl, FieldDecl, Node, Paragraph, Param} from "./ast"
import {scopeText} from "./resolve"

const PREC: Record<string, number> = {
	or: 1, iff: 2, implies: 3, and: 4,
	in: 6, "!in": 6, "=": 6, "!=": 6, "<": 6, ">": 6, "=<": 6, ">=": 6,
	"+": 8, "-": 8, "++": 10, "&": 11, "->": 12, "<:": 13, ":>": 14, ".": 15,
}
const WORD: Record<string, string> = {or: "or", iff: "iff", implies: "implies", and: "and", "!in": "not in"}

function prec(n: Node): number {
	switch (n.k) {
		case "quant":
		case "let":
			return 0
		case "ite":
			return 3
		case "bin":
			return PREC[n.op]
		case "un":
			return n.op === "not" ? 5 : n.op === "#" ? 9 : 16
		case "mult":
			return 7
		case "box":
			return 15
		default:
			return 17
	}
}

export function printExpr(n: Node, ctx = 0, indent = ""): string {
	const s = raw(n, indent)
	return prec(n) < ctx ? `(${s})` : s
}

function decls(ds: Decl[], indent: string): string {
	return ds
		.map(d => `${d.disj ? "disj " : ""}${d.names.map(x => x.name).join(", ")}: ${d.mult && d.mult !== "one" ? d.mult + " " : ""}${printExpr(d.bound, 8, indent)}`)
		.join(", ")
}

function raw(n: Node, indent: string): string {
	const p = prec(n)
	switch (n.k) {
		case "name":
			return n.name
		case "raw":
			return `@${n.name}`
		case "this":
			return "this"
		case "const":
			return n.v
		case "int":
			return String(n.v)
		case "bin": {
			const op = WORD[n.op] ?? n.op
			if (n.op === "->") return `${printExpr(n.l, p, indent)} ${n.lm ? n.lm + " " : ""}->${n.rm ? " " + n.rm : ""} ${printExpr(n.r, p + 1, indent)}`
			if (n.op === ".") return `${printExpr(n.l, p, indent)}.${printExpr(n.r, p + 1, indent)}`
			if (n.op === "implies") return `${printExpr(n.l, p + 1, indent)} ${op} ${printExpr(n.r, p, indent)}`
			if (p === 6) return `${printExpr(n.l, p + 1, indent)} ${op} ${printExpr(n.r, p + 1, indent)}`
			return `${printExpr(n.l, p, indent)} ${op} ${printExpr(n.r, p + 1, indent)}`
		}
		case "un":
			if (n.op === "not") return `not ${printExpr(n.e, p, indent)}`
			return `${n.op}${printExpr(n.e, p, indent)}`
		case "mult":
			return `${n.q} ${printExpr(n.e, 8, indent)}`
		case "box":
			return `${printExpr(n.e, 15, indent)}[${n.args.map(a => printExpr(a, 0, indent)).join(", ")}]`
		case "quant": {
			const head = `${n.q} ${decls(n.decls, indent)}`
			if (n.body.k === "block") return `${head} ${printBlock(n.body, indent)}`
			return `${head} | ${printExpr(n.body, 0, indent)}`
		}
		case "comp":
			return `{${decls(n.decls, indent)} | ${printExpr(n.body, 0, indent)}}`
		case "ite":
			return `${printExpr(n.c, 4, indent)} implies ${printExpr(n.t, 4, indent)} else ${printExpr(n.e, 3, indent)}`
		case "let": {
			const head = `let ${n.binds.map(b => `${b.name} = ${printExpr(b.value, 0, indent)}`).join(", ")}`
			if (n.body.k === "block") return `${head} ${printBlock(n.body, indent)}`
			return `${head} | ${printExpr(n.body, 0, indent)}`
		}
		case "block":
			return printBlock(n, indent)
		case "can":
			return `can ${n.ref.action}(${n.ref.args.map(a => a.name).join(", ")})`
	}
}

/** a block on its own lines, one formula a line; a disjunction of blocks one alternative a line */
export function printBlock(n: Node & {k: "block"}, indent: string): string {
	if (n.body.length === 0) return "{}"
	const inner = indent + "  "
	return `{\n${n.body.map(f => inner + formulaLine(f, inner)).join("\n")}\n${indent}}`
}

function formulaLine(f: Node, indent: string): string {
	// long disjunctions read better one alternative to a line
	if (f.k === "bin" && f.op === "or") {
		const alts: Node[] = []
		const flat = (x: Node): void => {
			if (x.k === "bin" && x.op === "or") {
				flat(x.l)
				flat(x.r)
			} else alts.push(x)
		}
		flat(f)
		if (alts.length > 2) return alts.map(a => printExpr(a, 2, indent)).join(`\n${indent}or `)
	}
	return printExpr(f, 0, indent)
}

function params(ps: Param[]): string {
	return ps.map(p => `${p.name}: ${p.mult && p.mult !== "one" ? p.mult + " " : ""}${printExpr(p.type, 8)}`).join(", ")
}

function field(f: FieldDecl): string {
	return `${f.names.map(n => n.name).join(", ")}: ${f.mult ? f.mult + " " : ""}${printExpr(f.type, 8, "  ")}`
}

export function printCommand(c: CommandDecl): string {
	const target = "name" in c.target ? c.target.name : printBlock(c.target.body as Node & {k: "block"}, "")
	const sc = scopeText(c)
	return `${c.label ? c.label + ": " : ""}${c.verb} ${target}${sc ? " " + sc : ""}${c.expect !== undefined ? ` expect ${c.expect}` : ""}`
}

export function printParagraph(p: Paragraph): string {
	switch (p.kind) {
		case "module":
			return `module ${p.name}`
		case "open":
			return `open ${p.path}[${p.args.join(", ")}]${p.alias ? " as " + p.alias : ""}`
		case "sig": {
			const head = `${p.abstract ? "abstract " : ""}${p.mult ? p.mult + " " : ""}sig ${p.names.map(n => n.name).join(", ")}${p.extends ? " extends " + p.extends : ""}${p.in ? " in " + p.in.join(" + ") : ""}`
			const body = p.fields.length ? ` {\n${p.fields.map(f => "  " + field(f)).join(",\n")}\n}` : " {}"
			return head + body + (p.fact ? " " + printBlock(p.fact as Node & {k: "block"}, "") : "")
		}
		case "pred":
			return `pred ${p.name}[${params(p.params)}] ${printBlock(asBlock(p.body), "")}`
		case "fun":
			return `fun ${p.name}[${params(p.params)}]: ${p.retMult ? p.retMult + " " : ""}${printExpr(p.ret, 8)} {\n  ${printExpr(p.body, 0, "  ")}\n}`
		case "fact":
			return `fact ${p.name ? p.name + " " : ""}${printBlock(asBlock(p.body), "")}`
		case "assert":
			return `assert ${p.name} ${printBlock(asBlock(p.body), "")}`
		case "command":
			return printCommand(p)
		case "concept":
			return `-- concept ${p.name}`
	}
}

function asBlock(n: Node): Node & {k: "block"} {
	return n.k === "block" ? n : {k: "block", body: [n], pos: n.pos}
}

/** Alloy wants its module line and opens before anything else */
export function printModule(ps: Paragraph[]): string {
	const head = ps.filter(p => p.kind === "module" || p.kind === "open")
	const rest = ps.filter(p => p.kind !== "module" && p.kind !== "open")
	const top = head.map(printParagraph).join("\n")
	return (top ? top + "\n\n" : "") + rest.map(printParagraph).join("\n\n") + "\n"
}
