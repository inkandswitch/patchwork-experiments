/**
 * The few constants the workflow's interface declaration needs
 * (workflow/workflow-meta.js). No imports: the package's index.js registers
 * that declaration, and a module it imports must load in a worker with no
 * importmap. plan.js exports them.
 */

/** Model tiers a step runs on. */
export const TIERS = ["deep", "standard", "fast"]

/** A step's budget in dollars by tier, unless it says its own. */
export const DEFAULT_STEP_BUDGETS = { deep: 5, standard: 2, fast: 0.5 }

/** What an edit of a step that has not started may change. */
export const EDITABLE = ["title", "prompt", "why", "after", "where", "tier", "budget", "access", "tools", "subject"]
