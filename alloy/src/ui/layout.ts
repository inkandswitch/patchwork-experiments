/**
 * A small deterministic force layout (Fruchterman–Reingold) for instance
 * graphs: atoms repel, edges pull, a weak pull to the centre keeps
 * separate components together. Same input, same picture, so stepping
 * through a trace does not shuffle the atoms.
 */

export type Point = {x: number; y: number}

export function forceLayout(ids: number[], groups: Map<number, number>, edges: [number, number][], size = 360): Map<number, Point> {
	const n = ids.length
	const pos = new Map<number, Point>()
	if (n === 0) return pos
	// start on a circle, atoms of a sig together
	const order = [...ids].sort((a, b) => (groups.get(a) ?? 0) - (groups.get(b) ?? 0) || a - b)
	order.forEach((id, i) => {
		const a = (2 * Math.PI * i) / n
		pos.set(id, {x: Math.cos(a) * size * 0.4, y: Math.sin(a) * size * 0.4})
	})
	if (n === 1) {
		pos.set(ids[0], {x: 0, y: 0})
		return pos
	}
	const k = Math.min(110, Math.sqrt((size * size) / n) * 0.6)
	let temp = size / 8
	const iterations = 300
	for (let it = 0; it < iterations; it++) {
		const disp = new Map<number, Point>(ids.map(id => [id, {x: 0, y: 0}]))
		for (let i = 0; i < n; i++) {
			for (let j = i + 1; j < n; j++) {
				const a = pos.get(order[i])!
				const b = pos.get(order[j])!
				let dx = a.x - b.x
				let dy = a.y - b.y
				let d = Math.hypot(dx, dy)
				if (d < 0.01) {
					dx = 0.01 * (i - j)
					dy = 0.01
					d = Math.hypot(dx, dy)
				}
				const f = (k * k) / d
				const da = disp.get(order[i])!
				const db = disp.get(order[j])!
				da.x += (dx / d) * f
				da.y += (dy / d) * f
				db.x -= (dx / d) * f
				db.y -= (dy / d) * f
			}
		}
		for (const [u, w] of edges) {
			if (u === w) continue
			const a = pos.get(u)
			const b = pos.get(w)
			if (!a || !b) continue
			const dx = a.x - b.x
			const dy = a.y - b.y
			const d = Math.max(0.01, Math.hypot(dx, dy))
			const f = (d * d) / k
			const da = disp.get(u)!
			const db = disp.get(w)!
			da.x -= (dx / d) * f
			da.y -= (dy / d) * f
			db.x += (dx / d) * f
			db.y += (dy / d) * f
		}
		for (const id of ids) {
			const p = pos.get(id)!
			const dsp = disp.get(id)!
			// strong enough that a lone atom settles about 1.4k from the centre
			dsp.x -= p.x * 0.5
			dsp.y -= p.y * 0.5
			const len = Math.max(0.01, Math.hypot(dsp.x, dsp.y))
			p.x += (dsp.x / len) * Math.min(len, temp)
			p.y += (dsp.y / len) * Math.min(len, temp)
		}
		temp = Math.max(0.5, temp * 0.98)
	}
	return pos
}
