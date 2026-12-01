/**
 * Plugin registration — metadata only, as Patchwork evaluates this module in
 * a worker and clones every entry; each implementation is behind its load().
 */

const CELLS = {
  description:
    'Which cells: "all" (the default: every code cell, in order), or a list of cell numbers counted from 1 over all cells, as this tool and the register print them ("cell 3"), or cell ids.',
  anyOf: [{ type: "string", enum: ["all"] }, { type: "array", items: { type: ["number", "string"] } }],
}

export const plugins = [
  {
    type: "patchwork:datatype",
    id: "jupyter-notebook",
    name: "Jupyter Notebook",
    icon: "NotebookPen",
    async load() {
      return (await import("../shared/datatype")).JupyterNotebookDatatype
    },
  },
  // The datatype's own id, so Patchwork opens notebooks with it by default.
  {
    type: "patchwork:tool",
    id: "jupyter-notebook",
    name: "Jupyter Notebook",
    icon: "NotebookPen",
    supportedDatatypes: ["jupyter-notebook"],
    async load() {
      return (await import("../native/tool")).default
    },
  },
  {
    type: "patchwork:tool",
    id: "jupyter-notebook-lab",
    name: "Jupyter Notebook (JupyterLab)",
    icon: "NotebookPen",
    supportedDatatypes: ["jupyter-notebook"],
    async load() {
      return (await import("../lab/tool")).default
    },
  },
  {
    type: "patchwork:action",
    id: "jupyter-notebook-import",
    name: "Open as Jupyter Notebook",
    icon: "NotebookPen",
    supportedDatatypes: ["file"],
    async load() {
      return (await import("../shared/import")).importIpynb
    },
  },
  {
    type: "agent:tool",
    id: "notebook_run",
    name: "Run a notebook",
    // A browser pool's dedicated run worker can start the Pyodide worker itself.
    where: "worker",
    requiresWebWorker: true,
    supportedDatatypes: ["jupyter-notebook"],
    risk: "edit",
    // Described in every request (agent/TOOLS.md, `upfront`): a model that
    // does not know it can compute works numbers out in its head instead.
    upfront: true,
    description:
      "Python in a Jupyter notebook (Pyodide, with numpy, pandas and matplotlib): compute here whatever follows from other numbers — sizes, loads, costs, unit conversions, tables, plots — so the working stays in a document someone can read and rerun, instead of being worked out in your head. Pass `code` to add it as a new cell and run it in one call; its printed output, its value and any figure it draws come back. Build up a calculation a cell at a time and check each result before the next. Start a notebook with doc_create (datatype jupyter-notebook) when the work has none.\n\nIt runs a notebook's cells headless, the way a person runs them: first every linked document (the notebook's imports) is read as it is now and made importable from Python as a module, then the cells run in Pyodide, their outputs and execution counts are written into the notebook for anyone watching, and the run is recorded in the notebook (when, each import's version, the code's fingerprint). Returns, per cell, ok or the error with its traceback's tail, the `id value` result lines the cells printed (what an assumptions register reads), and the tail of what they printed. Calls in the same runner reuse the notebook kernel. In a fresh runner, run all prerequisite cells; `restart` starts a fresh one. To link a document, pass `link`: an assumptions register imports as its Python export (`import nootka as reg; reg.boat_mass_kg`), another notebook as its code cells (its functions), a .py file as its text, anything else as its JSON in the dict `data`. In a cell, `patchwork.load(url_or_import_name)` reads any document as plain Python (dicts, lists, str, numbers; `as_=\"json\"` for its datatype's JSON view, a register's flat id → value dict); write the URL literally in the code so the run reads it first. Every document read, and the keys read from it, is recorded, so the report says whether the notebook was stale before the run and why; `check` asks that alone, without running. Never paste a register's values or another notebook's code into a cell; link or load it.",
    input_schema: {
      type: "object",
      required: ["url"],
      properties: {
        url: { type: "string", description: "automerge: URL of the notebook." },
        code: {
          type: "string",
          description:
            "Python to add to the notebook as a new code cell, after the last one, and run. Unless `cells` says otherwise, that cell alone runs when the notebook's kernel is still up from an earlier call; otherwise every code cell runs in order first, so what earlier cells define is there.",
        },
        cells: CELLS,
        restart: { type: "boolean", description: "Start a fresh kernel first, throwing away what earlier calls defined. Default false: carry on in the kernel earlier calls left, or a fresh one when there is none." },
        link: {
          type: "array",
          description: "Documents to link before running, each importable as a Python module: { url, name? }. `name` defaults to one made from the document's title; linking a document already linked renames it.",
          items: {
            type: "object",
            required: ["url"],
            properties: {
              url: { type: "string", description: "automerge: URL of the document to import." },
              name: { type: "string", description: "The Python module name, e.g. 'register' or 'hull_model'." },
            },
          },
        },
        unlink: { type: "array", items: { type: "string" }, description: "Import names to remove before running." },
        check: { type: "boolean", description: "Only say whether the notebook is stale — whether anything its last run read has changed in what it read — and why, without running anything. Cheap." },
        timeout: { type: "number", description: "Seconds the whole run may take before the kernel is shut down. Default 600, at most 1800." },
      },
    },
    async load() {
      return (await import("./agent-tool")).notebookRun
    },
  },
]
