// notebook_run through the built plugin entry, in a worker or a page: a
// notebook that imports an assumptions register and another notebook, and
// loads the register with patchwork.load, run headless in Pyodide; then the
// register changes, in a value the run read and in one it didn't, and
// notebook_run's `check` says whether it is stale. dev/probe.mjs reads
// `window.probe`.
//
// The register's datatype is a stand-in with the same asSource contract as
// the assumptions package (`id = value` for "py", a flat object for "json"):
// this package can't import that one, and the hook is what's under test.
import { initializeWasm, Repo, type PeerId } from "@automerge/automerge-repo/slim"
// @ts-ignore — the default init is a wasm-bindgen runtime helper not in the .d.ts
import initSubduction, { MemorySigner } from "@automerge/automerge-subduction/slim"
import * as A from "@automerge/automerge/slim"
import automergeWasm from "@automerge/automerge/automerge.wasm?url"
import subductionWasm from "@automerge/automerge-subduction/wasm?url"
import type { notebookRun as NotebookRun } from "../src/agent-tool"

declare global {
  interface Window {
    probe: Promise<Record<string, unknown>>
  }
}

const I = (s: string) => new A.ImmutableString(s)
const code = (id: string, source: string) => ({ id: I(id), cell_type: I("code"), source, metadata: {}, outputs: [], execution_count: null })

/** The options each asSource call got: the notebook asks on its own behalf. */
const asked: Array<{ ext: string; for?: string }> = []
const registerType = {
  asSource(doc: any, ext: string, options?: { for?: string }) {
    asked.push({ ext, for: options?.for })
    const pairs = Object.entries(doc.entries ?? {}).map(([id, e]: any) => [id, e.value?.nominal] as const)
    if (ext === "py") return pairs.map(([id, v]) => `${id} = ${JSON.stringify(v)}`).join("\n") + "\n"
    if (ext === "json") return JSON.stringify(Object.fromEntries(pairs))
    return null
  },
}
const plugins = { getRegistry: (type: string) => (type === "patchwork:datatype" ? { get: (id: string) => (id === "assumptions" ? { id } : undefined), load: async (id: string) => (id === "assumptions" ? { module: registerType } : undefined) } : undefined) }

