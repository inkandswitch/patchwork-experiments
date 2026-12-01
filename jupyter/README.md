# Jupyter notebooks on Automerge

Two tools for the same `jupyter-notebook` document, so one notebook can be opened in either:

| Folder | Tool | What it is |
|---|---|---|
| `lab/` | Jupyter Notebook (JupyterLab) | The real JupyterLite Notebook app in an iframe. An extension (`lab/extension`) gives it an Automerge-backed `ISharedNotebook` and a Patchwork contents drive. It keeps JupyterLab's extensions and polish. |
| `native/` | Jupyter Notebook | A notebook UI built for Patchwork in Solid and CodeMirror. It uses JupyterLab only for its lower-level parts: the kernel protocol (`@jupyterlab/services`), output renderers (`@jupyterlab/rendermime`) and the Pyodide kernel (`@jupyterlite/pyodide-kernel`, run without the JupyterLite app). It takes part in strand's draft comparison (`native/src/compare/`). |
| `src/` | `notebook_run` (an agent tool) | Runs a notebook's cells headless, or says whether it is stale. The plugins are registered here. |
| `shared/` | — | What both tools rely on: the document schema and nbformat conversion, the datatype and `.ipynb` import, and the `patchwork` Python package with its kernel-side node (`pyfs/`). |

The document schema in `shared/schema.ts` is the contract between the two tools. Both run Python in the browser with Pyodide, offline, and `import patchwork` mounts Patchwork files and folders in either.

A notebook reads other documents live instead of holding pasted copies of
them, records what each run read, knows when it is out of date, and can be
run by the agent without a view. The native tool and `notebook_run` do this
(below, from "Reading other documents" to "For agents"). The JupyterLab tool
runs a notebook's cells without resolving its imports, so there an import or
`patchwork.load` raises.

## Building

```sh
pnpm run setup   # .venv (with uv) for the JupyterLite build, and node_modules
pnpm build       # build:lab, build:native, build:pyfs, build:tool
pnpm push        # build, then pushwork sync
```

- `setup` makes `.venv` with [uv](https://docs.astral.sh/uv/) (`uv venv`, then `uv pip install -r lab/requirements.txt`). That way it doesn't depend on the system Python having venv or pip.
- `build:native` needs only `python3` (standard library) and `node_modules`. It writes Pyodide and the kernel's piplite index to `dist/native/`.
- `build:lab` needs the venv. It runs `jupyter-builder` for the extension and `jupyter lite build` for the app, writing to `dist/lite/`. Check that `dist/lite/notebooks/index.html` exists before syncing, or the JupyterLab tool can't load.

## Checking

```sh
pnpm typecheck                                    # root (native, shared) and lab/extension
pnpm test                                         # root (test/) and lab/extension unit tests (vitest)
vite build --config dev/vite.config.ts
node dev/probe.mjs                                # notebook_run headless in Chromium (PROBE_PORT=… if 8766 is taken)
node dev/e2e.mjs [lab] [native]                   # headless Chrome; CHROME_PATH to pick one
```

`dev/harness.html?tool=native` (or `lab`) shows either tool on a local repo. `dev/kernel.html` starts the native Pyodide kernel on its own. `dev/probe.html` runs `notebook_run` on a notebook that imports a register and another notebook, then changes the register and checks staleness; then adds cells with `code` (in the live kernel, in an empty notebook, and a matplotlib plot).

## Reading other documents

### Imports

A notebook's imports are in its nbformat metadata, so it stays a valid
`.ipynb` and other tools carry them along:

```
metadata.patchwork.imports   [{ name, docUrl }]
```

Before every run each import is opened as it is now and written into the
kernel as a module called `name`, first on `sys.path`; modules from the last
run are dropped from `sys.modules` and rebound where the notebook already
holds them, so edits show. The module's source, in order:

1. **its datatype's hook**: the document's `@patchwork.type` looked up in the
   plugin registry; if the implementation has `asSource(doc, "py")` returning
   a string, that (an assumptions register gives its Python export:
   `import nootka as reg; reg.boat_mass_kg`);
2. **a file document named `*.py`**: its text;
3. **another notebook**: its code cells, run quietly as their own module
   (their prints stay out, `if __name__ == "__main__":` blocks don't run,
   `%magic` and `!shell` lines are skipped), so one notebook imports
   another's functions;
4. **anything else**: the document as JSON, bound as the dict `data`.

A document that can't be opened becomes a module that raises `ImportError`
saying so. A name that would hide a module Python already has (`json`,
`numpy`) stops the run before any cell, saying which.

### `patchwork.load`

```python
import patchwork
reg = patchwork.load("automerge:…")                  # or an import's name
reg["entries"]["pack_series"]["value"]["nominal"]
patchwork.load("nootka", as_="json")["pack_series"]   # the datatype's JSON view
```

`load` returns a document as plain Python. It is **synchronous**: before the
run the tool opens every document the run may load (its imports, and every
`automerge:` URL written literally in its code cells) and writes them into
the kernel, so nothing is fetched while a cell runs. That also makes the run
record complete by construction: a URL no cell names can't be loaded, and
`load` says to write it out or link it.

Automerge's values arrive as plain Python, everywhere they occur (top level,
nested, in lists): immutable and collaborative strings as `str`, counters as
`int`, bytes as `bytes`, dates as ISO 8601 `str` (UTC). Keys starting with
`@` are left out. One function does this (`docToJson` in
`shared/imports.ts`), for `load`, for imports bound as `data`, and for the
hashes in the run record; bytes travel as `{"$bytes": base64}`.

