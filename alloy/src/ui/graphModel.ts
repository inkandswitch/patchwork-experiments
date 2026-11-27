/**
 * What the graph view draws for an instance: atoms as nodes, binary
 * relations as edges, and sets as tags on the atoms in them.
 *
 * Projected over an ordered sig (a concept's states), one state is shown at
 * a time: that sig's atoms disappear, and each of its fields contributes
 * only the tuples that start at the state shown, with that first column
 * dropped. A state component `upvotes: Item -> User` becomes Item -> User
 * edges, and a set component becomes tags.
 */
import type {Instance} from "../engine/session"
import {labelsOf} from "../concept/trace"

export type GNode = {id: number; label: string; sig: string; group: number; tags: string[]}
export type GEdge = {from: number; to: number; label: string}
export type Graph = {nodes: GNode[]; edges: GEdge[]}

export type Projection = {sig: string; atom: number}

export function topSigs(inst: Instance): Map<string, string> {
	const parent = new Map(inst.sigs.map(s => [s.name, s.parent]))
	const top = new Map<string, string>()
	for (const s of inst.sigs) {
		let t = s.name
		while (parent.get(t)) t = parent.get(t)!
		top.set(s.name, t)
	}
	return top
}

export function graphOf(inst: Instance, proj: Projection | null, hidden: Set<string> = new Set()): Graph {
	const labels = labelsOf(inst)
	const name = (a: number) => labels.get(a) ?? `#${a}`
	const tops = topSigs(inst)
	const topOrder = [...new Set(inst.sigs.map(s => tops.get(s.name)!))]
	const projected = new Set(proj ? (inst.sigs.find(s => s.name === proj.sig)?.atoms ?? []) : [])
	const nodes = new Map<number, GNode>()
	for (const a of inst.atoms) {
		if (projected.has(a.id)) continue
		nodes.set(a.id, {id: a.id, label: a.label, sig: a.sig, group: topOrder.indexOf(tops.get(a.sig) ?? a.sig), tags: []})
	}
	const edges = new Map<string, GEdge>()
	const addEdge = (from: number, to: number, label: string) => {
		if (!nodes.has(from) || !nodes.has(to)) return
		const key = `${from}>${to}`
		const e = edges.get(key)
		if (e) e.label += `, ${label}`
		else edges.set(key, {from, to, label})
	}
	const tag = (a: number, t: string) => nodes.get(a)?.tags.push(t)

	// subset sigs tag their atoms
	for (const s of inst.sigs) if (s.subset && !hidden.has(s.name)) for (const a of s.atoms) tag(a, s.name)

	for (const f of inst.fields) {
		if (hidden.has(`${f.sig}.${f.name}`)) continue
		for (const t of f.tuples) {
			let rest = t
			if (proj && f.sig === proj.sig) {
				if (t[0] !== proj.atom) continue
				rest = t.slice(1)
			}
			if (rest.some(a => projected.has(a))) continue
			if (rest.length === 1) tag(rest[0], f.name)
			else if (rest.length === 2) addEdge(rest[0], rest[1], f.name)
			else addEdge(rest[0], rest[rest.length - 1], `${f.name}[${rest.slice(1, -1).map(name).join(", ")}]`)
		}
	}
	for (const k of inst.skolems) {
		for (const t of k.tuples) {
			if (t.length === 1) tag(t[0], k.name)
			else if (t.length === 2) addEdge(t[0], t[1], k.name)
		}
	}
	// an ordering not projected away shows as next edges
	for (const o of inst.orderings) {
		if (proj?.sig === o.sig) continue
		const present = o.atoms.filter(a => nodes.has(a))
		for (let i = 0; i + 1 < present.length; i++) addEdge(present[i], present[i + 1], "next")
	}
	return {nodes: [...nodes.values()], edges: [...edges.values()]}
}
