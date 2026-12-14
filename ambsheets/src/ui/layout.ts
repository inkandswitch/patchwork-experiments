// Which of the panels beside the grid are put away, to leave the grid the room.
//
// This is a preference of the person's and not a fact about a sheet, so it is kept in
// this browser and holds for every sheet that is shown in it.

import { createSignal } from 'solid-js';

export type Side = 'filters' | 'details';

const KEY = 'ambsheet-panels-closed';

const remembered = (): Side[] => {
  try {
    return (localStorage.getItem(KEY) ?? '').split(',').filter((side): side is Side => side === 'filters' || side === 'details');
  } catch {
    return [];
  }
};

const [closed, setClosed] = createSignal<ReadonlySet<Side>>(new Set(remembered()));

export const isOpen = (side: Side) => !closed().has(side);

export function setOpen(side: Side, open: boolean) {
  const next = new Set(closed());
  if (open) next.delete(side);
  else next.add(side);
  setClosed(next);
  try {
    localStorage.setItem(KEY, [...next].join(','));
  } catch {
    // (it is as it was, the next time)
  }
}
