// Asking for an export (task.ts) from a page: the editor's Download buttons
// and the `openscad_export` agent tool. The Tasks package's client comes from
// the plugin registry ("tasks-next"); nothing of that package is imported, so
// where it isn't installed taskClient() says so and the editor exports in the
// page instead.

import {getRegistry} from "@inkandswitch/patchwork-plugins"
import {hash53} from "../hash"
import type {ExportFormat, ExportInput, ExportResult} from "./types"

export const TASKS_LIBRARY = "tasks-next"

/** The parts of the Tasks client used here. */
export type TaskClient = {
	doWork(
		repo: unknown,
		request: {importUrl: string; input: unknown; key: string; needs?: string[]},
		options?: {signal?: AbortSignal; onProgress?(view: unknown): void},
	): Promise<unknown>
	inSamePackage(fromUrl: string, path: string): string | null
}

/** The Tasks client, or undefined where the package isn't installed. */
export async function taskClient(): Promise<TaskClient | undefined> {
	const libraries = getRegistry("patchwork:library") as {has(id: string): boolean; load(id: string): Promise<{module?: unknown} | undefined>}
	if (!libraries.has(TASKS_LIBRARY)) return undefined
	try {
		return (await libraries.load(TASKS_LIBRARY))?.module as TaskClient
	} catch (err) {
		console.warn("openscad: the Tasks library did not load", err)
		return undefined
	}
}

/**
 * `importUrl` as any of the person's machines can import it: a file in a
 * package kept in Automerge is served at /<package url>/<path>, and named
 * without this site's origin it means that package's file wherever it runs.
 * Code from anywhere else (a dev server) stays a plain url, which only this
 * browser's pool can reach.
 */
export function travelling(tasks: Pick<TaskClient, "inSamePackage">, importUrl: string): string {
	let pathname: string
	try {
		pathname = new URL(importUrl).pathname
	} catch {
		return importUrl
	}
	const slash = pathname.indexOf("/", 1)
	if (slash < 0) return importUrl
	return tasks.inSamePackage(importUrl, pathname.slice(slash + 1)) ?? importUrl
}

// This module is bundled into a chunk beside the entry points in dist/, and
// the task is built there as export-task.js. (`here`, not a literal
// import.meta.url in new URL(), which vite would try to bundle.)
const here = import.meta.url

/** Where the export task's code is, as the Tasks client wants it. */
export function exportTaskUrl(tasks: Pick<TaskClient, "inSamePackage">, from: string = here): string {
	return travelling(tasks, new URL("export-task.js", from).href)
}

/**
 * One export of one version: the same document, format and versions (its own
 * and its imports') is the same piece of work, however many pages ask.
 */
export function exportKey(input: ExportInput): string {
	const imports = Object.entries(input.importHeads ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
	return `openscad-export:${input.docUrl}:${input.format}:${hash53(JSON.stringify([input.heads ?? null, imports]))}`
}

type RepoLike = {find(url: string): Promise<{doc(): unknown; heads?(): string[]}>}

/** An export of the document as it is in this page now: its heads, and each import's. */
export async function exportInputFor(repo: RepoLike, docUrl: string, format: ExportFormat): Promise<ExportInput> {
	const handle = await repo.find(docUrl)
	const doc = handle.doc() as {imports?: {docUrl?: unknown}[]} | undefined
	const importHeads: Record<string, string[]> = {}
	for (const imp of doc?.imports ?? []) {
		const url = imp?.docUrl
		if (typeof url !== "string" || url in importHeads) continue
		try {
			const heads = (await repo.find(url)).heads?.()
			if (heads?.length) importHeads[url] = [...heads]
		} catch {
			// not here: the task reads it as its own machine has it (or binds {})
		}
	}
	const heads = handle.heads?.()
	return {docUrl, format, ...(heads?.length ? {heads: [...heads]} : {}), ...(Object.keys(importHeads).length ? {importHeads} : {})}
}

export const NO_TASKS = "This needs the Tasks package, which is not installed here."

/** Ask the person's pool for the export, and resolve to its file document. */
export async function exportViaTask(
	repo: unknown,
	input: ExportInput,
	opts: {signal?: AbortSignal; onProgress?(view: unknown): void; tasks?: TaskClient} = {},
): Promise<ExportResult> {
	const tasks = opts.tasks ?? (await taskClient())
	if (!tasks) throw new Error(NO_TASKS)
	return (await tasks.doWork(
		repo,
		{importUrl: exportTaskUrl(tasks), input, key: exportKey(input)},
		{signal: opts.signal, onProgress: opts.onProgress},
	)) as ExportResult
}