async function runProbe() {
  const entry = new URL(/* @vite-ignore */ "./index.js", import.meta.url).href
  const { plugins: installed } = await import(/* @vite-ignore */ entry)
  const tool = installed.find((plugin: { id: string }) => plugin.id === "notebook_run")
  if (tool?.where !== "worker" || !tool.supportedDatatypes?.includes("jupyter-notebook")) throw new Error("Notebook tool registration is missing")
  const notebookRun: typeof NotebookRun = await tool.load()
  await Promise.all([initializeWasm(new Request(automergeWasm)), initSubduction(new Request(subductionWasm))])
  const repo = new Repo({ signer: MemorySigner.fromBytes(crypto.getRandomValues(new Uint8Array(32))), peerId: `patchwork-tab-${crypto.randomUUID()}` as PeerId, subductionWebsocketEndpoints: [] } as any)
  const make = (value: any) => {
    const handle = repo.create<any>()
    handle.change((d: any) => Object.assign(d, value))
    return handle
  }
  const register = make({
    "@patchwork": { type: I("assumptions") },
    title: I("Nootka assumptions"),
    entries: { boat_mass_kg: { unit: I("kg"), value: { nominal: 8330 } }, boat_speed_kn: { unit: I("kn"), value: { nominal: 8 } }, boat_drag_N: { unit: I("N"), value: { nominal: 0 } } },
  })
  const model1 = make({
    "@patchwork": { type: I("jupyter-notebook") },
    title: I("Model 1"),
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [code("m1a", "def drag_N(mass_kg, speed_kn):\n    return 0.0147 * mass_kg * speed_kn\nprint('model 1 ran')  # stays out of Model 2's output")],
  })
  const model2 = make({
    "@patchwork": { type: I("jupyter-notebook") },
    title: I("Model 2"),
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      { id: I("md"), cell_type: I("markdown"), source: "# Model 2", metadata: {} },
      code("c1", "import reg, model_1\nimport patchwork\nraw = patchwork.load(" + JSON.stringify(register.url) + ")\nunit = raw['entries']['boat_mass_kg']['unit']\nprint(type(unit).__name__, unit)"),
      code("c2", "d = model_1.drag_N(reg.boat_mass_kg, patchwork.load('reg', as_='json')['boat_speed_kn'])\nprint(f'boat_drag_N {d:.1f}')"),
    ],
  })
  const ctx = { repo, plugins }
  const started = performance.now()
  const report = await notebookRun.execute({ url: model2.url, link: [{ url: register.url, name: "reg" }, { url: model1.url }] }, ctx as any)
  const elapsed = Math.round(performance.now() - started)
  const doc = model2.doc()
  const run = JSON.parse(JSON.stringify(doc.metadata.patchwork.run))
  const outputs = doc.cells.map((c: any) => (c.outputs ?? []).map((o: any) => String(o.text ?? "")).join(""))
  const counts = doc.cells.map((c: any) => c.execution_count ?? null)

  // A change to an entry the run didn't read through load, but the import reads the register whole.
  register.change((d: any) => (d.title = "Nootka assumptions (renamed)"))
  const afterRename = await notebookRun.execute({ url: model2.url, check: true }, ctx as any)
  register.change((d: any) => (d.entries.boat_mass_kg.value.nominal = 8900))
  const afterChange = await notebookRun.execute({ url: model2.url, check: true }, ctx as any)
  const rerun = await notebookRun.execute({ url: model2.url, cells: [3] }, ctx as any)
  const outputsAfter = model2.doc().cells.map((c: any) => (c.outputs ?? []).map((o: any) => String(o.text ?? "")).join(""))

  // `code`: a cell added and run in one call. In the kernel still up from the
  // rerun, only the new cell runs; in a notebook as doc_create makes it (no
  // cells), a fresh kernel; and a plot comes back as an image.
  const textOf = (out: any) => (typeof out === "string" ? out : out.text)
  const added = textOf(await notebookRun.execute({ url: model2.url, code: "doubled = round(d * 2, 1)\ndoubled" }, ctx as any))
  const scratch = make({ "@patchwork": { type: I("jupyter-notebook") }, title: I("Scratch"), nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] })
  const first = textOf(await notebookRun.execute({ url: scratch.url, code: "import numpy as np\nint(np.arange(4).sum())" }, ctx as any))
  const plot = await notebookRun.execute({ url: scratch.url, code: "import matplotlib.pyplot as plt\nplt.plot([1, 2, 3], [2, 4, 1])\nplt.show()" }, ctx as any)
  const plotted = { text: textOf(plot), image: typeof plot === "string" ? null : plot.image.slice(0, 40) }
  return { asked, notebook: model2.url, report, elapsed, run, outputs, counts, afterRename, afterChange, rerun, outputsAfter, added, first, plotted, scratchCells: scratch.doc().cells.length }
}

if (typeof document === "undefined") {
  runProbe().then(result => globalThis.postMessage(result), error => globalThis.postMessage({ error: String(error?.stack ?? error) }))
} else {
  window.probe = location.search === "?worker"
    ? new Promise(resolve => {
        const worker = new Worker(import.meta.url, { type: "module" })
        worker.onmessage = event => { resolve(event.data); worker.terminate() }
        worker.onerror = event => { resolve({ error: event.message }); worker.terminate() }
      })
    : runProbe().catch(error => ({ error: String(error?.stack ?? error) }))
  window.probe.then(result => {
    const output = document.createElement("pre")
    output.textContent = JSON.stringify(result, null, 2)
    document.body.append(output)
  })
}
