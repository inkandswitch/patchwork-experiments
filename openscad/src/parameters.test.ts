import {readFileSync} from "node:fs"
import {describe, expect, it} from "vitest"
import {definesFor, parameterSpecs, parametersOf, PARAM_PREFIX} from "./parameters"
import {openscadArgs} from "./render/args"
import {parseOFF} from "./render/model"
import {ENGINE_DIR} from "./render/engineFiles"

const names = (source: string) => parametersOf(source).map(p => p.name)

describe("parametersOf: which of a source's variables are its parameters", () => {
	it("reads a top-level name set to a number, true or false, or a plain string, in the source's order", () => {
		expect(parametersOf('width = 40;\ndepth = -2.50;\nlip = .5;\nrounded = true;\nopen = false;\nlabel = "Lid";\n$fn = 64;\ncube(width);')).toEqual([
			{name: "width", value: 40, step: 1},
			{name: "depth", value: -2.5, step: 0.01},
			{name: "lip", value: 0.5, step: 0.1},
			{name: "rounded", value: true},
			{name: "open", value: false},
			{name: "label", value: "Lid"},
			{name: "$fn", value: 64, step: 1},
		])
	})

	it("a number written with an exponent has no step of its own", () => {
		expect(parametersOf("tiny = 1e-3;")).toEqual([{name: "tiny", value: 0.001}])
	})

	it("leaves out what isn't a plain value: vectors, anything computed, a string with an escape", () => {
		expect(names('size = [1, 2, 3];\nhalf = width / 2;\nneg = -width;\nwidth = 10;\nsaid = "a\\"b";\nf = undef;\nlast = 2;')).toEqual(["width", "last"])
	})

	it("leaves out a name the source sets twice, whichever way", () => {
		expect(names("a = 1;\nb = 2;\na = 3;")).toEqual(["b"])
		expect(names("a = 1;\nb = 2;\na = b * 2;")).toEqual(["b"])
	})

	it("reads only what stands at the start of a statement", () => {
		expect(names("a = 1;\nif (a > 0) b = 2;\nfor (i = [0 : 3]) translate([i, 0, 0]) cube(1);\nfunction f(x) = 2;\nxs = [for (i = 0; i < 3; i = i + 1) i];\nc = 3;")).toEqual(["a", "c"])
	})

	it("include and use, which end without a semicolon, don't take the next statement with them", () => {
		expect(names("include <lib/a.scad>\nuse <b.scad>\nwidth = 10;\ncube(width);")).toEqual(["width"])
	})

	it("stops at the first brace, as the Customizer does: its limit module works here too", () => {
		expect(names("a = 1;\nmodule __Customizer_Limit__() {}\nb = 2;")).toEqual(["a"])
		expect(names("a = 1;\nmodule m() { cube(a); }\nb = 2;\nm();")).toEqual(["a"])
		expect(names("a = 1;\ndifference() { cube(a); }\nb = 2;")).toEqual(["a"])
		// a module without a body is a statement like any other
		expect(names("a = 1;\nmodule m() cube(a);\nb = 2;")).toEqual(["a", "b"])
	})

	it("a comment after it on its line gives a number its range, with a step if it says one", () => {
		expect(parametersOf("width = 40; // [10:100]\nangle = 0.5; // [0:0.25:2]\nfree = 3;")).toEqual([
			{name: "width", value: 40, step: 1, min: 10, max: 100},
			{name: "angle", value: 0.5, step: 0.25, min: 0, max: 2},
			{name: "free", value: 3, step: 1},
		])
	})

	it("or its choices, each optionally with a label", () => {
		expect(parametersOf('sides = 6; // [3, 4, 6:Hexagon, 8]\nstyle = "plain"; // [plain, fancy:With a rim]')).toEqual([
			{name: "sides", value: 6, options: [{value: 3}, {value: 4}, {value: 6, label: "Hexagon"}, {value: 8}]},
			{name: "style", value: "plain", options: [{value: "plain"}, {value: "fancy", label: "With a rim"}]},
		])
	})

	it("a comment its own value doesn't fit is not taken, nor one that isn't a range or choices", () => {
		expect(parametersOf('a = 5; // [10:20]\nb = 5; // [1, 2, 3]\nc = "x"; // [y, z]\nd = 5; // [20]\ne = 5; // [1:0:9]\nf = 5; // [1:Small]\ng = "abc"; // [8]\nh = true; // [0:1]\ni = 5; // millimetres')).toEqual([
			{name: "a", value: 5, step: 1},
			{name: "b", value: 5, step: 1},
			{name: "c", value: "x"},
			{name: "d", value: 5, step: 1},
			{name: "e", value: 5, step: 1},
			{name: "f", value: 5, step: 1},
			{name: "g", value: "abc"},
			{name: "h", value: true},
			{name: "i", value: 5, step: 1},
		])
	})

	it("only the comment on its own line counts, and only for the statement it follows", () => {
		expect(parametersOf("a = 1; b = 2; // [0:5]\nc = 3;\n// [0:9]\nd = 4;")).toEqual([
			{name: "a", value: 1, step: 1},
			{name: "b", value: 2, step: 1, min: 0, max: 5},
			{name: "c", value: 3, step: 1},
			{name: "d", value: 4, step: 1},
		])
	})

	it("a Hidden section hides what follows it, until the next section", () => {
		expect(names("a = 1;\n/* [Hidden] */\nb = 2;\nc = 3;\n/* [Size] */\nd = 4;\n/*[ hidden ]*/\ne = 5;")).toEqual(["a", "d"])
		// (in a line comment or a string it is only text)
		expect(names('a = 1;\n// /* [Hidden] */\nb = 2;\ns = "/* [Hidden] */";\nc = 3;')).toEqual(["a", "b", "s", "c"])
	})

	it("a string is read whole: what looks like a comment or a statement inside it is its text", () => {
		expect(parametersOf('url = "http://x/y; z = 1;"; // [a, b]\nz = 2;')).toEqual([
			{name: "url", value: "http://x/y; z = 1;"},
			{name: "z", value: 2, step: 1},
		])
	})

	it("never throws on a source that doesn't end where it should", () => {
		for (const source of ["", "a =", "a = 1", 'a = "open', "a = 1; /* open", "a = 1; // [1:", "module m() {", "((((", "a = -;", "= 1;"]) expect(() => parametersOf(source)).not.toThrow()
		expect(names("a = 1; /* open")).toEqual(["a"])
		expect(names('a = "open')).toEqual([])
	})
})

