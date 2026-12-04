import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import wasm from 'vite-plugin-wasm';

// Ambsheets as a web page of its own (see main.tsx). Unlike the Patchwork plugin's build
// (../vite.config.ts), nothing is external: Solid and Automerge are in the bundle, since
// there is no Patchwork here to provide them.
//
// `base` is relative, and a sheet's address is everything after the #, so the folder this
// builds can be served from any path by a server that knows nothing about it.
export default defineConfig({
  root: 'standalone',
  base: './',
  // (a cache of its own, so that `pnpm dev:site` and `pnpm dev` can run side by side)
  cacheDir: '../node_modules/.vite-site',
  plugins: [wasm(), solid()],
  worker: { format: 'es' },
  // (Automerge's wasm is loaded with a top-level await)
  build: { target: 'esnext', outDir: '../static-dist', emptyOutDir: true },
  optimizeDeps: { exclude: ['@automerge/automerge'] },
  server: { port: 5198, strictPort: false },
});
