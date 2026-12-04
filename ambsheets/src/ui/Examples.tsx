// The example sheets, as they are offered inside a sheet: in the side panel, from the
// Examples button in the bar across the top (where the host doesn't list them itself:
// see listsExamples in ../host.ts), and on an empty sheet (Welcome in Details.tsx).
//
// Picking one makes the sheet that example. A sheet has nowhere else to put it.

import { For, Show } from 'solid-js';
import { examples, type Example } from '../examples';
import { posOf } from '../lang/values';
import { cellText } from '../model/compile';
import { decodeFilters } from '../model/savedFilters';
import { useSheet, type SheetState } from './state';

/** Makes the sheet the example: its cells, and its filters, in place of whatever was there. */
export function fill(s: SheetState, example: Example) {
  const updates = Object.entries(example.cells).map(([addr, text]) => ({ ...posOf(addr), text }));
  const written = new Set(updates.map(({ row, col }) => row + ',' + col));
  const data = s.data() ?? [];
  data.forEach((cells, row) =>
    cells?.forEach((_, col) => {
      if (cellText(data, row, col) !== '' && !written.has(row + ',' + col)) updates.push({ row, col, text: '' });
    }),
  );
  if (s.mode() !== 'auto') s.setEvaluation({ mode: 'auto' });
  s.setCells(updates);
  // (what was asked of the old cells says nothing about the new ones)
  if (s.filters().size > 0) s.clearFilters();
  for (const [id, filter] of decodeFilters(example.filters)) s.setFilter(id, filter);
}

export function ExampleList(props: { onPick: (example: Example) => void }) {
  return (
    <For each={examples}>
      {(example) => (
        <button class="example" onClick={() => props.onPick(example)}>
          <b>{example.name}</b>
          <span>{example.blurb}</span>
        </button>
      )}
    </For>
  );
}

/** What the side panel shows while the Examples button is on. */
export function ExamplesPanel() {
  const s = useSheet();
  return (
    <>
      <Show when={s.run().compiled.cells.size > 0}>
        <p class="hint">An example takes the place of what is in this sheet. Undo brings the cells back.</p>
      </Show>
      <ExampleList
        onPick={(example) => {
          fill(s, example);
          s.setPanel('cell');
        }}
      />
    </>
  );
}
