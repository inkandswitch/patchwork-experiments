// Comparing the notebook with another version of it, as strand's panels
// ask any view to (docs/drafts-and-compare.md there, "What a view does"):
// the view asks `compare-mode:view` which mode to draw, given the ones it
// takes, and is told the mode and its options (folding what's unchanged
// away is one); `compare` says which two versions are compared, and
// `overlays` which one this view is, so the other is whichever it isn't.
// The other version's notebook is found where `repo:handle-descriptor`
// says, and it's missing there when `overlay:members` doesn't list it.
//
// - Stacked, the panel lays the two versions' views out itself, each
//   comparing itself with the other. Each marks what its own version changed
//   since the two parted: added cells, changed sources and outputs, removed
//   cells where they were.
// - Side by side, the notebook draws both versions, a row per cell, so they
//   line up and scroll together: cells and lines that differ in amber, a
//   cell only one side has in green where its version added it and in red
//   where the other took it out.
// - Combined (`inline`), the notebook draws both versions in one, read-only:
//   where they differ, this version's cells and lines in its colour and the
//   other's alongside in theirs. A merge, or two points in one history, read
//   from before to after: the result against what it was, in green and red.

import type { Doc, Heads } from "@automerge/automerge"
import { subscribe } from "@inkandswitch/patchwork-providers"
import { type Accessor, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { automerge } from "../../../shared/automerge"
import { readString } from "../../../shared/json"
import type { NotebookDoc } from "../../../shared/schema"
import type { NotebookStore } from "../doc"
import { commonAncestor } from "./ancestor"
import { type DeletedCell, notebookDiff, type NotebookDiff } from "./notebook-diff"
import { type VersionDiff, versionDiff } from "./versions"

export type CompareMode = "inline" | "side-by-side" | "stacked"

const MODES: readonly CompareMode[] = ["inline", "side-by-side", "stacked"]

/** The two versions' names: this view's, and the other's. */
export type Names = { ours: string; theirs: string }

// What strand's providers answer, as this reads them.
type ModeView = { mode: string; options: { collapsed?: boolean } | null } | null
type Overlay = string | null
/** A point in an overlay's history; null for its working copy. */
type At = string | null
type OverlaysState = {
  checkedOut: Overlay
  at?: At
  drafts: { url: string; name: string }[]
  merges: { url: string; source: Overlay; target: Overlay }[]
}
type Comparison =
  | { kind: "compare"; a: Overlay; b: Overlay; aAt?: At; bAt?: At }
  | { kind: "merge"; a: string; b: Overlay; source: Overlay; target: Overlay; published: boolean }
  | null
type Member = { url: string }
/** Where a version of the notebook lives. */
type Descriptor = { url: string; cloneUrl?: string }

type Handle = {
  url: string
  doc(): unknown
  on(event: "change", listener: () => void): void
  off(event: "change", listener: () => void): void
}
/** The repo a tool is handed: Patchwork's, over the page's base repo. */
type ViewRepo = { baseRepo?: ViewRepo; find(url: string): Promise<Handle> }

/** What's compared, while it is in a mode the notebook shows. */
export type Compared = {
  mode: CompareMode
  collapsed: boolean
  /** a merge, or two points in one history: before is the other version, after this one */
  merging: boolean
  names: Names | null
  /** The other version; null when it doesn't have the notebook. */
  theirs: Doc<NotebookDoc> | null
}

/**
 * Asks the panel around `element` what the notebook at `url` is compared
 * with. Null while nothing is, or the mode is one the notebook doesn't take.
 * `repo` finds the other version. Call inside a Solid owner.
 */
export function watchCompare(element: HTMLElement, url: string, repo: ViewRepo | undefined): Accessor<Compared | null> {
  const view = stream<ModeView>(element, {
    type: "compare-mode:view",
    modes: { inline: true, "side-by-side": true, stacked: true },
    draws: ["side-by-side"],
    collapses: [...MODES],
    prefers: "inline",
  })
  const comparison = stream<Comparison>(element, { type: "compare" })
  const overlays = stream<OverlaysState>(element, { type: "overlays" })

  // Which side this view is: A's, or B's inside a mode that lays out both.
  // Two points in one overlay's history are told apart by the point.
  const isA = () => {
    const current = comparison()
    const state = overlays()
    if (!current || !state) return false
    if (current.kind === "merge") return state.checkedOut === current.a
    return state.checkedOut === current.a && (state.at ?? null) === (current.aAt ?? null)
  }
  // The other version: B to A's view, A to B's.
  const other = createMemo<{ overlay: Overlay; at: At } | undefined>(
    () => {
      const current = comparison()
      if (!current || !overlays()) return undefined
      if (isA()) return { overlay: current.b, at: current.kind === "compare" ? (current.bAt ?? null) : null }
      return { overlay: current.a, at: current.kind === "compare" ? (current.aAt ?? null) : null }
    },
    undefined,
    { equals: (x, y) => x?.overlay === y?.overlay && x?.at === y?.at },
  )
  // Read from before to after: a merge, as its own view shows it, or two
  // points in one history, as the later one shows them.
  const beforeAfter = () => {
    const current = comparison()
    if (!current || !isA()) return false
    return current.kind === "merge" || current.a === current.b
  }
  const id = documentId(url)

  // Whether the other version has the notebook at all.
  const [missing, setMissing] = createSignal<boolean>()
  createEffect(() => {
    const current = other()
    setMissing(undefined)
    if (!current) return
    onCleanup(
      subscribe(element, { type: "overlay:members", overlay: current.overlay, at: current.at } as never, value => {
        const members = (value as unknown as Member[] | null) ?? []
        setMissing(!members.some(member => documentId(member.url) === id))
      }),
    )
  })

  // The other version's notebook, as it changes, where the overlay provider
  // says it lives.
  const [theirs, setTheirs] = createSignal<Doc<NotebookDoc>>()
  createEffect(() => {
    const current = other()
    setTheirs(undefined)
    if (!current || !repo) return
    const base = repo.baseRepo ?? repo
    let found: Handle | undefined
    let asked = 0
    const read = () => setTheirs(() => found?.doc() as Doc<NotebookDoc> | undefined)
    const drop = () => {
      found?.off("change", read)
      found = undefined
    }
    const unsubscribe = subscribe(
      element,
      { type: "repo:handle-descriptor", url: `automerge:${id}`, overlay: current.overlay, at: current.at } as never,
      value => {
        const answer = value as unknown as Descriptor | null
        const mine = ++asked
        drop()
        if (!answer) return setTheirs(undefined)
        base.find(answer.cloneUrl ?? answer.url).then(
          next => {
            if (mine !== asked) return
            found = next
            read()
            next.on("change", read)
          },
          error => console.warn("[jupyter] couldn't read the version compared with", error),
        )
      },
    )
    onCleanup(() => {
      asked++
      unsubscribe()
      drop()
    })
  })

  const names = createMemo<Names | null>(
    () => {
      const state = overlays()
      const current = other()
      if (!state || !current) return null
      if (beforeAfter()) return { ours: "After", theirs: "Before" }
      return { ours: overlayName(state, state.checkedOut), theirs: overlayName(state, current.overlay) }
    },
    null,
    { equals: (x, y) => x?.ours === y?.ours && x?.theirs === y?.theirs },
  )

  return createMemo<Compared | null>(() => {
    const current = view()
    const mode = MODES.find(each => each === current?.mode)
    if (!current || !mode || !other()) return null
    const absent = missing()
    if (absent === undefined) return null
    const doc = absent ? null : theirs()
    if (doc === undefined) return null
    return {
      mode,
      collapsed: !!current.options?.collapsed,
      merging: beforeAfter(),
      names: names(),
      theirs: doc,
    }
  })
}

/** A provider's answers to `selector`, as they come; null until the first. */
function stream<T>(element: HTMLElement, selector: Record<string, unknown> & { type: string }): Accessor<T | null> {
  const [value, setValue] = createSignal<T | null>(null)
  onCleanup(subscribe(element, selector as never, next => setValue(() => (next as unknown as T) ?? null)))
  return value
}

/** What an overlay is called: main, a draft's name, or a merge's two sides. */
function overlayName(state: OverlaysState, overlay: Overlay): string {
  if (overlay === null) return "Main"
  const draft = state.drafts.find(entry => entry.url === overlay)
  if (draft) return draft.name
  const merge = state.merges.find(entry => entry.url === overlay)
  return merge ? `${overlayName(state, merge.source)} → ${overlayName(state, merge.target)}` : ""
}

function documentId(url: string): string {
  return url.replace(/^automerge:/, "").split(/[/#]/)[0]
}

export type CompareState = {
  mode: Accessor<CompareMode | null>
  collapsed: Accessor<boolean>
  merging: Accessor<boolean>
  names: Accessor<Names | null>
  /** Stacked: what this draft changed since the drafts parted. */
  own: Accessor<NotebookDiff | null>
  /** Combined and side by side: how this version differs from the other. */
  versions: Accessor<VersionDiff | null>
  /** Side by side: the other version. */
  theirs: Accessor<NotebookDoc | null>
  /** Side by side: the cells the drafts had where they parted, to tell who added or removed a cell. */
  parted: Accessor<ReadonlySet<string>>
  /**
   * Cells this version doesn't have, shown where they'd be: the ones this
   * draft removed (stacked) or the other version's (combined, side by side).
   * Keyed by the cell they come before; null after the last.
   */
  ghosts: Accessor<Map<string | null, DeletedCell[]>>
}

/** Long enough to coalesce a burst of typing into one comparison. */
const RECOMPUTE_DELAY_MS = 150

/** Keeps the comparison current as either version changes. Call inside a Solid owner. */
export function trackCompare(store: NotebookStore, compared: Accessor<Compared | null>): CompareState {
  const [own, setOwn] = createSignal<NotebookDiff | null>(null)
  const [versions, setVersions] = createSignal<VersionDiff | null>(null)
  const [ghosts, setGhosts] = createSignal(new Map<string | null, DeletedCell[]>())
  const [parted, setParted] = createSignal<ReadonlySet<string>>(new Set())
  const [shown, setShown] = createSignal<Compared | null>(null)

  const recompute = () => {
    const current = compared()
    const doc = store.current() as Doc<NotebookDoc> | undefined
    let nextOwn: NotebookDiff | null = null
    let nextVersions: VersionDiff | null = null
    let nextParted: ReadonlySet<string> = new Set()
    try {
      if (current && doc) {
        if (current.mode === "stacked") nextOwn = notebookDiff(doc, baseOf(doc, current))
        else nextVersions = combined(doc, current)
        if (current.mode === "side-by-side") nextParted = cellsAt(doc, baseOf(doc, current))
      }
    } catch (error) {
      console.warn("[jupyter] couldn't compare the notebook", error)
    }
    const placed = new Map<string | null, DeletedCell[]>()
    for (const cell of nextOwn?.deleted ?? nextVersions?.theirs ?? []) {
      placed.set(cell.before, [...(placed.get(cell.before) ?? []), cell])
    }
    setOwn(nextOwn)
    setVersions(nextVersions)
    setParted(nextParted)
    setGhosts(placed)
    setShown(current && (nextOwn || nextVersions) ? current : null)
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(recompute, RECOMPUTE_DELAY_MS)
  }
  createEffect(on(compared, recompute))
  createEffect(on(store.doc, schedule, { defer: true }))
  onCleanup(() => clearTimeout(timer))

  return {
    mode: () => shown()?.mode ?? null,
    collapsed: () => !!shown()?.collapsed,
    merging: () => !!shown()?.merging,
    names: () => shown()?.names ?? null,
    own,
    versions,
    theirs: () => shown()?.theirs ?? null,
    parted,
    ghosts,
  }
}

/**
 * What this draft's changes are marked against: where the drafts parted.
 * When the other draft doesn't have the notebook, all of it is new here,
 * unless a merge takes it out, which leaves this side as it was.
 */
function baseOf(doc: Doc<NotebookDoc>, current: Compared): Heads {
  if (!current.theirs) return current.merging ? automerge().getHeads(doc) : []
  return commonAncestor(doc, current.theirs)
}

/** The ids of the cells `doc` had at `heads`. */
function cellsAt(doc: Doc<NotebookDoc>, heads: Heads): ReadonlySet<string> {
  return new Set((automerge().view(doc, heads).cells ?? []).map(cell => readString(cell.id)))
}

function combined(doc: Doc<NotebookDoc>, current: Compared): VersionDiff {
  if (current.theirs) return versionDiff(doc, current.theirs)
  // The other draft doesn't have it: all of it is this draft's, unless a
  // merge takes it out, which leaves nothing to mark.
  const cells = new Map(
    current.merging ? [] : (doc.cells ?? []).map(cell => [readString(cell.id), { type: "ours" as const }]),
  )
  return { cells, theirs: [] }
}
