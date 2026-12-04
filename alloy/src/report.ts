/**
 * Running a model's commands and saying what happened, as text: what the
 * agent tool returns, and what a person would read in the view.
 */
import {AlloyError, type Pos} from "./lang/ast"
import {commandTitle, scopeText} from "./lang/resolve"
import {load, Session, type Outcome} from "./engine/session"
import {conceptView, instanceText} from "./concept/trace"

export function lineCol(src: string, offset: number): string {
	const before = src.slice(0, offset).split("\n")
	return `line ${before.length}, column ${before[before.length - 1].length + 1}`
}

export function verdict(o: Outcome): string {
	if (o.status === "unknown") return "gave up (the solver's budget ran out)"
	if (o.verb === "check") return o.status === "found" ? "COUNTEREXAMPLE found" : "no counterexample within scope"
	return o.status === "found" ? "instance found" : "no instance within scope"
}

export type ReportInput = {command?: string; evaluate?: string[]; maxConflicts?: number}

export function report(source: string, input: ReportInput = {}): {text: string; facts: object} {
	const {resolved, problem} = load(source)
	if (problem) {
		const where = problem.pos ? ` at ${lineCol(source, problem.pos.from)}` : ""
		throw new Error(`The model does not parse: ${problem.message}${where}. Fix the source and run again.`)
	}
	const r = resolved!
	const concepts = r.concepts.map(conceptView)
	const titles = r.commands.map(commandTitle)
	const maxConflicts = input.maxConflicts ?? 200_000
	const at = (pos?: Pos) => (pos ? ` (${lineCol(source, pos.from)})` : "")

	if (!input.command) {
		const lines = [`${r.commands.length} command${r.commands.length === 1 ? "" : "s"}:`]
		const facts: {command: string; status: string}[] = []
		r.commands.forEach((c, i) => {
			try {
				const o = new Session(r, i, {maxConflicts}).next()
				lines.push(`- ${titles[i]} ${scopeText(c)}: ${verdict(o)}${o.expectMismatch ? ` — ${o.expectMismatch}` : ""}`)
				facts.push({command: titles[i], status: o.status})
			} catch (e) {
				if (!(e instanceof AlloyError)) throw e
				lines.push(`- ${titles[i]}: error: ${e.message}${at(e.pos)}`)
				facts.push({command: titles[i], status: "error"})
			}
		})
		lines.push("", "Name a command to see its instance or counterexample.")
		return {text: lines.join("\n"), facts: {commands: facts}}
	}

	const i = titles.findIndex(t => t === input.command) >= 0 ? titles.findIndex(t => t === input.command) : titles.findIndex(t => t.endsWith(` ${input.command}`))
	if (i < 0) throw new Error(`No command named "${input.command}". The commands are: ${titles.join("; ")}`)
	let s: Session
	let o: Outcome
	try {
		s = new Session(r, i, {maxConflicts})
		o = s.next()
	} catch (e) {
		if (e instanceof AlloyError) throw new Error(`${titles[i]}: ${e.message}${at(e.pos)}`)
		throw e
	}
	const lines = [`${titles[i]} ${scopeText(r.commands[i])}: ${verdict(o)}${o.expectMismatch ? ` — ${o.expectMismatch}` : ""}`]
	if (o.instance) {
		lines.push("", instanceText(o.instance, concepts))
		for (const e of input.evaluate ?? []) {
			try {
				const v = s.evaluate(e)
				const shown = v.kind === "tuples" ? `{${v.tuples.map(t => t.join("->")).join(", ")}}` : String(v.value)
				lines.push(`${e}  ⟹  ${shown}`)
			} catch (err) {
				lines.push(`${e}  ⟹  error: ${(err as Error).message}`)
			}
		}
	}
	return {text: lines.join("\n"), facts: {command: titles[i], status: o.status}}
}
