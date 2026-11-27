import {defineConfig} from "vite"
import solidPlugin from "vite-plugin-solid"
import external from "@inkandswitch/patchwork-bootloader/externals"

// Two entries. src/index.ts is plugin metadata only, evaluated in a worker,
// so it stays free of DOM and bare imports. src/run-all-task.ts is Run all's
// task, at dist/run-all-task.js in every build: a task names its code by that
// path and a pool imports it in a run worker, so it too touches no DOM and
// imports by bare name only the plugin registry. The view's own solver
// worker is inlined into the view's chunk (src/client.ts).
export default defineConfig({
	base: "./",
	plugins: [solidPlugin()],
	worker: {format: "es"},
	build: {
		target: "es2022",
		modulePreload: false,
		emptyOutDir: true,
		rollupOptions: {
			external,
			input: {index: "./src/index.ts", "run-all-task": "./src/run-all-task.ts"},
			output: {
				format: "es",
				entryFileNames: "[name].js",
				chunkFileNames: "assets/[name]-[hash].js",
				assetFileNames: "assets/[name][extname]",
			},
			preserveEntrySignatures: "strict",
		},
	},
})
