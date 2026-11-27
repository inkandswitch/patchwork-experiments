import {defineConfig} from "vitest/config"

// The language and the solver are pure, so node is enough; the tests never
// render a component.
export default defineConfig({
	test: {
		environment: "node",
		passWithNoTests: true,
		include: ["src/**/*.test.ts"],
		maxWorkers: 2,
	},
})
