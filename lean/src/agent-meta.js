// The agent's tool, as plain data: description and input schema, which the
// agent reads before it loads anything. Import-free, like everything
// src/index.js imports (it is evaluated in a worker and structuredClone'd).
// The executor is in src/agent-tools.js.

export const MAX_WAIT_SECONDS = 600;

export const AGENT_TOOLS = [
  {
    type: "agent:tool",
    id: "lean_check",
    name: "Check Lean",
    where: "worker",
    risk: "edit",
    description:
      "Check Lean 4 code (with all of Mathlib) and say what Lean says: every message (errors, warnings, #eval/#check output) as `line:column severity: text`, and the goal at the end of each line that has one. Give `source` to write the file's text first (a new Lean file is made when there's no `file`), or just `file` to read the latest check of a file people are editing. Checking happens on a Lean server (a daemon with Lean and Mathlib): a file keeps the server it has; a new file needs `server`, the server's inbox URL. A file in the folder of a Lean project the server builds (a folder with a lakefile, opened in the Lean project tool) is checked with that project's own Lean, dependencies and modules. The first check of a file that imports Mathlib can take minutes while the server loads it; later edits take a second or two. When the wait runs out, it says the check is still going: call again with the same `file` (and no `source`) to wait more.",
    input_schema: {
      type: "object",
      properties: {
        file: { type: "string", description: "automerge: URL of a Lean file (or any text file) to check. Leave out to make a new Lean file." },
        source: { type: "string", description: "The Lean code to write into the file before checking (the whole text). Leave out to check the text as it is." },
        server: { type: "string", description: "automerge: URL of a Lean server's inbox (a daemon's). Needed for a file that has no server yet." },
        title: { type: "string", description: "A new file's name, like `Primes.lean`." },
        folder: { type: "string", description: "automerge: URL of a folder to file a new Lean file in." },
        wait_seconds: { type: "number", description: `How long to wait for Lean (default 180, at most ${MAX_WAIT_SECONDS}).` },
        goals: { type: "boolean", description: "Include the goal after each line (default true)." },
      },
    },
    async load() {
      return (await import("./agent-tools.js")).checkTool;
    },
  },
];
