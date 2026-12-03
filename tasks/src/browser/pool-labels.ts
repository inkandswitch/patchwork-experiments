// What this browser has, beyond being a browser: the labels its person gave
// it, kept in localStorage, since they are about this device and not the
// account (the account's other devices are other machines), and how much
// memory the browser says it has.

import { parseLabels, ramLabels } from '../labels';

/** localStorage: the labels this browser's person gave it, separated by commas. */
export const LABELS_KEY = 'patchwork-tasks-pool-labels';

/** Fired on `window` when this tab changes the labels; other tabs get `storage`. */
const LABELS_CHANGED_EVENT = 'patchwork-tasks-pool-labels';

/** The labels this browser's person gave it. None where localStorage cannot be read. */
export function givenLabels(): string[] {
  try {
    return parseLabels(localStorage.getItem(LABELS_KEY));
  } catch {
    return [];
  }
}

/** Gives this browser these labels (as typed: commas or spaces between them), and returns those that were kept. */
export function giveLabels(text: string): string[] {
  const labels = parseLabels(text);
  localStorage.setItem(LABELS_KEY, labels.join(','));
  window.dispatchEvent(new Event(LABELS_CHANGED_EVENT));
  return labels;
}

/** What this browser's pool has besides `browser` and its own name: its memory, and what its person gave it. */
export function browserLabels(): string[] {
  return [...ramLabels((navigator as any).deviceMemory), ...givenLabels()];
}

/** Calls `listener` when the labels change, in this tab or another. Returns how to stop. */
export function onLabelsChange(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === LABELS_KEY) {
      listener();
    }
  };
  window.addEventListener(LABELS_CHANGED_EVENT, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(LABELS_CHANGED_EVENT, listener);
    window.removeEventListener('storage', onStorage);
  };
}
