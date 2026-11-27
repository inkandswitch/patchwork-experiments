import * as A from "@automerge/automerge/slim"
import { initializeWasm, Repo, type AutomergeUrl, type DocHandle, type PeerId } from "@automerge/automerge-repo/slim"
import { IndexedDBStorageAdapter } from "@automerge/automerge-repo-storage-indexeddb"
import { accept } from "@inkandswitch/patchwork-providers"
// @ts-ignore — the default init is a wasm-bindgen runtime helper not in the .d.ts
import initSubduction, { MemorySigner } from "@automerge/automerge-subduction/slim"
import automergeWasm from "@automerge/automerge/automerge.wasm?url"
import subductionWasm from "@automerge/automerge-subduction/wasm?url"
import { JupyterNotebookDatatype } from "../shared/datatype"

/** Stands in for Patchwork: a tab Repo like createRepo()'s, without a server, showing one notebook. */
async function main() {
  await Promise.all([initializeWasm(new Request(automergeWasm)), initSubduction(new Request(subductionWasm))])
  const storage = new IndexedDBStorageAdapter()
  const repo = new Repo({
    storage,
    signer: await loadSigner(storage),
    peerId: `patchwork-tab-${crypto.randomUUID()}` as PeerId,
    subductionWebsocketEndpoints: [],
    headsChannel: "patchwork-heads",
  })
  Object.assign(window, { repo })

  const url = new URLSearchParams(location.search).get("doc") as AutomergeUrl | null
  const handle = url ? await repo.find<any>(url) : repo.create<any>()
  if (!url) {
    handle.change((doc: any) => {
      doc["@patchwork"] = { type: "jupyter-notebook" }
      JupyterNotebookDatatype.init(doc)
    })
    const params = new URLSearchParams(location.search)
    params.set("doc", handle.url)
    history.replaceState(null, "", `?${params}`)
  }
  const heads = new URLSearchParams(location.search).get("heads")
  const shown = overlay(heads ? handle.view(heads.split(",") as any) : handle)
  const compare = compareView(document.body, shown.url)
  Object.assign(window, { harness: { A, repo, handle, shown, compare } })
  // ?tool=native shows the Patchwork-native notebook; anything else, the JupyterLab one.
  const tool = new URLSearchParams(location.search).get("tool") === "native"
    ? (await import("../native/tool")).default
    : (await import("../lab/tool")).default
  tool(shown, document.getElementById("app")!)
}

type CompareOptions = { mode?: string; collapsed?: boolean; merging?: boolean }

/** The draft shown, and the merge of it into main, as overlays. */
const DRAFT = "automerge:harness-draft"
const MERGE = "automerge:harness-merge"

type Shown = { other: DocHandle<any> | "missing"; mode: string; collapsed: boolean; merging: boolean }

/**
 * Like strand's providers while the draft shown is compared with main (see
 * docs/drafts-and-compare.md there): answers `compare-mode:view` with the
 * mode, `compare` and `overlays` with the draft (or its merge into main)
 * against main, and `overlay:members` and `repo:handle-descriptor` with
 * the notebook at `url` in the draft, and `other` as main's version of it, or none when it's "missing".
 * Nothing is compared when `other` is null.
 */
function compareView(element: HTMLElement, url: string): (other: DocHandle<any> | "missing" | null, options?: CompareOptions) => void {
  let shown: Shown | null = null
  const answers: Record<string, (selector: any) => unknown> = {
    "compare-mode:view": () => (shown ? { mode: shown.mode, options: { collapsed: shown.collapsed } } : null),
    compare: () =>
      !shown
        ? null
        : shown.merging
          ? { kind: "merge", a: MERGE, b: null, source: DRAFT, target: null, published: false }
          : { kind: "compare", a: DRAFT, b: null, aAt: null, bAt: null },
    overlays: () => ({
      checkedOut: shown ? (shown.merging ? MERGE : DRAFT) : null,
      at: null,
      drafts: [{ url: DRAFT, name: "Draft" }],
      merges: [{ url: MERGE, source: DRAFT, target: null }],
    }),
    "overlay:members": selector => {
      if (selector.overlay !== null) return [{ url }]
      return shown && shown.other !== "missing" ? [{ url: shown.other.url }] : []
    },
    "repo:handle-descriptor": selector =>
      selector.overlay === null && shown && shown.other !== "missing" ? { url: shown.other.url } : null,
  }
  const subscribers = new Set<{ selector: any; respond: (value: unknown) => void }>()
  element.addEventListener("patchwork:subscribe", event => {
    const selector = event.detail.selector as any
    const answer = answers[selector.type]
    if (!answer) return
    accept<unknown>(event, respond => {
      const subscriber = { selector, respond }
      respond(answer(selector))
      subscribers.add(subscriber)
      return () => subscribers.delete(subscriber)
    })
  })
  return (other, options = {}) => {
    shown = other
      ? { other, mode: options.mode ?? "inline", collapsed: !!options.collapsed, merging: !!options.merging }
      : null
    for (const { selector, respond } of subscribers) respond(answers[selector.type](selector))
  }
}

/**
 * Like Patchwork's OverlayHandle: keeps presenting `initial`'s url while
 * `swap` re-points it at a draft or a view at some heads, announcing the
 * swap as a `change` with `scopeReplaced`.
 */
function overlay(initial: DocHandle<any>): DocHandle<any> & { swap(next: DocHandle<any>): void } {
  let backing = initial
  const listeners = new Map<string, Set<(payload: any) => void>>()
  const forwarders = Object.fromEntries(
    ["change", "ephemeral-message"].map(event => [
      event,
      (payload: any) => listeners.get(event)?.forEach(listener => listener({ ...payload, handle: self })),
    ]),
  )
  const attach = (handle: DocHandle<any>) => Object.entries(forwarders).forEach(([e, f]) => handle.on(e as any, f))
  const detach = (handle: DocHandle<any>) => Object.entries(forwarders).forEach(([e, f]) => handle.off(e as any, f))
  const own: Record<string, unknown> = {
    url: initial.url,
    documentId: initial.documentId,
    on(event: string, listener: (payload: any) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(listener)
      return self
    },
    off(event: string, listener: (payload: any) => void) {
      listeners.get(event)?.delete(listener)
      return self
    },
    swap(next: DocHandle<any>) {
      const before = backing.doc()
      detach(backing)
      backing = next
      attach(backing)
      const after = backing.doc()
      forwarders.change({ doc: after, patches: [], scopeReplaced: true, patchInfo: { before, after, source: "change" } })
    },
  }
  const self: any = new Proxy(own, {
    get(target, key: string) {
      if (key in target) return target[key]
      const value = (backing as any)[key]
      return typeof value === "function" ? value.bind(backing) : value
    },
  })
  attach(backing)
  return self
}

async function loadSigner(storage: IndexedDBStorageAdapter): Promise<MemorySigner> {
  const key = ["patchwork", "subduction-signer"]
  const stored = await storage.load(key)
  if (stored) return MemorySigner.fromBytes(stored)
  const seed = crypto.getRandomValues(new Uint8Array(32))
  await storage.save(key, seed)
  return MemorySigner.fromBytes(seed)
}

void main()
