import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // a test file runs in Node unless its first line asks for a DOM
    // (`// @vitest-environment happy-dom`)
    environment: "node",
    globals: true,
    passWithNoTests: true,
    include: ["src/**/*.test.js", "daemon/**/*.test.mjs"],
  },
});