describe("parameterSpecs: a source's parameters as a placement's settings", () => {
	const source = 'width = 40; // [10:100]\nrounded = true;\nstyle = "plain"; // [plain, fancy:With a rim]\nlabel = "Lid";\nsides = 6; // [3, 6]\ncube(width);'

	it("each is a ParamSpec under its own key, its default what the source sets", () => {
		expect(parameterSpecs(source)).toEqual([
			{key: "var.width", label: "width", kind: "number", default: 40, min: 10, max: 100, step: 1},
			{key: "var.rounded", label: "rounded", kind: "boolean", default: true},
			{key: "var.style", label: "style", kind: "enum", default: "plain", options: [{value: "plain"}, {value: "fancy", label: "With a rim"}]},
			{key: "var.label", label: "label", kind: "string", default: "Lid"},
			{key: "var.sides", label: "sides", kind: "enum", default: 6, options: [{value: 3}, {value: 6}]},
		])
		expect(structuredClone(parameterSpecs(source))).toEqual(parameterSpecs(source))
	})

	it("its keys stand apart from the provider's own, whatever a model names a variable", () => {
		expect(parameterSpecs('unit = "in";').map(s => s.key)).toEqual([`${PARAM_PREFIX}unit`])
	})

	it("is the same list for the same source: the scene asks often", () => {
		expect(parameterSpecs(source)).toBe(parameterSpecs(source))
		expect(parameterSpecs("cube(1);")).toEqual([])
	})
})

