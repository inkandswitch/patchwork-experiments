// OpenSCAD plugin for Patchwork
// A .scad source editor + 3D preview, compiling entirely client-side with
// the OpenSCAD engine vendored in this package; exports run as tasks.

export type {OpenscadDoc} from "./types"

export const plugins = [
	{
		type: "patchwork:datatype",
		id: "openscad",
		name: "OpenSCAD",
		description: "A parametric 3D CAD model written as OpenSCAD source, with a live preview: parts to print, cut or place in a scene.",
		icon: "Box",
		async load() {
			return (await import("./datatype")).OpenscadDatatype
		},
	},
	{
		type: "patchwork:tool",
		id: "openscad",
		name: "OpenSCAD",
		icon: "Box",
		supportedDatatypes: ["openscad"],
		async load() {
			return (await import("./tool")).OpenscadTool
		},
	},
	{
		// Renders an OpenSCAD doc into a 3D scene (see the patchwork "scene"
		// package). Everything but load() is plain data: the host reads this
		// `plugins` array in a worker, so it must survive structuredClone.
		// build() itself runs on the main thread (src/scene/source.ts), and the
		// render engine it calls starts its own worker for OpenSCAD.
		type: "scene:source",
		id: "openscad-model",
		content: "built",
		name: "OpenSCAD model",
		icon: "Box",
		supportedDatatypes: ["openscad"],
		// A source edit re-runs OpenSCAD, so debounce it like an expensive
		// build even though `unit` is cheap.
		cost: "expensive",
		// Bump when build() makes different output from the same doc and
		// params; renders built by another version (or none) go stale once.
		// The fingerprint stays content-only.
		version: 4,
		// These, for every model; and each model adds its own top-level
		// variables (the loaded module's params(doc), src/parameters.ts), which
		// a placement sets without changing the source.
		params: [
			{
				key: "unit",
				label: "Units",
				kind: "enum",
				default: "mm",
				options: [
					{value: "mm", label: "Millimetres"},
					{value: "cm", label: "Centimetres"},
					{value: "m", label: "Metres"},
					{value: "in", label: "Inches"},
				],
				// the engine caches models by source + imports, so a unit
				// change only re-encodes
				cost: "cheap",
			},
		],
		async load() {
			return (await import("./scene/source")).default
		},
	},
	{
		// The datatype's interface (agent/INTERFACES.md): its manual and its one
		// verb, export, beside a person's Download buttons: both ask the person's
		// pool for the same task (src/export/), by the same key.
		type: "patchwork:skill",
		id: "openscad-doc",
		name: "OpenSCAD model",
		description:
			"A parametric 3D CAD model written as OpenSCAD source, with a live preview. Read its source and imports with doc_read, change them with doc_edit, and export it to STL or 3MF to hand to a slicer, a printer or a person.",
		supportedDatatypes: ["openscad"],
		toolPrefix: "openscad",
		methods: {
			export: {
				kind: "do",
				where: "host",
				risk: "write",
				present: {verb: "export", detail: "format"},
				description:
					"Render an OpenSCAD document to STL (geometry only) or 3MF (with its colours) and keep the file as a file document; returns that document's url. It runs as a task in the person's pool, the same export the editor's Download buttons make, of the document as it is now (and its imports). Use it to hand a model to a slicer, a printer or a person. The file is in no folder: link it where it belongs.",
				args: {
					type: "object",
					required: ["format"],
					properties: {
						format: {type: "string", enum: ["stl", "3mf"], description: "stl: triangles only. 3mf: one closed mesh with its colours, as the editor's Download 3MF."},
					},
				},
			},
		},
		async load() {
			return {documentation: (await import("./documentation")).default, methods: (await import("./export/agent-tool")).methods}
		},
	},
	{
		// Editing a model where it stands in a scene: its Open lays the code
		// editor over the scene and draws each render in the object's place
		// (src/scene/editTool.tsx).
		type: "scene:view",
		id: "openscad-scene-edit",
		name: "OpenSCAD editing",
		async load() {
			return (await import("./scene/editTool")).default
		},
	},
]
