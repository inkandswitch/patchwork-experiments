import type {Instance} from "../engine/session"
import type {ConceptInfo} from "./elaborate"

/** what a trace view needs of a concept; plain data */
export type ConceptView = {
	name: string
	purpose: string
	stateSig: string
	fields: string[]
	actions: {name: string; event: {field: string} | {sig: string}}[]
	principles: {text: string; assert: string}[]
	invariants: {text: string; assert: string}[]
}

export function conceptView(c: ConceptInfo): ConceptView {
	return {
		name: c.name,
		purpose: c.purpose,
		stateSig: c.stateSig,
		fields: c.fields,
		actions: c.actions.map(a => ({name: a.name, event: a.event})),
		principles: c.principles,
		invariants: c.invariants,
	}
}

export type TraceStep = {
	state: number
	label: string
	/** each state component's value in this state, as tuples of atom labels */
	values: {field: string; tuples: string[][]}[]
	/** the action that takes this state to the next, if any */
	event?: string
}

export function labelsOf(inst: Instance): Map<number, string> {
	return new Map(inst.atoms.map(a => [a.id, a.label]))
}

export function traceOf(inst: Instance, cv: ConceptView): TraceStep[] {
	const order = inst.orderings.find(o => o.sig === cv.stateSig)
	if (!order) return []
	const labels = labelsOf(inst)
	const name = (a: number) => labels.get(a) ?? `#${a}`
	const fieldOf = (f: string) => inst.fields.find(x => x.sig === cv.stateSig && x.name === f)
	return order.atoms.map(s => {
		const values = cv.fields.map(f => ({
			field: f,
			tuples: (fieldOf(f)?.tuples ?? []).filter(t => t[0] === s).map(t => t.slice(1).map(name)),
		}))
		let event: string | undefined
		for (const a of cv.actions) {
			if ("field" in a.event) {
				const fired = (fieldOf(a.event.field)?.tuples ?? []).filter(t => t[0] === s)
				if (fired.length) event = `${a.name}(${fired[0].slice(1).map(name).join(", ")})`
			} else {
				const sig = a.event.sig
				if (inst.sigs.find(x => x.name === sig)?.atoms.includes(s)) event = `${a.name}()`
			}
		}
		return {state: s, label: name(s), values, event}
	})
}

/** sets and relations written out, as in Alloy's text view */
function setText(tuples: string[][]): string {
	return `{${tuples.map(t => t.join("->")).join(", ")}}`
}

/**
 * An instance as text: each sig, each field, each run parameter, and each
 * concept's trace step by step. What the agent tool returns, and the view's
 * Text tab.
 */
export function instanceText(inst: Instance, concepts: ConceptView[] = []): string {
	const labels = labelsOf(inst)
	const name = (a: number) => labels.get(a) ?? `#${a}`
	const lines: string[] = []
	const stateSigs = new Set(concepts.map(c => c.stateSig))
	const eventFields = new Set(concepts.flatMap(c => c.actions.flatMap(a => ("field" in a.event ? [`${c.stateSig}.${a.event.field}`] : []))))
	const eventSigs = new Set(concepts.flatMap(c => c.actions.flatMap(a => ("sig" in a.event ? [a.event.sig] : []))))
	for (const s of inst.sigs) {
		if (stateSigs.has(s.name) || eventSigs.has(s.name)) continue
		if (s.abstract && !s.atoms.length) continue
		lines.push(`${s.name} = ${setText(s.atoms.map(a => [name(a)]))}`)
	}
	for (const f of inst.fields) {
		if (stateSigs.has(f.sig) || eventFields.has(`${f.sig}.${f.name}`)) continue
		lines.push(`${f.sig}.${f.name} = ${setText(f.tuples.map(t => t.map(name)))}`)
	}
	for (const k of inst.skolems) lines.push(`${k.name} = ${setText(k.tuples.map(t => t.map(name)))}`)
	for (const c of concepts) {
		const steps = traceOf(inst, c)
		if (!steps.length) continue
		lines.push("", `${c.name} trace:`)
		steps.forEach((st, i) => {
			const vals = st.values.map(v => `${v.field} = ${setText(v.tuples)}`).join(", ")
			lines.push(`  ${i}: ${vals || "(no state)"}`)
			if (st.event) lines.push(`     ${st.event}`)
		})
	}
	return lines.join("\n")
}