`as_="json"` asks the datatype for `asSource(doc, "json")` (an assumptions
register gives a flat id → value object) and falls back to the document.
Every `asSource` call (imports, `load`, staleness) gets
`{ for: <this notebook's URL> }` as its third argument, so a register can
leave out the results this notebook computes itself.
Values come back as read-only mappings and sequences that record what is
read; `.plain()` gives ordinary dicts and lists.

## Run record

Every run (a person's or `notebook_run`'s) writes `metadata.patchwork.run`,
replacing the last one. Its shape is a contract other packages read (the
assumptions register does):

```
at            ISO time the run started
finished      ISO time it ended; null while running
status        "running" | "ok" | "error" | "stopped"
by            "person" | "agent"
cells         ids of the code cells run, in order
kernel        "fresh" | "continued"
code          fingerprint of the notebook's code cells when it started
outputs       fingerprint of its outputs and execution counts when it finished
              (the register's runKey, computed the same way)
startHeads    the notebook's heads when the run began, before it wrote anything
finishHeads   its heads right after the last output write, taken before the
              change that finishes this record; that change writes only
              metadata.patchwork.run, so the outputs at finishHeads are the
              outputs after it. null while running
imports       [{ name, docUrl, title, heads, as, type, hash, problem? }]
              heads: the document's when it was resolved; as: "hook" |
              "py-file" | "notebook" | "json" | "missing"; hash: its module
              text's, without the header line
reads         [{ docUrl, title, heads, as: "raw" | "json",
                 paths: [{ path, keys?, hash }] }]
              every document the cells loaded, at the version they read,
              and each path they read: a value, or with `keys` a mapping's
              keys or a list's length; path [] is the whole document. hash
              is of what was there (docToJson, keys sorted)
problem       why it didn't start, when it couldn't (status "error", cells [])
error         the first cell that raised: { cell, number, ename, evalue }
              (number 1-based, evalue cut to 300 characters); absent on ok
```

A reader should trust only `status: "ok"` records with `finished` set, and
only for the outputs they describe (`outputs`, or the outputs at
`finishHeads`).

## Staleness and rerunning

A run is **stale** when something it read has changed in what it read
(`shared/staleness.ts`): an import's module text, or the value (or keys) at
a path a cell loaded. A change elsewhere in a document doesn't count, nor
does renaming it; a document that can no longer be opened does.

Only the last run is recorded, and a run that failed or was stopped may have
read nothing (it failed early), so it can't vouch for being current. Instead of
a staleness verdict the notebook_run report says "Its last run failed: <why>;
rerun it."

