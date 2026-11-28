import { expect, it } from "vitest"
import { requestSchemas, toolsetOf } from "./toolset.js"

it("appends newly discovered actions without moving the request's existing schemas", () => {
  const set = toolsetOf(
    ["a", "doc_read", "b", "registry_list"].map((id) => ({
      id,
      name: id,
      description: id,
      input_schema: { type: "object" },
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
