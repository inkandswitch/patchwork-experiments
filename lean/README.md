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

## Documents

| Document | Written by | Holds |
|---|---|---|
| `lean` (or any text `file`) | people | `content` (the text); `lean.server`, `lean.check` (links) |
| `lean-check` | the tool once (`file`, `title`); then only the daemon | `heads` checked, `status`, `messages`, `processing`, `goals`, `daemon` |
| `lean-server` | people: `files[id]`; the daemon: the rest | the daemon's status (`daemon`), the files it checks, the ones open in Lean |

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

**Sandbox.** A file's `#eval` runs code, and a file reaches the daemon from
anyone with its link. So Lean runs under macOS `sandbox-exec`
(`daemon/sandbox.mjs`): no network; nothing under the home folder readable
but the toolchain (`~/.elan`) and the daemon's Lake project; nothing
writable but the project, and not its packages (Mathlib stays as built).
Files are never written to disk, so one file can't read another. Tested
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
