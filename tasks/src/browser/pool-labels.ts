// What this browser has, beyond being a browser: the labels its person gave
// it, kept in localStorage, since they are about this device and not the
// account (the account's other devices are other machines), and how much
// memory the browser says it has.

import { parseLabels, ramLabels } from '../labels';
import { localSetting } from './local-setting';

/**
 * The labels this browser's person gave it, separated by commas, kept under
 * `patchwork-tasks-pool-labels`; a change in this tab is fired on `window`
 * under the same name.
 */
const given = localSetting('patchwork-tasks-pool-labels', 'patchwork-tasks-pool-labels');

/** The labels this browser's person gave it. None where localStorage cannot be read. */
export function givenLabels(): string[] {
  return parseLabels(given.get());
}

/** Gives this browser these labels (as typed: commas or spaces between them), and returns those that were kept. */
export function giveLabels(text: string): string[] {
  const labels = parseLabels(text);
  given.set(labels.join(','));
  return labels;
}

/** What this browser's pool has besides `browser` and its own name: its memory, and what its person gave it. */
export function browserLabels(): string[] {
  return [...ramLabels((navigator as any).deviceMemory), ...givenLabels()];
}

/** Calls `listener` when the labels change, in this tab or another. Returns how to stop. */
export const onLabelsChange = given.onChange;