While the notebook is open, the view watches every document its last run
read. When the run goes stale it says so ("Stale: "Nootka assumptions"
changed (entries.pack_series.value) since the last run") with a **Rerun**
button. With **Rerun when inputs change** on (`metadata.patchwork.rerun`,
on unless set to false), it reruns all code cells once those documents have
been quiet for 3 s, so it doesn't run while someone is typing in the
register. When nobody has the notebook open nothing reruns; the register's
check flags the stale results, and a person or the agent reruns.

## In the native tool

Under the toolbar: **Imports** (each by its module name and its document's
title; click the title to open it, the name to rename it, × to remove it;
drop a document anywhere on the notebook to import it) and **Last run** (when,
by whom, how many cells, fresh or same kernel, and what it read by name and
version, marked when changed since).

## For agents

`notebook_run` declares `upfront: true` (the agent's TOOLS.md), so a model is
told of it in every request, by a description that says what it is for:
numbers that follow from other numbers, tables and plots, worked in a document
someone can read and rerun rather than in the model's head.

- Compute: `notebook_run { url, code }` adds `code` as a new cell after the
  last and runs it, in one call. With the notebook's kernel still up from an
  earlier call, only the new cell runs; otherwise every code cell runs in order
  first. The report gives the cell's value (its last expression) besides what
  it printed, and a figure it drew comes back as an image. A notebook made by
  `doc_create` (datatype `jupyter-notebook`) with no cells takes `code` too.
- Link documents instead of pasting them: `notebook_run { url, link: [{ url:
  <register>, name: "reg" }] }`, then `import reg` in a cell. Another
  notebook's functions: link it and `import model_1`. Or read any document
  with `patchwork.load("automerge:…")`, writing the URL in the cell.
- Run: `notebook_run { url }` runs every code cell in the browser pool’s dedicated worker; `cells: [3, 5]` (cell
  numbers from 1, as the report prints them, or ids) runs some, in the
  kernel earlier calls left in that runner. A fresh runner or `restart: true` starts fresh. Outputs and
  execution counts are written into the notebook as they arrive.
- The report: whether the notebook was stale before the run and why, one
  line per cell (ok, or the error and its traceback's tail), the `id value`
  result lines the cells printed (only lines whose id is an entry of a linked
  assumptions register, an import or a `patchwork.load`; none when no register
  is linked), the tail of what they printed, each cell's value, and which cells
  drew figures. No need to read outputs back cell by cell.
- Before it runs, notebook_run waits (up to 4 s) until this realm holds
  everything the sync server last advertised for the notebook
  (`handle.isCaughtUpWith`, `remote-heads`; `shared/sync.ts`), so a change made
  elsewhere a moment ago, such as a just-added import, is not missed. Offline or
  past the time it runs on what is here and the report says so.
- `notebook_run { url, check: true }` says whether it is stale, and why,
  without running anything.
- Editing imports by hand: `metadata.patchwork.imports` is a list of
  `{ name, docUrl }`.

The tool loads in a worker as well as a page: no DOM, no `window`, no bare
imports. Automerge comes from `ctx.automerge` or the page's importmap, else a
stand-in (`automergeStandIn`); the plugin registry from `ctx.plugins` or the
importmap, else none, and then an import that needed its datatype's hook is
bound as JSON and the report says so. Python runs in Pyodide in its own
Worker.

## Comparing drafts

The native tool takes part in strand's comparing as any view does (see "What a view does" in strand's `docs/drafts-and-compare.md`). It asks `compare-mode:view` for the mode and whether to fold unchanged cells away. It reads `compare` and `overlays` to tell which two versions are compared and which one it is. It finds the other version's notebook through `repo:handle-descriptor`, and treats it as missing there when `overlay:members` doesn't list it. It draws three modes:

- **Stacked**: the panel lays out both drafts' views. Each marks what its own draft changed since the two parted (their common ancestor): added cells, changed source and outputs, and removed cells where they were.
- **Side by side**: the notebook draws both versions in one scrolling list, a row per cell, matched by id. Differing cells and lines are amber on both sides. A cell only one side has is green where its draft added it, and red where the other draft took it out. The other version is read-only.
- **Combined**: the notebook draws both versions in one, read-only. Where they differ, this draft's cells and lines are in its colour and the other's are shown alongside in theirs.

Outputs count as different only when they show differently: an `execute_result`'s execution count, stream output split into pieces, and cell metadata don't count. While a merge is looked over, it shows the result and the target before it, in green and red.

The JupyterLab tool doesn't take part: the panel lays out two independent copies of it.
