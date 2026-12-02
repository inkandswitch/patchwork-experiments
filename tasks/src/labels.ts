// What a machine has, as the labels a task can need (see `satisfies` in
// task-rules.js). Some a pool has by what it is (`browser`, `node`,
// `pool:<its id>`, `rules:<n>`, `ram:<gigabytes>`); the rest its person
// gives it, for what only they know: that this machine is near a database,
// has a program installed, has a GPU.

/** Labels a pool gives itself, which nobody may give it by hand: a machine that claimed another's would take its work. */
const RESERVED = /^(browser|node|pool:.*|rules:.*|ram:.*)$/;

/** Whether a label is one a person may give a machine: a plain word that is not one a pool gives itself. */
export const mayGive = (label: string) => label !== '' && !/[\s,]/.test(label) && label.length <= 64 && !RESERVED.test(label);

/**
 * The labels a person typed, separated by commas or spaces: each once, in
 * order, without those nobody may give by hand.
 */
export function parseLabels(text: unknown): string[] {
  const words = typeof text === 'string' ? text.split(/[\s,]+/) : [];
  return [...new Set(words.filter(mayGive))];
}

/** The sizes of memory a task can need, in gigabytes. */
const RAM_TIERS = [1, 2, 4, 8, 16, 32, 64, 128, 256];

/**
 * The labels of a machine with this much memory: `ram:<n>` for every size up
 * to its own, so that a task that needs `ram:16` runs on a machine with 32.
 * A browser says a rounded amount and stops at a ceiling
 * (`navigator.deviceMemory`, so as not to tell machines apart: 16 in Chrome
 * 158), so work that needs more than that runs only on a Node host. No
 * labels where the amount is not known (Safari and Firefox do not say).
 */
export function ramLabels(gigabytes: unknown): string[] {
  const has = Number(gigabytes);
  return Number.isFinite(has) && has > 0 ? RAM_TIERS.filter((tier) => tier <= has).map((tier) => `ram:${tier}`) : [];
}
