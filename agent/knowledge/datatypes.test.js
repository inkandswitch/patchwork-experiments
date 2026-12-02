import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { join } from "node:path"
import { datatypesText, datatypesSection, MAX_TYPES } from "./datatypes.js"
import { setHostUrls } from "../host/import.js"
import { installed } from "../fixtures/pool-registry.js"

const type = (id, name, extra = {}) => ({ type: "patchwork:datatype", id, name, icon: "File", ...extra })

describe("the installed document types, as the prompt names them", () => {
  it("names every listed type by id and name, with its own description when it has one, sorted by id", () => {
    const text = datatypesText([
      type("openscad", "OpenSCAD"),
      type("assumptions", "Assumptions", { description: "Track estimates, quantities, assumptions and their supporting evidence or sources." }),
      type("jupyter-notebook", "Jupyter Notebook", { description: "Python notebooks." }),
    ])
    expect(text.split("\n")).toEqual([
      "Document types installed here. Choose the one that fits the work (doc_create with its datatype); its actions come with it:",
      "- assumptions (Assumptions): Track estimates, quantities, assumptions and their supporting evidence or sources.",
      "- jupyter-notebook (Jupyter Notebook): Python notebooks.",
      "- openscad (OpenSCAD)",
    ])
  })

  it("leaves out unlisted types: a package's own machinery is nothing a person makes", () => {
    const text = datatypesText([type("markdown", "Markdown"), type("essay", "Markdown", { unlisted: true }), type("patchwork:draft", "Draft", { unlisted: true })])
    expect(text).toContain("- markdown (Markdown)")
    expect(text).not.toContain("essay")
    expect(text).not.toContain("draft")
  })

  it("says nothing when nothing is listed", () => {
    expect(datatypesText([])).toBeNull()
    expect(datatypesText([type("x", "X", { unlisted: true })])).toBeNull()
    expect(datatypesText(undefined)).toBeNull()
  })

  it("keeps each line to one line, a description bounded, and a name equal to the id unrepeated", () => {
    const text = datatypesText([type("chat", "chat", { description: `Talk\n\n   with people. ${"x".repeat(400)}` })])
    const line = text.split("\n")[1]
    expect(line.startsWith("- chat: Talk with people. x")).toBe(true)
    expect(line.length).toBeLessThan(220)
    expect(line.endsWith("…")).toBe(true)
  })

  it("ignores a description that is not text, and an entry with no id", () => {
    const text = datatypesText([type("a", "A", { description: { not: "text" } }), { name: "no id" }, null])
    expect(text.split("\n").slice(1)).toEqual(["- a (A)"])
  })

  it("is the same text whatever order the registry gives, so the prompt cache holds", () => {
    const entries = [type("b", "B"), type("a", "A"), type("c", "C")]
    expect(datatypesText(entries)).toBe(datatypesText([...entries].reverse()))
  })

  it("counts what does not fit and says where to find it", () => {
    const many = Array.from({ length: MAX_TYPES + 5 }, (_, i) => type(`t${String(i).padStart(3, "0")}`, `T${i}`))
    const lines = datatypesText(many).split("\n")
    expect(lines).toHaveLength(MAX_TYPES + 2)
    expect(lines.at(-1)).toMatch(/and 5 more: registry_list/)
  })
})

describe("the section reads this realm's registry", () => {
  beforeEach(() => {
    setHostUrls({ "@inkandswitch/patchwork-plugins": join(process.cwd(), "fixtures", "pool-registry.js") })
    for (const key of Object.keys(installed)) delete installed[key]
  })
  afterEach(() => setHostUrls(null))

  it("names what is registered now", async () => {
    installed["patchwork:datatype"] = [type("folder", "Folder", { description: "A folder of documents." })]
    expect(await datatypesSection()).toContain("- folder (Folder): A folder of documents.")
  })

  it("is nothing with nothing registered", async () => {
    expect(await datatypesSection()).toBeNull()
  })
})
