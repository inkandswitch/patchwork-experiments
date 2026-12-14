// Open one `import Mathlib` file in Lean's server, unsandboxed, and wait for
// it: the first setup of a file writes Lake's traces into the packages,
// which the sandboxed daemon can't (daemon/setup.sh runs this once).

import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LspClient } from "./lsp.mjs";

const projectDir = process.argv[2] ?? join(homedir(), ".patchwork-lean", "project");
const lake = join(process.env.ELAN_HOME ?? join(homedir(), ".elan"), "bin", "lake");
const lsp = new LspClient({ command: lake, args: ["serve"], cwd: projectDir, log: () => {} });
const errors = [];
lsp.on("notification", (m, p) => {
  if (m === "textDocument/publishDiagnostics") for (const d of p.diagnostics) if (d.severity === 1) errors.push(d.message);
});
await lsp.initialize(pathToFileURL(projectDir).href);
const uri = pathToFileURL(join(projectDir, "Patchwork", "Warm.lean")).href;
const t0 = Date.now();
lsp.notify("textDocument/didOpen", { textDocument: { uri, languageId: "lean4", version: 1, text: "import Mathlib\nexample : (2 : ℕ) + 2 = 4 := by norm_num\n" } });
await lsp.request("textDocument/waitForDiagnostics", { uri, version: 1 });
await lsp.stop();
if (errors.length) {
  console.error(`Lean couldn't check a Mathlib file:\n${errors.join("\n")}`);
  process.exit(1);
}
console.error(`Mathlib loads (${Math.round((Date.now() - t0) / 1000)} s)`);
process.exit(0);
