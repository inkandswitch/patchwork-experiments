import {createMemo, createSignal, For, onCleanup, onMount, Show} from "solid-js"
import type {Instance} from "../engine/session"
import {forceLayout, type Point} from "./layout"
import {graphOf, type GEdge, type GNode, type Projection} from "./graphModel"

const HUES = [210, 25, 140, 280, 350, 50, 180, 100, 320, 240]

function nodeSize(n: GNode) {
	const w = Math.max(n.label.length, ...n.tags.map(t => t.length - 2), 4) * 7 + 18
	return {w, h: n.tags.length ? 32 + 12 * Math.min(n.tags.length, 3) : 30}
}

/** where the segment from a's centre toward b leaves a's box */
function clip(a: Point, b: Point, w: number, h: number): Point {
	const dx = b.x - a.x
	const dy = b.y - a.y
	if (!dx && !dy) return a
	const s = Math.min(Math.abs(w / 2 / (dx || 1e-9)), Math.abs(h / 2 / (dy || 1e-9)))
	return {x: a.x + dx * Math.min(s, 1), y: a.y + dy * Math.min(s, 1)}
}

export function InstanceGraph(props: {instance: Instance; projection: Projection | null; layoutProjections: (Projection | null)[]; hidden: Set<string>}) {
	const graph = createMemo(() => graphOf(props.instance, props.projection, props.hidden))
	// one layout for every step of the trace, so atoms stay put while stepping
	const base = createMemo(() => {
		const all = props.layoutProjections.map(p => graphOf(props.instance, p, props.hidden))
		const ids = [...new Set(all.flatMap(g => g.nodes.map(n => n.id)))]
		const groups = new Map(all.flatMap(g => g.nodes.map(n => [n.id, n.group] as [number, number])))
		const edges = all.flatMap(g => g.edges.map(e => [e.from, e.to] as [number, number]))
		return forceLayout(ids, groups, edges, Math.max(260, 90 * Math.sqrt(ids.length)))
	})
	const [moved, setMoved] = createSignal(new Map<number, Point>())
	const pos = (id: number) => moved().get(id) ?? base().get(id) ?? {x: 0, y: 0}
	const sizes = createMemo(() => new Map(graph().nodes.map(n => [n.id, nodeSize(n)])))

	// draw at one unit a pixel when the graph fits, smaller only when it does not
	const [box, setBox] = createSignal({w: 400, h: 300})
	let wrap!: HTMLDivElement
	onMount(() => {
		const ro = new ResizeObserver(([e]) => setBox({w: e.contentRect.width || 400, h: e.contentRect.height || 300}))
		ro.observe(wrap)
		onCleanup(() => ro.disconnect())
	})
	const viewBox = createMemo(() => {
		const ns = graph().nodes
		const {w, h} = box()
		if (!ns.length) return `${-w / 2} ${-h / 2} ${w} ${h}`
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
		for (const n of ns) {
			const p = pos(n.id)
			const s = sizes().get(n.id)!
			x0 = Math.min(x0, p.x - s.w / 2)
			x1 = Math.max(x1, p.x + s.w / 2)
			y0 = Math.min(y0, p.y - s.h / 2 - 30)
			y1 = Math.max(y1, p.y + s.h / 2)
		}
		const pad = 30
		const cw = Math.max(x1 - x0 + 2 * pad, w)
		const ch = Math.max(y1 - y0 + 2 * pad, h)
		return `${(x0 + x1) / 2 - cw / 2} ${(y0 + y1) / 2 - ch / 2} ${cw} ${ch}`
	})

	let svg!: SVGSVGElement
	const toSvg = (e: PointerEvent): Point => {
		const pt = svg.createSVGPoint()
		pt.x = e.clientX
		pt.y = e.clientY
		const m = svg.getScreenCTM()
		const q = m ? pt.matrixTransform(m.inverse()) : pt
		return {x: q.x, y: q.y}
	}
	const drag = (id: number) => (e: PointerEvent) => {
		e.preventDefault()
		const el = e.currentTarget as Element
		el.setPointerCapture(e.pointerId)
		const start = toSvg(e)
		const p0 = pos(id)
		const move = (ev: PointerEvent) => {
			const p = toSvg(ev)
			setMoved(m => new Map(m).set(id, {x: p0.x + p.x - start.x, y: p0.y + p.y - start.y}))
		}
		const up = () => {
			el.removeEventListener("pointermove", move as EventListener)
			el.removeEventListener("pointerup", up)
		}
		el.addEventListener("pointermove", move as EventListener)
		el.addEventListener("pointerup", up)
	}

	const edgePath = (e: GEdge) => {
		const a = pos(e.from)
		const sa = sizes().get(e.from)!
		if (e.from === e.to) {
			const top = a.y - sa.h / 2
			return {d: `M ${a.x - 10} ${top} C ${a.x - 30} ${top - 40}, ${a.x + 30} ${top - 40}, ${a.x + 10} ${top}`, lx: a.x, ly: top - 34}
		}
		const b = pos(e.to)
		const sb = sizes().get(e.to)!
		const reverse = graph().edges.some(x => x.from === e.to && x.to === e.from)
		const mx = (a.x + b.x) / 2
		const my = (a.y + b.y) / 2
		const len = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
		const bend = reverse ? 22 : 0
		const cx = mx + (-(b.y - a.y) / len) * bend
		const cy = my + ((b.x - a.x) / len) * bend
		const p = clip(a, {x: cx, y: cy}, sa.w + 4, sa.h + 4)
		const q = clip(b, {x: cx, y: cy}, sb.w + 8, sb.h + 8)
		return {d: `M ${p.x} ${p.y} Q ${cx} ${cy} ${q.x} ${q.y}`, lx: (p.x + 2 * cx + q.x) / 4, ly: (p.y + 2 * cy + q.y) / 4}
	}

	return (
		<div class="alloy-graph-box" ref={wrap}>
		<svg ref={svg} class="alloy-graph" viewBox={viewBox()} preserveAspectRatio="xMidYMid meet">
			<defs>
				<marker id="alloy-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
					<path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
				</marker>
			</defs>
			<For each={graph().edges}>
				{e => {
					const g = () => edgePath(e)
					return (
						<g class="alloy-edge">
							<path d={g().d} fill="none" stroke="currentColor" stroke-width="1.2" marker-end="url(#alloy-arrow)" />
							<text x={g().lx} y={g().ly - 4} text-anchor="middle" class="alloy-edge-label">
								{e.label}
							</text>
						</g>
					)
				}}
			</For>
			<For each={graph().nodes}>
				{n => {
					const hue = HUES[n.group % HUES.length]
					const s = () => sizes().get(n.id)!
					const p = () => pos(n.id)
					return (
						<g class="alloy-node" transform={`translate(${p().x} ${p().y})`} onPointerDown={drag(n.id)}>
							<rect
								x={-s().w / 2}
								y={-s().h / 2}
								width={s().w}
								height={s().h}
								rx="6"
								style={{fill: `hsl(${hue} 70% 55% / 0.16)`, stroke: `hsl(${hue} 55% 50%)`}}
							/>
							<text y={n.tags.length ? -s().h / 2 + 18 : 4} text-anchor="middle" class="alloy-node-label">
								{n.label}
							</text>
							<For each={n.tags.slice(0, 3)}>
								{(t, i) => (
									<text y={-s().h / 2 + 32 + 12 * i()} text-anchor="middle" class="alloy-node-tag">
										{i() === 2 && n.tags.length > 3 ? `+${n.tags.length - 2} more` : `(${t})`}
									</text>
								)}
							</For>
						</g>
					)
				}}
			</For>
			<Show when={!graph().nodes.length}>
				<text x="0" y="0" text-anchor="middle" class="alloy-node-tag">
					no atoms
				</text>
			</Show>
		</svg>
		</div>
	)
}
