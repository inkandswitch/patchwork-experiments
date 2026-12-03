// Builds the task system for Cloudflare (src/cloudflare): the run facet a
// Dynamic Worker is made of (run-facet.ts, with the browser's run worker and
// a webworker-lib of its own), and the Worker with the pool's Durable Object
// (host.ts), which carries the facet's script as text and its wasm as bytes.
//
//   node scripts/build-cloudflare.mjs      →  dist-cloudflare/
//   cd cloudflare && wrangler dev | wrangler deploy
//
// Both bundles get one Automerge and one Repo: the Repo is the Subduction
// build the Node host uses (`@automerge/automerge-repo-node`), and Automerge
// is the one it depends on, in their `workerd` builds. Their wasm is left as
// modules beside the script (workerd compiles a .wasm module; a Dynamic Worker
// is handed the bytes, and compiles them itself).
import { build } from "esbuild";
import { copyFileSync, mkdirSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(root, "dist-cloudflare");
const repoDir = realpathSync(resolve(root, "node_modules/@automerge/automerge-repo-node"));
const cloudflareLib = resolve(root, "src/cloudflare/webworker-lib.cloudflare.ts");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

/** The wasm each bundle refers to, by the module name it is given beside the script. */
const wasmFiles = new Map();

const oneAutomerge = {
  name: "one-automerge",
  setup(b) {
    // the Repo, and Automerge as the Repo has it
    b.onResolve({ filter: /^@automerge\/automerge-repo(\/slim)?$/ }, (args) =>
      b.resolve(args.path.replace("automerge-repo", "automerge-repo-node"), { resolveDir: root, kind: args.kind }),
    );
    b.onResolve({ filter: /^@automerge\/automerge(\/slim)?$/ }, (args) =>
      args.resolveDir === repoDir ? undefined : b.resolve(args.path, { resolveDir: repoDir, kind: args.kind }),
    );
    b.onResolve({ filter: /^\.\.?\/webworker-lib$/ }, () => ({ path: cloudflareLib }));
    b.onResolve({ filter: /\.wasm$/ }, (args) => {
      const file = resolve(args.resolveDir, args.path);
      const name = file.includes("subduction") ? "subduction.wasm" : "automerge.wasm";
      wasmFiles.set(name, file);
      return { path: `./${name}`, external: true };
    });
  },
};

const common = {
  absWorkingDir: root,
  bundle: true,
  format: "esm",
  platform: "browser",
  conditions: ["workerd", "worker", "browser"],
  target: "es2022",
  logLevel: "warning",
  external: ["cloudflare:workers", "node:*"],
  define: { "process.env.NODE_ENV": '"production"' },
};

// 1. the run facet, as one script
const facet = await build({
  ...common,
  entryPoints: ["src/cloudflare/run-facet.ts"],
  write: false,
  external: [...common.external, "./task-entry.js"],
  plugins: [oneAutomerge],
});
const facetText = facet.outputFiles[0].text;

// 2. what each bare name task code may import has, for code.ts's shims
const requireFromRepo = createRequire(resolve(repoDir, "package.json"));
const automerge = await import(pathToFileURL(requireFromRepo.resolve("@automerge/automerge")));
const repo = await import(pathToFileURL(resolve(repoDir, "dist/entrypoints/fullfat.js")));
const plugins = await import(pathToFileURL(createRequire(resolve(root, "package.json")).resolve("@inkandswitch/patchwork-plugins"))).catch(() => ({}));
const shared = {
  "@automerge/automerge": Object.keys(automerge),
  "@automerge/automerge/slim": Object.keys(automerge),
  "@automerge/automerge-repo": Object.keys(repo),
  "@automerge/automerge-repo/slim": Object.keys(repo),
  "@inkandswitch/patchwork-plugins": Object.keys(plugins),
};
const version = createHash("sha256").update(facetText).digest("hex").slice(0, 16);
writeFileSync(
  resolve(out, "runtime.mjs"),
  `export default ${JSON.stringify({ facet: facetText, shared, version })};\n`,
);

// 3. the Worker and the pool's Durable Object
await build({
  ...common,
  entryPoints: { host: "src/cloudflare/host.ts" },
  outdir: out,
  sourcemap: true,
  plugins: [
    {
      name: "runtime-beside",
      setup(b) {
        // what code.ts imports from the build: kept as modules beside the Worker, not bundled into it
        b.onResolve({ filter: /dist-cloudflare\/(runtime\.mjs|.*\.bin)$/ }, (args) => ({ path: `./${basename(args.path)}`, external: true }));
      },
    },
    oneAutomerge,
  ],
});

for (const [name, file] of wasmFiles) {
  copyFileSync(file, resolve(out, name)); // the Worker's own, compiled by workerd
  copyFileSync(file, resolve(out, `${name}.bin`)); // the facet's, handed over as bytes
}
console.log(`dist-cloudflare: runtime ${version}, facet ${(facetText.length / 1024).toFixed(0)} KB, wasm ${[...wasmFiles.keys()].join(", ")}`);
