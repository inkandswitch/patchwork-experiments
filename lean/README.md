# Lean

Lean 4 with all of Mathlib in Patchwork. Write Lean in a document; Lean's
messages (errors, warnings, `#eval` and `#check` output) appear in the text,
and the goal at the end of the cursor's line appears beside it.

Lean itself runs on a **Lean server**: a daemon (`daemon/leand.mjs`) on your
machine or on another, running Lean's own language server (Lean 4.36.0,
Mathlib v4.36.0). It is an Automerge peer like any other, not a web service:
it syncs with the same server Patchwork does and nothing listens on a port.
The shape is `fea`'s and `openfoam`'s.

Running Lean in the browser (WebAssembly) is not done yet: see "Not yet".

## Use it

1. Once, on the machine that will check files:

   ```sh
   lean/daemon/setup.sh     # elan, Lean 4.36.0, Mathlib v4.36.0 and its prebuilt files (~7 GB)
   ```

2. Start the daemon:

   ```sh
   lean/daemon/start.sh     # prints the inbox link
   ```

3. In Patchwork, make a **Lean file** (new document menu), paste the inbox
   link into its Server box, and type. Any text `file` (a `.lean` file synced
   by pushwork, say) opens in the Lean tool too.

Type `\` and a name for a symbol: `\to` → `→`, `\N` → `ℕ`, `\and` → `∧`,
`\<>` → `⟨⟩`. The table is the one Lean's VS Code extension uses.

The first check of a file that imports Mathlib waits for Lean to load
Mathlib: about a minute, or several on a machine short of memory (Lean maps
~1.5 GB of Mathlib's files per open file, and if macOS can't keep them cached
it reads them from disk again). After that, each edit re-checks only the
commands after it, usually in well under a second.

## Projects

A folder with a `lakefile.toml` (or `lakefile.lean`) and `lean-toolchain` at
its top is a Lean project: open it with **Lean project** and give it a
server. The daemon then keeps a workspace for it
(`~/.patchwork-lean/projects/<folder id>`, `daemon/projects.mjs`):

1. **sync**: the folder's files, written there and kept in step as people
   edit, add or remove them (the folder docs are watched too);
2. **install**: the Lean `lean-toolchain` pins (official releases only);
3. **fetch**: the pinned dependencies (`lake env true`, then `lake exe
   cache get` for Mathlib's prebuilt files), sandboxed with network;
4. **build**: `lake build` of the default targets, sandboxed without
   network, read module by module (`daemon/build-log.mjs`) into the
   project's `lean-project` doc.

A change rebuilds after 30 quiet seconds; a download that doesn't finish
(the network) is retried with backoff, not reported as a failure. Files of
the project open in the Lean tool as usual and are checked by the
project's own `lake serve`, with its Lean and modules; their checks say so
(`daemon.lean`, `daemon.mathlib`, `daemon.project`). A file doesn't know its
folder, so the tool finds its project through the server's projects (each
project's doc lists its files).

Checked so far with a 757-file Lean 4.35 / Mathlib / TauCeti project:
fetch ~9 min, a full build of its default target ~2 min after that.

## Documents

| Document | Written by | Holds |
|---|---|---|
| `lean` (or any text `file`) | people | `content` (the text); `lean.server`, `lean.check` (links) |
| `lean-check` | the tool once (`file`, `title`); then only the daemon | `heads` checked, `status`, `messages`, `processing`, `goals`, `daemon` |
| `lean-project` | the tool once (`folder`, `title`); then only the daemon | `status`, `toolchain`, `deps`, `progress`, `counts`, `modules` (with Lean's messages where there are any), `files` (doc id → path) |
| `lean-server` | people: `files[id]` (with `project`), `projects[id]` (with `rebuild`); the daemon: the rest | the daemon's status (`daemon`), the files and projects it checks, the files open in Lean |

Who writes what never overlaps (`src/protocol.js` says it all and is
tested). A check records the **heads** of the text it is about, so a reader
always knows whether the messages are for the text on screen (`current`) or
an earlier one (`stale`). Messages and goals use lines and UTF-16 columns,
the units Lean's server, CodeMirror and JavaScript strings share.

Goals are read once per finished version: the goal at the end of every line
(`$/lean/plainGoal`), so anyone who opens the file sees them, with no
per-viewer requests. An empty list means the proof is finished there.

## The daemon

`daemon/leand.mjs`: the inbox, a heartbeat, Lean's server (restarted if it
stops). `daemon/sessions.mjs`: one open document in Lean's server per file,
at most `--max-open` (2) at once, least recently edited closed first, any
closed after 10 quiet minutes. Lean answers for a document version; each
version is the text at some heads, so every answer is written with its own
heads (never the latest's).

**Sandbox.** A file's `#eval` runs code (and so does a project's build:
its tactics and macros), and a file reaches the daemon from anyone with its
link. So Lean runs under macOS `sandbox-exec` (`daemon/sandbox.mjs`):
nothing under the home folder readable but the toolchain (`~/.elan`) and
the one workspace it works in; nothing writable but that workspace; no
network except while fetching a project's pinned dependencies. While
serving files, the workspace's packages are read-only (Mathlib stays as
built); a project's build may write its own. Single files are never written
to disk, so one can't read another; each project has a workspace of its own. Tested
against a hostile file (reads `~/.zshrc`, writes `~/`, runs `curl`): all
refused inside, all allowed outside. `--no-sandbox` turns it off, and the
server's page says so in red.

State lives in `~/.patchwork-lean` (`--state`): `config.json` (inbox url,
daemon id), `automerge/`, `project/` (the Lake project, made by `setup.sh`).

## Agents

`lean_check` (`src/agent-tools.js`): write Lean (a new file, or an existing
one), have it checked, and get back every message and the goal after each
line, as text. It makes the same writes the tool does (`src/model.js`).

## Tests and probes

`pnpm test`: the protocol, the Unicode input, LSP framing (every way a pipe
can split the bytes), the sessions' version → heads bookkeeping, the sandbox
profile. `node probes/net-run.mjs <inbox url>`: end to end through the real
sync server, as an agent: a fresh peer makes a Mathlib file, waits for Lean,
edits it, waits again.

## Not yet

- **Lean in the browser.** Full `import Mathlib` doesn't run in a browser
  today. The furthest anyone has got is QED64 (a fork of Lean 4.36.0 with
  64-bit wasm memory), which loads a ~4,500-module part of Mathlib and needs
  threads, so cross-origin isolation. A single-threaded build needs a
  sequential task manager in Lean's runtime first. Upstream is reviving its
  WebAssembly build (lean4#16134).
- The infoview's interactive parts (widgets, hovers, go to definition).
- Goals at a cursor inside a line (goals are per line end).
