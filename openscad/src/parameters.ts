// A model's own parameters: the top-level variables its source sets to plain
// values, read as OpenSCAD's Customizer reads them, so that a placement in a
// scene can set them without the source changing (scene/source.ts: they are
// the provider's params(doc), and the ones a placement changes reach the
// engine as -D definitions).
//
// The Customizer's rules, the part of them kept here:
// - a parameter is a top-level `name = value;` whose value is a number, true
//   or false, or a string without escapes. Anything computed isn't one, nor
//   is a name the source sets twice;
// - only before the first `{` (the first module or function with a body), so
//   `module __Customizer_Limit__() {}` ends them here as it does there;
// - a comment after it on its line says what it takes: `// [min:max]`,
//   `// [min:step:max]`, or choices, `// [a, b, c]`, each optionally
//   `value:Label`. One the value itself doesn't fit is not taken;
// - `/* [Hidden] */` hides what follows it, until the next `/* [Section] */`.
// Vectors, descriptions and section names are not read.
//
// Pure: no DOM. The tokens are the source map's (render/sourceMap.ts), whose
// gaps hold the comments.

import {tokenize} from "./render/sourceMap"

export type ParameterValue = number | boolean | string

export type Parameter = {
	/** the variable as written: "width", "$fn" */
	name: string
	/** what the source sets it to */
	value: ParameterValue
	/** a number's range, from `// [min:max]` or `// [min:step:max]` */
	min?: number
	max?: number
	/** a number's step: the range's, else the precision the source writes it to */
	step?: number
	/** the choices, from `// [a, b, c]`; `value` is one of them */
	options?: {value: number | string; label?: string}[]
}

/** A ParamSpec as the scene package reads it (its README, "Writing a provider"). */
export type ParamSpec = {
	key: string
	label: string
	kind: "number" | "boolean" | "enum" | "string"
	default: ParameterValue
	min?: number
	max?: number
	step?: number
	options?: {value: number | string; label?: string}[]
}

/** A parameter's key among a placement's params: apart from the provider's own (`unit`), whatever a model names its variables. */
export const PARAM_PREFIX = "var."

const NUMERIC = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const SECTION = /^\/\*\s*\[([^\]]*)\]\s*\*\/$/
const ANNOTATION = /^\/\/\s*\[(.*)\]\s*$/

/** The comments in a run of source between two tokens (only whitespace and comments are there), in order. */
function commentsIn(gap: string): string[] {
	const out: string[] = []
	let i = 0
	while (i < gap.length) {
		if (gap[i] === "/" && gap[i + 1] === "/") {
			const end = gap.indexOf("\n", i)
			const to = end === -1 ? gap.length : end
			out.push(gap.slice(i, to))
			i = to
		} else if (gap[i] === "/" && gap[i + 1] === "*") {
			const end = gap.indexOf("*/", i + 2)
			const to = end === -1 ? gap.length : end + 2
			out.push(gap.slice(i, to))
			i = to
		} else i++
	}
	return out
}

/** The step a number is written to: 1 for "40", 0.01 for "0.25"; none for an exponent. */
function precisionOf(text: string): number | undefined {
	const m = /^[+-]?\d*(?:\.(\d+))?$/.exec(text)
	if (!m) return undefined
	return m[1] ? Number(`1e-${m[1].length}`) : 1
}

/** `value` or `value:Label`, as one of a list of choices. */
function choice(item: string): {value: string; label?: string} {
	const at = item.indexOf(":")
	if (at === -1) return {value: item.trim()}
	const label = item.slice(at + 1).trim()
	return {value: item.slice(0, at).trim(), ...(label ? {label} : {})}
}

/** What a `// [...]` comment says a parameter takes, if its value fits it. */
function annotate(p: Parameter, inner: string): Parameter {
	if (typeof p.value === "boolean") return p
	if (typeof p.value === "number" && !inner.includes(",")) {
		const parts = inner.split(":").map(s => s.trim())
		if ((parts.length !== 2 && parts.length !== 3) || !parts.every(s => NUMERIC.test(s))) return p
		const nums = parts.map(Number)
		const min = nums[0]
		const max = nums[nums.length - 1]
		const step = nums.length === 3 ? nums[1] : p.step
		if (!(min <= p.value && p.value <= max) || (nums.length === 3 && !(nums[1] > 0))) return p
		return {...p, min, max, ...(step !== undefined ? {step} : {})}
	}
	const items = inner.split(",").map(choice)
	if (items.some(o => o.value === "")) return p
	if (typeof p.value === "number") {
		if (!items.every(o => NUMERIC.test(o.value))) return p
		const options = items.map(o => ({...o, value: Number(o.value)}))
		return options.some(o => o.value === p.value) ? {name: p.name, value: p.value, options} : p
	}
	// a string: (a lone number would be the Customizer's maximum length, which isn't read)
	if (items.length === 1 && NUMERIC.test(items[0].value) && !items[0].label) return p
	return items.some(o => o.value === p.value) ? {name: p.name, value: p.value, options: items} : p
}

