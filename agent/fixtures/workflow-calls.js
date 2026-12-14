/**
 * Calls of the workflow's interface (workflow/workflow-interface.js) in the
 * shape tests have long written them: one object per verb, `execute(input,
 * ctx)`, the plan named `plan`. Each is the interface's own tool: add, edit,
 * keep and budget are ops of workflow_change.
 */

import { workflowTool } from "../workflow/workflow-interface.js"

const on = ({ plan, ...rest }) => ({ ...(plan ? { url: plan } : {}), ...rest })
const tool = (id) => workflowTool(id)
const change = (op) => ({ execute: ({ plan, ...rest }, ctx) => tool("workflow_change").execute({ ...on({ plan }), ops: [op(rest)] }, ctx) })

export const workflowStart = { execute: (input, ctx) => tool("workflow_create").execute(input, ctx) }
export const workflowStatus = { execute: (input, ctx) => tool("workflow_status").execute(on(input), ctx) }
export const workflowStop = { execute: (input, ctx) => tool("workflow_stop").execute(on(input), ctx) }
export const workflowReopen = { execute: (input, ctx) => tool("workflow_reopen").execute(on(input), ctx) }
export const workflowDecide = { execute: (input, ctx) => tool("workflow_decide").execute(on(input), ctx) }
export const workflowAnswer = { execute: (input, ctx) => tool("workflow_answer").execute(on(input), ctx) }
export const workflowAddSteps = change(({ steps }) => ({ op: "add", steps }))
export const workflowEditSteps = change(({ steps }) => ({ op: "edit", steps }))
export const workflowKeep = change(({ steps }) => ({ op: "keep", ids: steps }))
export const workflowBudget = change(({ step, add, why }) => ({ op: "budget", step, add, why }))
