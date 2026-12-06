/**
 * A session leading a brief does no work on the job (BRIEF.md, *The lead's
 * tools*): what it is offered, what its requests describe, and what a call
 * of anything else does — from the call after brief_start on, mid-run.
 */

import { describe, it, expect } from "vitest"
import { leadMay, isLeading, withinLead, requestSchemas, toolsetOf, LEAD_REFUSAL, fullTools } from "./toolset.js"
import { runTool } from "./tool.js"

const tool = (id, over = {}) => ({ id, name: id, description: "d", input_schema: { type: "object", properties: {} }, where: "worker", execute: () => `ran ${id}`, ...over })

describe("what a lead may use", () => {
  it.each([
    [{ risk: "read" }, true],
    [{ risk: "self" }, true],
    [{ risk: "edit" }, false],
    [{ risk: "write" }, false],
    [{}, false],
    [{ risk: "external", group: "web" }, true],
    [{ risk: "external" }, false],
    [{ risk: "edit", needs: ["workflows"] }, true],
    [{ risk: "edit", needs: ["briefs"] }, true],
    [{ risk: "write", needs: ["watches"] }, false],
  ])("%j → %s", (over, may) => {
    expect(leadMay(tool("t", over))).toBe(may)
  })

  it("a session leads when it names a brief and is not a step", () => {
    expect(isLeading({ brief: { url: "automerge:b" } })).toBe(true)
    expect(isLeading({ brief: { url: "automerge:b" }, workflow: { planUrl: "automerge:p" } })).toBe(false)
    expect(isLeading({})).toBe(false)
  })

  it("its toolset, its requests, and its calls agree", async () => {
    const tools = [tool("doc_read", { risk: "read" }), tool("doc_edit", { risk: "edit" }), tool("web_search", { risk: "external", group: "web" })]
    const lead = { config: {}, brief: { url: "automerge:b" } }
    expect(fullTools(lead, { builtins: tools }).map((t) => t.id)).toEqual(["doc_read", "web_search"])
    // A toolset built before it led — the run that called brief_start — still
    // holds doc_edit: its requests leave it out, and a call of it is refused
    // without asking anyone.
    const toolset = toolsetOf(tools)
    expect(requestSchemas(toolset, lead).map((s) => s.id ?? s.name)).toEqual(["doc_read", "web_search"])
    const standIn = withinLead(toolset.get("doc_edit"), lead)
    expect(standIn.risk).toBe("read")
    expect((await runTool(standIn, {}, {})).output).toContain(LEAD_REFUSAL)
    expect(withinLead(toolset.get("doc_read"), lead)).toBe(toolset.get("doc_read"))
    expect(withinLead(toolset.get("doc_edit"), { config: {} })).toBe(toolset.get("doc_edit"))
  })
})