describe("definesFor: what a placement sets over the source", () => {
	const source = 'width = 40; // [10:100]\nrounded = true;\nstyle = "plain"; // [plain, fancy]\nlabel = "Lid";\n$fn = 16;\ncube(width);'
	const own = {"var.width": 40, "var.rounded": true, "var.style": "plain", "var.label": "Lid", "var.$fn": 16}

	it("nothing when every parameter is as the source sets it, or isn't said", () => {
		expect(definesFor(source, own)).toEqual([])
		expect(definesFor(source, {})).toEqual([])
		expect(definesFor(source, undefined)).toEqual([])
		expect(definesFor(source, {unit: "cm", "var.width": null})).toEqual([])
	})

	it("a definition for each one changed, in the source's order, written as that parameter's kind", () => {
		expect(definesFor(source, {...own, "var.$fn": 64, "var.label": "Base", "var.width": 62.5, "var.rounded": false, "var.style": "fancy"})).toEqual(["width=62.5", "rounded=false", 'style="fancy"', 'label="Base"', "$fn=64"])
	})

	it("holds a stored value to its parameter the way the scene holds a param to its spec", () => {
		// a number into its range, from text too; what isn't a number leaves the source's
		expect(definesFor(source, {"var.width": 500})).toEqual(["width=100"])
		expect(definesFor(source, {"var.width": 5})).toEqual(["width=10"])
		expect(definesFor(source, {"var.width": "62"})).toEqual(["width=62"])
		expect(definesFor(source, {"var.width": NaN, "var.$fn": Infinity})).toEqual([])
		expect(definesFor(source, {"var.width": "wide", "var.$fn": ""})).toEqual([])
		// a choice by its text; what isn't one leaves the source's
		expect(definesFor(source, {"var.style": "ornate"})).toEqual([])
		expect(definesFor(source, {"var.style": 2})).toEqual([])
		expect(definesFor("n = 2; // [1, 2, 3]\ncube(n);", {"var.n": "3"})).toEqual(["n=3"])
		// true or false by truthiness; a string of anything
		expect(definesFor(source, {"var.rounded": 0})).toEqual(["rounded=false"])
		expect(definesFor(source, {"var.label": 7})).toEqual(['label="7"'])
	})

	it("takes only the source's own parameters: any other key says nothing to the engine", () => {
		expect(definesFor(source, {"var.height": 9, "var.width;cube(999)": 1, width: 9, "var.": 1})).toEqual([])
		expect(definesFor("a = 1;\nmodule m() {}\nb = 2;", {"var.a": 5, "var.b": 5})).toEqual(["a=5"])
	})

	it("writes a string as one: quotes and backslashes escaped, line breaks written out, other control characters dropped", () => {
		expect(definesFor(source, {"var.label": 'a"; cube(999); x="b'})).toEqual(['label="a\\"; cube(999); x=\\"b"'])
		expect(definesFor(source, {"var.label": "back\\slash\nline\ttab\r\u0000\u0007end"})).toEqual(['label="back\\\\slash\\nline\\ttab\\rend"'])
		expect(definesFor(source, {"var.label": ""})).toEqual(['label=""'])
	})
})

// The real engine, as a render runs it (render/run.ts): the source, then the definitions.
describe("in the engine", () => {
	const dir = new URL(`../vendor/${ENGINE_DIR}/`, import.meta.url)
	async function run(source: string, defines: string[]) {
		const mod = await import(/* @vite-ignore */ new URL("openscad.js", dir).href)
		const wasm = await WebAssembly.compile(readFileSync(new URL("openscad.wasm", dir)))
		const logs: string[] = []
		const e = await mod.default({
			noInitialRun: true,
			print: (t: string) => logs.push(t),
			printErr: (t: string) => logs.push(t),
			instantiateWasm(i: WebAssembly.Imports, done: (a: WebAssembly.Instance, b: WebAssembly.Module) => void) {
				WebAssembly.instantiate(wasm, i).then(r => done(r, wasm))
				return {}
			},
		})
		e.FS.writeFile("/input.scad", source)
		const code = e.callMain(openscadArgs({input: "/input.scad", output: "/m.off", defines}))
		const model = parseOFF(e.FS.readFile("/m.off", {encoding: "utf8"}))
		// how far the model reaches along x, y and z
		const reach = [0, 0, 0]
		for (const part of model.parts) for (let i = 0; i < part.positions.length; i++) reach[i % 3] = Math.max(reach[i % 3], part.positions[i])
		return {code, reach, warnings: logs.filter(l => /WARNING/i.test(l)), logs}
	}
	// a box as wide as `width`, as deep as `label` is long, 2 high when `tall`, 1 when not
	const source = 'width = 10; // [1:100]\nlabel = "ab";\ntall = false;\ndouble = width * 2;\nmodule box(w = width) { cube([w, len(label), tall ? 2 : 1]); }\nbox();\ntranslate([0, 0, 5]) cube([double, 1, 1]);\n'

	it("a placement's definitions take the place of the source's values everywhere the source uses them, with no warning", async () => {
		const asWritten = await run(source, definesFor(source, {}))
		expect(asWritten.reach).toEqual([20, 2, 6])
		expect(asWritten.warnings).toEqual([])
		const defines = definesFor(source, {"var.width": 25, "var.label": "abcde", "var.tall": true})
		expect(defines).toEqual(["width=25", 'label="abcde"', "tall=true"])
		const set = await run(source, defines)
		expect(set.code).toBe(0)
		// the module's default, the value computed from it and the string's length all follow
		expect(set.reach).toEqual([50, 5, 6])
		expect(set.warnings).toEqual([])
	}, 30_000)

	it("a string value reaches the model as that string, whatever is in it", async () => {
		const text = 'a"; cube(999); x="b\\'
		const set = await run(source, definesFor(source, {"var.label": text}))
		expect(set.code).toBe(0)
		expect(set.reach).toEqual([20, text.length, 6])
		expect(set.warnings).toEqual([])
	}, 30_000)
})
