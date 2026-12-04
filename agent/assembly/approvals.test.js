import { describe, it, expect } from "vitest"
import { generateAutomergeUrl, parseAutomergeUrl } from "@automerge/automerge-repo"
import { initSession } from "../session/schema.js"
import { waits } from "../fixtures/asking.js"
import { documentIdOf } from "../documents/doc-urls.js"
import { BUILTIN_TOOLS } from "./builtin.js"
import { isCodePath } from "../tools/folders.js"

const tool = (id) => {
  const found = BUILTIN_TOOLS.find((t) => t.id === id)
  if (!found) throw new Error(`no builtin ${id}`)
  return found
}
const fresh = () => { const d = {}; initSession(d, {}); return d }
const asks = (id, input, { subject = "automerge:subject", doc = fresh() } = {}) =>
  waits(doc, tool(id), input, { subject })

describe("edits to documents run without asking", () => {
  it.each([
    ["doc_edit", { ops: [{ path: [], range: "title", value: "x" }] }],
    ["doc_edit", { url: "automerge:other", ops: [] }],
    ["doc_create", { datatype: "folder", title: "Notes" }],
    ["fs_write", { path: "notes/today.md", content: "hi" }],
    ["fs_write", { files: { "a.md": "a", "data/b.csv": "1,2" } }],
    ["fs_edit", { path: "notes/today.md", edits: [{ op: "replace", find: "hi", text: "hello" }] }],
    ["fs_delete", { path: "notes/old.md" }],
  ])("%s %j", (id, input) => {
    expect(asks(id, input)).toBe(false)
  })
})

describe("writing source code still needs a grant", () => {
  it.each([
    ["fs_write", { path: "tally/index.js", content: "" }],
    ["fs_write", { files: { "README.md": "", "tally/package.json": "{}" } }], // one code file is enough
    ["fs_write", { url: "automerge:someFile", content: "" }], // by url alone: could be anything
    ["fs_edit", { path: "tally/tool.tsx", edits: [{ op: "replace", find: "a", text: "b" }] }],
    ["fs_edit", { url: "automerge:someFile", edits: [{ op: "replace", find: "a", text: "b" }] }],
    ["fs_delete", { path: "tally/styles.css" }],
    ["fs_delete", { path: "tally" }], // no extension: may be a whole package
  ])("%s %j", (id, input) => {
    expect(asks(id, input)).toBe(true)
  })

  it("and a grant answers for it, as before", () => {
    const doc = fresh()
    doc.grants = { "files@*": true }
    expect(asks("fs_write", { path: "tally/index.js", content: "" }, { doc })).toBe(false)
  })
})

describe("closing what the conversation opened", () => {
  it("does not ask", () => {
    expect(asks("view_unmount", { mountId: "m1" })).toBe(false)
  })
})

describe("what still asks is unchanged", () => {
  it("running code and reaching the web", () => {
    expect(asks("view_mount", { url: "automerge:x", toolId: "t" })).toBe(true)
    expect(asks("package_test", { root: "automerge:pkg" })).toBe(true)
    expect(asks("web_fetch", { url: "https://example.com/" })).toBe(true)
  })
})

describe("documentIdOf", () => {
  const url = generateAutomergeUrl()
  const id = parseAutomergeUrl(url).documentId
  it.each([
    [` ${url}\n`, id],
    [`automerge:abc`, null], // the repo's parser rejects it, so it names no document
    [`automerge:`, null],
    ["https://example.com/", null],
    ["notes/today.md", null],
    ["  ", null],
    ["", null],
    [null, null],
  ])("%j -> %s", (url, id) => expect(documentIdOf(url)).toBe(id))
})

describe("isCodePath", () => {
  it.each([
    ["tool/index.js", true], ["a/b/c.TSX", true], ["package.json", true], ["styles.css", true],
    ["notes.md", false], ["data.csv", false], ["README", false], [".env", false], ["folder/", false],
  ])("%s -> %s", (path, code) => expect(isCodePath(path)).toBe(code))
})
