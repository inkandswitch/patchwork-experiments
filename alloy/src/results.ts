/**
 * Verdicts kept in the document, so every tab, device and person sees what
 * was found without solving again.
 *
 * Each command's latest verdict is one whole value under the command's key,
 * stamped with a hash of the source it was found for. Nothing is ever
 * invalidated by writing: a reader compares the stamp with the hash of the
 * source it has, and a verdict for other text is stale. Two writers of the
 * same command and text write the same thing, so whoever wins is right.
 */
import type {CommandDecl} from "./lang/ast"
import {commandTitle} from "./lang/resolve"
import type {Outcome} from "./engine/session"

export type Recorded = {
	/** hashSource of the text this was found for */
	hash: string
	verb: "run" | "check"
	/** run: found or none; check: found (a counterexample) or none; or error, or unknown (gave up) */
	status: "found" | "none" | "unknown" | "error"
	message?: string
	ms: number
	/** when, in ms since the epoch */
	at: number
}

/** cyrb53: a fast 53-bit string hash, enough to tell texts apart */
export function hashSource(s: string): string {
	let h1 = 0xdeadbeef
	let h2 = 0x41c6ce57
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i)
		h1 = Math.imul(h1 ^ c, 2654435761)
		h2 = Math.imul(h2 ^ c, 1597334677)
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** a command's identity across edits: its title, and which of that title it is */
export function commandKey(cmds: CommandDecl[], i: number): string {
	const t = commandTitle(cmds[i])
	return `${t}#${cmds.slice(0, i).filter(c => commandTitle(c) === t).length}`
}

export function recordOf(o: Outcome | undefined, error: string | undefined, hash: string, verb: "run" | "check", ms: number): Recorded {
	if (error !== undefined || !o) return {hash, verb, status: "error", message: error ?? "error", ms: Math.round(ms), at: Date.now()}
	return {hash, verb, status: o.status, ms: Math.round(ms), at: Date.now()}
}

/** the same verdict, ignoring when and how long */
export function sameVerdict(a: Recorded | undefined, b: Recorded): boolean {
	return !!a && a.hash === b.hash && a.status === b.status && a.verb === b.verb && (a.message ?? "") === (b.message ?? "")
}

/** the work key "run all" is asked under: one per document and text */
export function runAllKey(docUrl: string, hash: string): string {
	return `alloy-run-all:${docUrl}:${hash}`
}
