import SolverWorker from "./worker?worker&inline"
import type {EvalResult, Outcome, Problem} from "./engine/session"

type Reply = {outcome?: Outcome; result?: EvalResult; error?: Problem}

/**
 * The page's handle on the solver worker. The worker is inlined into the
 * bundle, so it starts wherever the package is served from. `stop` ends a
 * solve that is taking too long; the next request starts a fresh worker.
 */
export class Solver {
	private worker: Worker | null = null
	private seq = 0
	private pending = new Map<number, {resolve: (r: Reply) => void}>()

	private ensure(): Worker {
		if (this.worker) return this.worker
		const w = new SolverWorker()
		w.onmessage = (e: MessageEvent<Reply & {id: number}>) => {
			const p = this.pending.get(e.data.id)
			this.pending.delete(e.data.id)
			p?.resolve(e.data)
		}
		w.onerror = e => {
			for (const p of this.pending.values()) p.resolve({error: {message: e.message || "the solver stopped"}})
			this.pending.clear()
			this.worker = null
		}
		this.worker = w
		return w
	}

	private send(msg: object): Promise<Reply> {
		const id = ++this.seq
		return new Promise(resolve => {
			this.pending.set(id, {resolve})
			this.ensure().postMessage({...msg, id})
		})
	}

	run(source: string, index: number) {
		return this.send({type: "run", source, index})
	}
	next() {
		return this.send({type: "next"})
	}
	evaluate(text: string) {
		return this.send({type: "eval", text})
	}

	/** abandon whatever is running */
	stop() {
		this.worker?.terminate()
		this.worker = null
		for (const p of this.pending.values()) p.resolve({error: {message: "stopped"}})
		this.pending.clear()
	}

	dispose() {
		this.stop()
	}
}
