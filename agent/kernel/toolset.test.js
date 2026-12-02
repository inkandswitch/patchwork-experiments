import { expect, it, vi } from "vitest"
import { fullTools, requestSchemas, toolsetOf } from "./toolset.js"

it("appends newly discovered actions without moving the request's existing schemas", () => {
  const set = toolsetOf(
    ["a", "doc_read", "b", "registry_list"].map((id) => ({
      id,
      name: id,
      description: id,
      input_schema: { type: "object" },
      ...(id === "doc_read" || id === "registry_list" ? { upfront: true } : {}),
    })),
  )
  const doc = { turns: [{ role: "user", blocks: [] }] }
  const ids = () => requestSchemas(set, doc).map((schema) => schema.id)
  const offer = (...ids) => doc.turns.push({ id: "turn-" + doc.turns.length, role: "tool", blocks: [{ type: "result", facts: { offeredTools: ids } }] })
  expect(ids()).toEqual(["doc_read", "registry_list"])
  offer("b", "unavailable")
  expect(ids()).toEqual(["doc_read", "registry_list", "b"])
  doc.turns.push({ streaming: true, blocks: [{ type: "call", tool: "a" }] })
  expect(ids()).toEqual(["doc_read", "registry_list", "b"])
  doc.turns.pop()
  offer("a")
  expect(ids()).toEqual(["doc_read", "registry_list", "b", "a"])
  doc.turns.push({ role: "user", blocks: [] })
  expect(ids()).toEqual(["doc_read", "registry_list", "b", "a"])
  doc.turns.push({ role: "user", blocks: [{ type: "summary", upToTurnId: "turn-1", text: "Prior work" }] })
  expect(ids()).toEqual(["doc_read", "registry_list", "a"])
  doc.turns.push({ role: "user", blocks: [{ type: "summary", upToTurnId: "turn-2", text: "Later work" }] })
  expect(ids()).toEqual(["doc_read", "registry_list"])
})


it("offers a nested-worker plugin in a browser worker and preserves the page fallback on Node", async () => {
  const { pluginTool } = await import("./tool.js")
  const descriptor = { id: "compute", where: "worker", requiresWebWorker: true }
  for (const available of [false, true]) {
    vi.stubGlobal("Worker", available ? class Worker {} : undefined)
    try {
      const tool = pluginTool(descriptor, null)
      expect(tool.where).toBe(available ? "worker" : "host")
      expect(fullTools({ tools: { where: "worker" } }, { plugins: [tool] })).toHaveLength(available ? 1 : 0)
      expect(fullTools({}, { plugins: [tool] })).toContain(tool)
    } finally {
      vi.unstubAllGlobals()
    }
  }
})

it("describes from the first request whatever declares itself upfront, a package's tool as much as a built-in", async () => {
  const { pluginTool } = await import("./tool.js")
  const builtin = (id, upfront) => ({ id, name: id, description: id, input_schema: { type: "object" }, ...(upfront ? { upfront } : {}) })
  const notebook = pluginTool({ id: "notebook_run", description: "Python in a notebook", upfront: true }, null)
  const other = pluginTool({ id: "observable_run", description: "JavaScript in a notebook", upfront: true }, null)
  const quiet = pluginTool({ id: "openfoam_case", description: "CFD" }, null)
  const set = toolsetOf([builtin("doc_read", true), builtin("registry_list", true), builtin("web_fetch"), notebook, quiet, other])
  const doc = { turns: [{ role: "user", blocks: [] }] }
  expect(requestSchemas(set, doc).map((s) => s.id)).toEqual(["doc_read", "registry_list", "notebook_run", "observable_run"])
  // Calling one changes nothing about where it sits: it was already there.
  doc.turns.push({ id: "t1", role: "assistant", blocks: [{ type: "call", tool: "notebook_run" }, { type: "call", tool: "web_fetch" }] })
  expect(requestSchemas(set, doc).map((s) => s.id)).toEqual(["doc_read", "registry_list", "notebook_run", "observable_run", "web_fetch"])
})

it("takes a package's upfront only as exactly true, as it takes scoped", async () => {
  const { pluginTool } = await import("./tool.js")
  for (const upfront of ["true", 1, "yes", {}, null]) expect(pluginTool({ id: "x", upfront }, null)).not.toHaveProperty("upfront")
  expect(pluginTool({ id: "x", upfront: true }, null).upfront).toBe(true)
})
