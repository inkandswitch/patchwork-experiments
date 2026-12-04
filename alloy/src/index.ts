// Alloy for Patchwork: Alloy models and concept specifications, edited
// together and checked in the browser by a bounded relational solver.
//
// Everything but load() is plain data: the host clones these entries into
// a worker.

export type {AlloyDoc} from "./datatype"

export const plugins = [
	{
		type: "patchwork:datatype",
		id: "alloy",
		name: "Alloy model",
		description: "An Alloy model or concept specification, checked in the browser: run it, and check its rules to find counterexamples to a design.",
		icon: "Boxes",
		async load() {
			return (await import("./datatype")).AlloyDatatype
		},
	},
	{
		type: "patchwork:tool",
		id: "alloy",
		name: "Alloy",
		icon: "Boxes",
		supportedDatatypes: ["alloy"],
		async load() {
			return (await import("./tool")).AlloyTool
		},
	},
	{
		type: "agent:tool",
		id: "alloy_run",
		name: "Run an Alloy model",
		description:
			"Run the commands of an Alloy document (datatype alloy): its runs and checks, and those its concept specifications generate. With only url, runs every command and lists the outcomes. With command (a title from that list), shows the instance or counterexample, with any evaluate expressions evaluated in it.",
		input_schema: {
			type: "object",
			properties: {
				url: {type: "string", description: "the Alloy document's automerge URL"},
				command: {type: "string", description: "a command's title, as the list of commands names it, e.g. \"check Upvote_principle_1\""},
				evaluate: {type: "array", items: {type: "string"}, description: "expressions or formulas to evaluate in the instance found"},
			},
			required: ["url"],
		},
		where: "worker",
		risk: "read",
		scoped: true,
		async load() {
			return (await import("./agent")).default
		},
	},
	{
		type: "patchwork:skill",
		id: "alloy",
		name: "Alloy models and concepts",
		description:
			"Write and check Alloy models and Daniel Jackson-style concept specifications (purpose, state, actions, operational principle). Use when asked to model software, specify a concept, or check a design property.",
		async load() {
			return {documentation: (await import("./SKILL.md?raw")).default}
		},
	},
]
