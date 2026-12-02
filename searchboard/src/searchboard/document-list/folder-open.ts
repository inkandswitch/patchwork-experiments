import { createEffect, createSignal } from "solid-js";

/**
 * Whether a folder row is open, in two layers.
 *
 * `expanded` is the tree as you left it: your clicks, the hold-to-open on a
 * drag, the reveal of a selection. A filter puts a temporary view over it in
 * which every folder starts open (so matches inside show) and a toggle only
 * closes or reopens it in that view. Clearing the filter drops the view, and
 * the tree is exactly as it was before the search: nothing a search did, or
 * that you did during one, leaks into `expanded`.
 */
export function createFolderOpenState(filter: () => string) {
  const [expanded, setExpanded] = createSignal(false);
  const [closedInSearch, setClosedInSearch] = createSignal(false);

  // A fresh search starts with everything open again.
  createEffect(() => {
    if (!filter()) setClosedInSearch(false);
  });

  const searching = () => !!filter();
  const open = () => (searching() ? !closedInSearch() : expanded());

  return {
    /** what the row shows now */
    open,
    /** the tree's own state, under any search view */
    expanded,
    /** open it in whichever layer is showing */
    expand() {
      if (searching()) setClosedInSearch(false);
      else setExpanded(true);
    },
    /** flip it in whichever layer is showing */
    toggle() {
      if (searching()) setClosedInSearch((closed) => !closed);
      else setExpanded((yn) => !yn);
    },
    /** open it in the tree itself, search or not (reveal, create-inside) */
    reveal() {
      setExpanded(true);
    },
  };
}
