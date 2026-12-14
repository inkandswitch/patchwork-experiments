import { Show } from 'solid-js';
import type { AmbsheetHandle } from '../datatype';
import type { Host } from '../host';
import { Answer } from './Answer';
import { AssistPopup } from './Assist';
import { ContextMenu } from './ContextMenu';
import { Details } from './Details';
import { FiltersPanel } from './FiltersPanel';
import { Grid } from './Grid';
import { setOpen } from './layout';
import { ScenarioBar } from './ScenarioBar';
import { StatusBar } from './StatusBar';
import { SheetProvider, createSheetState, useSheet } from './state';

export function App(props: { handle: AmbsheetHandle; host: Host; opensAt?: string }) {
  const state = createSheetState(props.handle, props.host, props.opensAt);
  return (
    <SheetProvider value={state}>
      <Show
        when={Array.isArray(state.data())}
        fallback={<div class="not-a-sheet">This document isn't an ambsheet (it has no cells).</div>}
      >
        <FormulaBar host={props.host} />
        <FiltersPanel />
        <div class="sheet-area">
          <ScenarioBar />
          <Answer />
          <Grid />
        </div>
        <Details />
        <StatusBar />
        <ContextMenu />
        <AssistPopup />
      </Show>
    </SheetProvider>
  );
}

/** The text of the selected cell, editable, across the top. */
function FormulaBar(props: { host: Host }) {
  const s = useSheet();
  let input!: HTMLInputElement;
  const editingHere = () => s.edit()?.where === 'bar';
  const focusGrid = () => input.closest('.ambsheet')?.querySelector<HTMLElement>('.grid')?.focus();
  // Examples and Reference are two things the side panel can show in place of the
  // selected cell. Pressing one again goes back to the cell.
  const turnTo = (panel: 'examples' | 'reference') => {
    s.setPanel(s.panel() === panel ? 'cell' : panel);
    if (s.panel() !== 'cell') setOpen('details', true);
  };

  return (
    <header class="formula-bar">
      <span class="address">{s.activeAddr()}</span>
      <input
        ref={input}
        spellcheck={false}
        placeholder="A value, several at once like {500, 1200}, or a formula like =SUM(B3:B5)"
        value={s.edit()?.text ?? s.text(s.selection())}
        onFocus={(e) => {
          if (!s.edit()) s.beginEdit('bar');
          const el = e.currentTarget;
          queueMicrotask(() => s.assist.refresh(el));
        }}
        onInput={(e) => {
          s.setEdit({ addr: s.activeAddr(), text: e.currentTarget.value, where: 'bar' });
          s.assist.refresh(e.currentTarget);
        }}
        onKeyUp={s.assist.onKeyUp}
        onClick={(e) => s.assist.refresh(e.currentTarget)}
        onKeyDown={(e) => {
          if (s.assist.onKeyDown(e)) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            s.commitEdit();
            focusGrid();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            s.cancelEdit();
            focusGrid();
          }
        }}
        onBlur={() => {
          s.assist.close();
          if (editingHere()) s.commitEdit();
        }}
      />
      <button class="tool" disabled={!s.canUndo()} title="Undo (Cmd/Ctrl+Z)" onClick={s.undo}>
        Undo
      </button>
      <button class="tool" disabled={!s.canRedo()} title="Redo (Cmd/Ctrl+Shift+Z)" onClick={s.redo}>
        Redo
      </button>
      <Show when={!props.host.listsExamples}>
        <button
          class="help"
          data-on={s.panel() === 'examples' ? '' : undefined}
          title="Sheets to start from, or to see what an ambsheet can do"
          onClick={() => turnTo('examples')}
        >
          Examples
        </button>
      </Show>
      <button
        class="help"
        data-on={s.panel() === 'reference' ? '' : undefined}
        title="Functions, syntax and keyboard shortcuts"
        onClick={() => turnTo('reference')}
      >
        Reference
      </button>
    </header>
  );
}
