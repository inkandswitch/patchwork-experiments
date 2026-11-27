/// <reference lib="webworker" />
/**
 * The solver, off the page's thread. One command at a time: `run` starts a
 * session, `next` asks it for another instance, `eval` evaluates in the
 * instance shown. Stopping a long solve terminates the worker.
 */
import {AlloyError} from "./lang/ast"
import {load, Session} from "./engine/session"

export type Request =
	| {id: number; type: "run"; source: string; index: number}
	| {id: number; type: "next"}
	| {id: number; type: "eval"; text: string}

let session: Session | null = null

self.onmessage = (e: MessageEvent<Request>) => {
	const msg = e.data
	const reply = (body: object) => (self as unknown as Worker).postMessage({id: msg.id, ...body})
	try {
		if (msg.type === "run") {
			session = null
			const {resolved, problem} = load(msg.source)
			if (problem) return reply({error: problem})
			session = new Session(resolved!, msg.index)
			return reply({outcome: session.next()})
		}
		if (!session) return reply({error: {message: "nothing has been run"}})
		if (msg.type === "next") return reply({outcome: session.next()})
		if (msg.type === "eval") return reply({result: session.evaluate(msg.text)})
	} catch (err) {
		if (err instanceof AlloyError) return reply({error: {message: err.message, pos: err.pos}})
		return reply({error: {message: String((err as Error)?.message ?? err)}})
	}
}
