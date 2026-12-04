import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import external from '@inkandswitch/patchwork-bootloader/externals';

// One ES entry (`dist/index.js`, plugin metadata only) plus lazily imported chunks for
// the datatype and the tool, and a second entry (`dist/piece-task.js`) that is the code a
// machine runs when it works out a piece of a sheet's evaluation for someone else (see
// src/model/piece-task.ts): it needs a name of its own to be asked for by.
// Patchwork's importmap provides solid-js and automerge, so
// they stay external; ohm-js, d3-random and amb-engine are bundled. CSS is imported
// with `?inline` and injected by the tool itself, so there is no CSS file to ship.
//
// Library mode keeps the entry free of vite's DOM-based preload helper, which matters
// because Patchwork reads the entry module inside a worker.
export default defineConfig({
  base: './',
  plugins: [solid()],
  // (the evaluation worker is a module of its own, next to the tool's)
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    minify: false,
    sourcemap: false,
    lib: {
      entry: { index: 'src/index.ts', 'piece-task': 'src/model/piece-task.ts' },
      formats: ['es'],
      fileName: (_format, name) => `${name}.js`,
    },
    rollupOptions: { external },
  },
});
