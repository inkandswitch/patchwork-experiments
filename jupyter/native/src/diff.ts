import { type Accessor, createEffect, createSignal, on, onCleanup } from "solid-js"
import { type DeletedCell, notebookDiff, type NotebookDiff } from "../../shared/diff"
import type { Baseline } from "../../shared/types"
import type { NotebookStore } from "./doc"

/** Long enough to coalesce a burst of typing into one diff. */
const RECOMPUTE_DELAY_MS = 150

export type DiffState = {
  /** What changed since the compared version; null when nothing is compared. */
  diff: Accessor<NotebookDiff | null>
  /** Whether cells the diff doesn't touch are folded away ("changes only"). */
  collapsed: Accessor<boolean>
  /** Cells deleted in front of each surviving cell; `null` keys those after the last one. */
  deletedBefore: Accessor<Map<string | null, DeletedCell[]>>
}

/** Keeps the diff against the baseline current. Call inside a Solid owner. */
export function trackDiff(store: NotebookStore, baseline: Baseline | undefined): DiffState {
  const [diff, setDiff] = createSignal<NotebookDiff | null>(null)
  const [collapsed, setCollapsed] = createSignal(false)
  const [deletedBefore, setDeletedBefore] = createSignal(new Map<string | null, DeletedCell[]>())
  if (!baseline) return { diff, collapsed, deletedBefore }

  let timer: ReturnType<typeof setTimeout> | undefined
  const recompute = () => {
    const heads = baseline.current()
    const doc = store.doc()
    let next: NotebookDiff | null = null
    try {
      next = heads && doc ? notebookDiff(doc, heads) : null
    } catch (error) {
      console.warn("[jupyter] couldn't diff the notebook", error)
    }
    const deleted = new Map<string | null, DeletedCell[]>()
    for (const cell of next?.deleted ?? []) deleted.set(cell.before, [...(deleted.get(cell.before) ?? []), cell])
    setDiff(next)
    setDeletedBefore(deleted)
    setCollapsed(next !== null && baseline.collapsed())
  }
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(recompute, RECOMPUTE_DELAY_MS)
  }
  createEffect(on(store.doc, schedule))
  const unsubscribe = baseline.subscribe(schedule)
  onCleanup(() => {
    clearTimeout(timer)
    unsubscribe()
  })
  return { diff, collapsed, deletedBefore }
}
