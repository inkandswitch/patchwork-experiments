import * as Automerge from "@automerge/automerge"
import type { DocHandle, Repo } from "@automerge/automerge-repo"
import { onCleanup } from "solid-js"
import { render } from "solid-js/web"
import { setAutomerge } from "../shared/automerge"
import { compareBaseline } from "../shared/baseline"
import { kernelConfig } from "../shared/kernel-config"
import type { NotebookDoc } from "../shared/schema"
import { kernelBootstrap } from "../shared/types"
import { trackDiff } from "./src/diff"
import { NotebookStore } from "./src/doc"
import { Executor } from "./src/execution"
import { PyodideKernelClient } from "./src/kernel/pyodide"
import { Notebook } from "./src/notebook"
import { createRenderMime } from "./src/outputs"
import css from "./src/style.css?inline"

declare global {
  interface Window {
    repo: Repo
  }
}

/** Built by native/scripts/build_kernel.py; chunks live in dist/, next to native/. */
const PYODIDE_URL = new URL(/* @vite-ignore */ "./native/pyodide/pyodide.mjs", import.meta.url).href

/**
 * The notebook UI built for Patchwork: Jupyter's kernel protocol and output
 * renderers, with cells, editing and diffs of its own, on the same document
 * the JupyterLab tool edits.
 */
export default function NativeNotebookTool(handle: DocHandle<NotebookDoc>, element: HTMLElement) {
  setAutomerge(Automerge)
  const style = document.createElement("style")
  style.textContent = css
  const host = document.createElement("div")
  host.className = "pwnb-host"
  element.append(style, host)
  const baseline = compareBaseline(element)

  const dispose = render(() => {
    const store = new NotebookStore(handle)
    // A point in history runs nothing, as in the JupyterLab tool.
    const kernel = handle.isReadOnly?.()
      ? undefined
      : new PyodideKernelClient({ pyodideUrl: PYODIDE_URL, bootstrap: kernelBootstrap(kernelConfig(window.repo)) })
    const executor = kernel && new Executor(store, kernel)
    onCleanup(() => {
      executor?.dispose()
      kernel?.dispose()
      store.dispose()
    })
    return (
      <Notebook
        store={store}
        rendermime={createRenderMime()}
        diff={trackDiff(store, baseline)}
        kernel={kernel}
        executor={executor}
      />
    )
  }, host)

  return () => {
    dispose()
    baseline.dispose()
    style.remove()
    host.remove()
  }
}
