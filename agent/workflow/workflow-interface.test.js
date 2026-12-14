/**
 * The workflow's change method (WORKFLOW.md): its ops are rehearsed on a copy
 * of the plan and applied all or none, every pairing of a good op with a bad
 * one, in either order.
 */

import { describe, it, expect, afterEach } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { initPlan, STEP } from "./plan.js"
import { workflowTool } from "./workflow-interface.js"
import { _resetDrivers } from "./driver.js"

await initSubduction()
afterEach(() => _resetDrivers())

const step = (id, over = {}) => ({ id, title: id, prompt: "p", where: "worker", tier: "standard", why: "w", ...over })

function world() {
  const repo = new Repo({ network: [] })
  const plan = repo.create({})
  plan.change((d) => {
    initPlan(d, { title: "T", goal: "G", steps: [step("a"), step("b", { after: ["a"] })] })
    d.steps[0].status = STEP.running
  })
  const ctx = { repo, workflows: { repo }, session: { url: "automerge:orchestrator", doc: () => ({ made: [{ kind: "agent-workflow", url: plan.url }] }) } }
  return { plan, ctx }
}

const GOOD = [
  ["add", { op: "add", steps: [step("c", { after: ["a"] })] }, (p) => p.steps.some((s) => s.id === "c")],
  ["edit", { op: "edit", steps: [{ id: "b", title: "Bee" }] }, (p) => p.steps.find((s) => s.id === "b").title === "Bee"],
  ["budget", { op: "budget", step: "b", add: 1, why: "more to do" }, (p) => p.steps.find((s) => s.id === "b").budgetLog?.length === 1],
]
const BAD = [
  ["add a duplicate", { op: "add", steps: [step("a")] }],
  ["edit a running step", { op: "edit", steps: [{ id: "a", title: "A" }] }],
  ["keep a step that is not done", { op: "keep", ids: ["b"] }],
  ["budget with no reason", { op: "budget", step: "b", add: 1 }],
  ["an unknown op", { op: "rename" }],
]

describe("workflow_change", () => {
  it("each good op alone applies, to the plan the session last started", async () => {
    for (const [, op, applied] of GOOD) {
      const { plan, ctx } = world()
      await workflowTool("workflow_change").execute({ ops: [op] }, ctx)
      expect(applied(plan.doc())).toBe(true)
    }
  })

  it("a good op with a bad one, either order: nothing changes, and the error names the bad op", async () => {
    for (const [, good] of GOOD) {
      for (const [, bad] of BAD) {
        for (const ops of [[good, bad], [bad, good]]) {
          const { plan, ctx } = world()
          const before = JSON.stringify(plan.doc())
          await expect(workflowTool("workflow_change").execute({ ops }, ctx)).rejects.toThrow(new RegExp(`op ${ops.indexOf(bad) + 1} \\(`))
          expect(JSON.stringify(plan.doc())).toBe(before)
        }
      }
    }
  })
})
