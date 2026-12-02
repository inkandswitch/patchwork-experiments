import type { BuildOptions, Plugin } from "esbuild";
import process from "node:process";
import { solid } from "./plugin-solid.ts";
import pushworkSync from "./plugin-pushwork-sync.ts";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import externals from "@inkandswitch/patchwork-bootloader/externals";

const pushworking = process.argv.includes("pushwork") || process.env.PUSHWORK;

/** Empty `outdir` on each build, except for the entries named in `keep`. */
function emptyOutdir(keep: string[] = []): Plugin {
  return {
    name: "empty outdir",
    setup(build) {
      build.onStart(() => {
        const { outdir } = build.initialOptions;
        if (!outdir || !existsSync(outdir)) return;
        for (const entry of readdirSync(outdir)) {
          if (!keep.includes(entry))
            rmSync(join(outdir, entry), { recursive: true });
        }
      });
    },
  };
}

const shared = {
  bundle: true,
  platform: "browser",
  format: "esm",
  splitting: true,
  logLevel: "debug",
  sourcemap: true,
  minify: true,
} satisfies BuildOptions;

/** The tool itself: loaded by the shell, so it shares the importmap's deps. */
export const main = {
  ...shared,
  // One entry, so every chunk lands in dist/ beside it and can find the worker
  // at ./worker/ (see search/indexer-client.ts).
  entryPoints: ["src/index.tsx"],
  outdir: "dist",
  external: externals,
  plugins: [solid(), emptyOutdir(["worker", "task"]) as Plugin].concat(
    pushworking ? pushworkSync() : []
  ),
  loader: { ".ttf": "dataurl" },
  // Solid files are compiled by the solid plugin; the maps (src/map/) are
  // React, marked `@jsxImportSource react`, which the plugin leaves to this.
  jsx: "automatic",
} satisfies BuildOptions;

/**
 * The search worker. A worker has no importmap, so this bundles everything,
 * Automerge (and its wasm) and transformers.js included.
 */
export const worker = {
  ...shared,
  entryPoints: { "search-worker": "src/search/search-worker.ts" },
  outdir: "dist/worker",
  loader: { ".wasm": "file" },
  assetNames: "[name]-[hash]",
  plugins: [emptyOutdir() as Plugin].concat(pushworking ? pushworkSync() : []),
} satisfies BuildOptions;

/**
 * The embedding model's Tasks work (src/model/embed-task.ts), which a pool's
 * worker imports by the package's url. Everything is bundled, transformers.js
 * included; documents come through the pool's Repo (ctx.repo).
 */
export const task = {
  ...shared,
  entryPoints: { "embed-task": "src/model/embed-task.ts" },
  outdir: "dist/task",
  plugins: [emptyOutdir() as Plugin].concat(pushworking ? pushworkSync() : []),
} satisfies BuildOptions;
