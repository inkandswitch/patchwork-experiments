import { render } from 'solid-js/web';
import type { AmbsheetHandle } from './datatype';
import type { Host } from './host';
import { App } from './ui/App';
import css from './ui/styles.css?inline';

/**
 * Shows the ambsheet in `handle` inside `element`, for a host (see host.ts). Returns what
 * takes it away again.
 */
export function mount(handle: AmbsheetHandle, element: HTMLElement, host: Host): () => void {
  // The styles travel with the sheet (and are all scoped under .ambsheet): Patchwork
  // tools live in the light DOM, with no stylesheet of their own.
  const style = document.createElement('style');
  style.textContent = css;
  const root = document.createElement('div');
  root.className = 'ambsheet';
  element.append(style, root);

  const dispose = render(() => <App handle={handle} host={host} />, root);

  return () => {
    dispose();
    root.remove();
    style.remove();
  };
}
