import { render } from 'solid-js/web';
import type { AmbsheetHandle } from './datatype';
import type { Host } from './host';
import { App } from './ui/App';
import css from './ui/styles.css?inline';

/**
 * Shows the ambsheet in `handle` inside `element`, for a host (see host.ts). Returns what
 * takes it away again. `opensAt` is the cell to select at first (A1 if there is none).
 */
export function mount(handle: AmbsheetHandle, element: HTMLElement, host: Host, opensAt?: string): () => void {
  // The styles travel with the sheet (and are all scoped under .ambsheet): Patchwork
  // tools live in the light DOM, with no stylesheet of their own.
  const style = document.createElement('style');
  style.textContent = css;
  // (the frame is what the layout asks the width of: the sheet is laid out for the room
  // it is given, which in Patchwork is a pane, not the window)
  const frame = document.createElement('div');
  frame.className = 'ambsheet-frame';
  const root = document.createElement('div');
  root.className = 'ambsheet';
  frame.append(root);
  element.append(style, frame);

  const dispose = render(() => <App handle={handle} host={host} opensAt={opensAt} />, root);

  return () => {
    dispose();
    frame.remove();
    style.remove();
  };
}
