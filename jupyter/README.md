# Jupyter notebooks on Automerge

Two tools for the same `jupyter-notebook` document, so one notebook can be opened in either:

| Folder | Tool | What it is |
|---|---|---|
| `lab/` | Jupyter Notebook (JupyterLab) | The real JupyterLite Notebook app in an iframe. An extension (`lab/extension`) gives it an Automerge-backed `ISharedNotebook` and a Patchwork contents drive. It keeps JupyterLab's extensions and polish. |
| `native/` | Jupyter Notebook | A notebook UI built for Patchwork in Solid and CodeMirror. It uses JupyterLab only for its lower-level parts: the kernel protocol (`@jupyterlab/services`), output renderers (`@jupyterlab/rendermime`) and the Pyodide kernel (`@jupyterlite/pyodide-kernel`, run without the JupyterLite app). |
| `shared/` | — | What both tools rely on: the document schema and nbformat conversion, the diff against a compared draft, the datatype and `.ipynb` import, and the `patchwork` Python package with its kernel-side node (`pyfs/`). |

The document schema in `shared/schema.ts` is the contract between the two tools. Both run Python in the browser with Pyodide, offline, and `import patchwork` mounts Patchwork files and folders in either.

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
pnpm test                                         # lab/extension unit tests (vitest)
vite build --config dev/vite.config.ts
node dev/e2e.mjs [lab] [native]                   # headless Chrome; CHROME_PATH to pick one
```

`dev/harness.html?tool=native` (or `lab`) shows either tool on a local repo. `dev/kernel.html` starts the native Pyodide kernel on its own.
