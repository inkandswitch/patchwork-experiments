// What the export task (task.ts) is asked and answers, shared with the page
// side (client.ts) without the engine.

export const EXPORT_FORMATS = ["stl", "3mf"] as const

export type ExportFormat = (typeof EXPORT_FORMATS)[number]

export const isExportFormat = (value: unknown): value is ExportFormat =>
	typeof value === "string" && (EXPORT_FORMATS as readonly string[]).includes(value)

export type ExportInput = {
	/** the OpenSCAD document */
	docUrl: string
	format: ExportFormat
	/** the version to render; left out, whatever version the pool has when the task starts */
	heads?: string[]
	/** each import's version, by its document url; an import left out is read as the pool has it */
	importHeads?: Record<string, string[]>
}

export type ExportResult = {
	/** the file document holding the export */
	url: string
	/** its file name, from the document's title */
	name: string
	format: ExportFormat
	bytes: number
	triangles: number
	/** the OpenSCAD document's version that was rendered */
	heads: string[]
	/** OpenSCAD's WARNING lines, at most 50 */
	warnings: string[]
}

/** The file name an export goes by: the document's title (or "model"), made safe for a file system, with the format as its extension. */
export function exportName(title: unknown, format: ExportFormat): string {
	const base = String(title ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim() || "model"
	return `${base}.${format}`
}
