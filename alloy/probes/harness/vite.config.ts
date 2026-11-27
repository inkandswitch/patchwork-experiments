// Builds the harness page into probes/harness/dist: an app, everything bundled.
import {defineConfig} from "vite"
import solidPlugin from "vite-plugin-solid"
import {fileURLToPath} from "node:url"
import {readdirSync} from "node:fs"

const here = fileURLToPath(new URL(".", import.meta.url))
// the subduction wasm's browser build wants a wasm plugin; its plain web build loads the file itself
const pnpmDir = `${here}../../node_modules/.pnpm`
const subduction = readdirSync(pnpmDir).find(d => d.startsWith("@automerge+automerge-subduction@"))
const subductionWeb = `${pnpmDir}/${subduction}/node_modules/@automerge/automerge-subduction/dist/esm/web.js`

export default defineConfig({
	root: here,
	base: "./",
	plugins: [solidPlugin()],
	resolve: {
		// automerge's browser build wants a wasm plugin; its base64 build doesn't
		alias: [
			{find: /^@automerge\/automerge-subduction$/, replacement: subductionWeb},
			{find: /^@automerge\/automerge$/, replacement: `${here}../../node_modules/@automerge/automerge/dist/mjs/entrypoints/fullfat_base64.js`},
		],
	},
	worker: {format: "es"},
	build: {outDir: "dist", emptyOutDir: true, target: "esnext"},
})
