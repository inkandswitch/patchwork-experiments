/**
 * The few constants the brief's and the workflow's interface declarations
 * need (workflow/brief-meta.js, workflow/workflow-meta.js). No imports: the
 * package's index.js registers those declarations, and a module it imports
 * must load in a worker with no importmap. plan.js and brief.js export them.
 */

/** Model tiers a step runs on. */
export const TIERS = ["deep", "standard", "fast"]

/** A step's budget in dollars by tier, unless it says its own. */
export const DEFAULT_STEP_BUDGETS = { deep: 5, standard: 2, fast: 0.5 }

/** What an edit of a step that has not started may change. */
export const EDITABLE = ["title", "prompt", "why", "after", "where", "tier", "budget", "access", "tools", "subject", "goal"]

export const BRIEF_TYPE = "agent-brief"

/** The kinds of brief item besides goals, and the list each is kept in. */
export const KINDS = { constraint: "constraints", "non-goal": "constraints", decision: "decisions", question: "questions", finding: "findings" }
