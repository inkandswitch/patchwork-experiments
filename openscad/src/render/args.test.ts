import {describe, expect, it} from "vitest"
import {openscadArgs} from "./args"

describe("openscadArgs", () => {
	it("renders with the Manifold backend to OFF, which keeps colours", () => {
		expect(openscadArgs({input: "/input.scad", output: "/model.off"})).toEqual([
			"/input.scad",
			"--backend=manifold",
			"--export-format=off",
			"-o",
			"/model.off",
		])
	})

	it("sets each definition with a -D of its own, after the rest, in the order given", () => {
		expect(openscadArgs({input: "/input.scad", output: "/model.off", defines: ["width=25", 'label="a b"']})).toEqual([
			"/input.scad",
			"--backend=manifold",
			"--export-format=off",
			"-o",
			"/model.off",
			"-D",
			"width=25",
			"-D",
			'label="a b"',
		])
		expect(openscadArgs({input: "/input.scad", output: "/model.off", defines: []})).toEqual(openscadArgs({input: "/input.scad", output: "/model.off"}))
	})

	it("enables no experimental features (JSON import() is standard in this OpenSCAD)", () => {
		expect(openscadArgs({input: "/input.scad", output: "/model.off"}).some(a => a.startsWith("--enable"))).toBe(false)
	})
})