/** The parameters a source declares, in its order (the header says which those are). */
export function parametersOf(source: string): Parameter[] {
	const toks = tokenize(source)
	const found: {param: Parameter; hidden: boolean}[] = []
	const count = new Map<string, number>()
	let hidden = false
	let k = 0
	while (k < toks.length) {
		// the comments before this statement: a section's says whether it is hidden
		for (const c of commentsIn(source.slice(k > 0 ? toks[k - 1].to : 0, toks[k].from))) {
			const section = SECTION.exec(c)
			if (section) hidden = section[1].trim().toLowerCase() === "hidden"
		}
		const tok = toks[k]
		if (tok.t === "p" && tok.v === "{") break
		// include <…> and use <…> end without a ";"
		if (tok.t === "id" && (tok.v === "include" || tok.v === "use") && toks[k + 1]?.t === "path") {
			k += 2
			continue
		}
		// name = value ;
		let end = -1
		if (tok.t === "id" && toks[k + 1]?.v === "=" && toks[k + 1].t === "p") {
			count.set(tok.v, (count.get(tok.v) ?? 0) + 1)
			let v = k + 2
			const sign = toks[v]?.t === "p" && (toks[v].v === "-" || toks[v].v === "+") && toks[v + 1]?.t === "num" ? toks[v++].v : ""
			const lit = toks[v]
			const semi = toks[v + 1]
			if (lit && semi?.t === "p" && semi.v === ";") {
				let param: Parameter | null = null
				if (lit.t === "num") {
					// (a sign is only ever read before a number)
					const step = precisionOf(lit.v)
					const value = Number(sign + lit.v)
					if (Number.isFinite(value)) param = {name: tok.v, value, ...(step !== undefined ? {step} : {})}
				} else if (lit.t === "id" && (lit.v === "true" || lit.v === "false")) param = {name: tok.v, value: lit.v === "true"}
				else if (lit.t === "str" && lit.v.length >= 2 && lit.v.endsWith('"') && !lit.v.includes("\\")) param = {name: tok.v, value: lit.v.slice(1, -1)}
				if (param) {
					// what the rest of its line says of it
					const rest = source.slice(semi.to, toks[v + 2]?.from ?? source.length)
					const line = rest.slice(0, rest.indexOf("\n") === -1 ? rest.length : rest.indexOf("\n"))
					const says = ANNOTATION.exec(line.trim())
					found.push({param: says ? annotate(param, says[1]) : param, hidden})
					end = v + 1
				}
			}
		}
		if (end === -1) {
			// not one: on to the end of the statement, a ";" outside parentheses and brackets, or the first "{"
			let depth = 0
			end = k
			for (; end < toks.length; end++) {
				const t = toks[end]
				if (t.t !== "p") continue
				if (t.v === "(" || t.v === "[") depth++
				else if (t.v === ")" || t.v === "]") depth = Math.max(0, depth - 1)
				else if (t.v === "{" || (depth === 0 && t.v === ";")) break
			}
			if (toks[end]?.v === "{") break
		}
		k = end + 1
	}
	return found.filter(f => !f.hidden && count.get(f.param.name) === 1).map(f => f.param)
}

const specOf = (p: Parameter): ParamSpec => {
	const base = {key: PARAM_PREFIX + p.name, label: p.name, default: p.value}
	if (typeof p.value === "boolean") return {...base, kind: "boolean"}
	if (p.options) return {...base, kind: "enum", options: p.options}
	if (typeof p.value === "string") return {...base, kind: "string"}
	return {...base, kind: "number", ...(p.min !== undefined ? {min: p.min} : {}), ...(p.max !== undefined ? {max: p.max} : {}), ...(p.step !== undefined ? {step: p.step} : {})}
}

// read often for the same source (the scene asks again whenever it looks at a placement)
const lastSpecs = new Map<string, ParamSpec[]>()

/** A source's parameters as ParamSpecs, their defaults what the source sets. */
export function parameterSpecs(source: string): ParamSpec[] {
	let specs = lastSpecs.get(source)
	if (!specs) {
		specs = parametersOf(source).map(specOf)
		lastSpecs.set(source, specs)
		while (lastSpecs.size > 8) lastSpecs.delete(lastSpecs.keys().next().value as string)
	}
	return specs
}

/** A string as OpenSCAD source: quotes and backslashes escaped, line breaks and tabs written out, other control characters dropped. */
function quoted(text: string): string {
	const body = text
		.replace(/[\\"]/g, "\\$&")
		.replace(/\n/g, "\\n")
		.replace(/\r/g, "\\r")
		.replace(/\t/g, "\\t")
		.replace(/[\x00-\x1f\x7f]/g, "")
	return `"${body}"`
}

/**
 * A stored value as one of a parameter's own kind, held to it the way the
 * scene holds a param to its ParamSpec (its shared/params.js): a number into
 * its range, a choice by its text. Null when it isn't one, which leaves the
 * source's own. The scene hands build() values already so held; a caller that
 * reads a placement's params as they are stored (scene/editTool.tsx) gets the
 * same answer.
 */
function held(p: Parameter, raw: unknown): ParameterValue | null {
	if (p.options) return p.options.find(o => String(o.value) === String(raw))?.value ?? null
	if (typeof p.value === "boolean") return !!raw
	if (typeof p.value === "string") return String(raw ?? "")
	const n = Number(raw)
	if (raw === null || raw === "" || !Number.isFinite(n)) return null
	return Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, n))
}

/**
 * The definitions (`name=value`, each one a -D of the engine's) for the
 * parameters a placement's params set to something other than the source
 * does. None when nothing is changed, so an unchanged placement renders the
 * source exactly as the editor does. Every name is one of the source's own
 * parameters and every value is written out from a value of that
 * parameter's kind, so nothing in `params` reaches the engine as text.
 */
export function definesFor(source: string, params: Record<string, unknown> | null | undefined): string[] {
	const out: string[] = []
	for (const p of parametersOf(source)) {
		const raw = params?.[PARAM_PREFIX + p.name]
		if (raw === undefined) continue
		const value = held(p, raw)
		if (value === null || value === p.value) continue
		out.push(`${p.name}=${typeof value === "string" ? quoted(value) : String(value)}`)
	}
	return out
}
