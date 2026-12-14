/**
 * What the package registers, and what its modules may reach.
 *
 * The agent reads an `agent:tool` entry's metadata before loading anything,
 * so the entry repeats the tool's description and schema as plain JSON; this
 * holds the copies equal, and the entry free of imports. And the entry says
 * `scoped: true` — that the tool works only through the context it is
 * handed — so the code web_capture runs is held to it here: no globals, no
 * platform fetch, no host module.
 */
import { describe, it, expect } from "vitest"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { plugins } from "./index.js"
import { interfaceErrors, toolIdOf } from "./interface-contract.js"
import { WebSnapshotDatatype } from "./snapshot/datatype.js"
import { SnapshotView } from "./snapshot/view.js"

const here = import.meta.dirname
const read = (file) => readFileSync(join(here, file), "utf8")

describe("the plugins", () => {
  it("are these, and only these", () => {
    expect(plugins.map((p) => `${p.type} ${p.id}`)).toEqual(["patchwork:datatype web-snapshot", "patchwork:tool web-snapshot", "patchwork:skill web-snapshot"])
  })

  it("have nothing but load() as a function, so they survive the structured clone", () => {
    for (const plugin of plugins) {
      const { load, ...rest } = plugin
      expect(typeof load).toBe("function")
      expect(structuredClone(rest)).toEqual(rest)
    }
  })

  it("come from an entry that imports nothing, statically or by a bare name", () => {
    const code = read("index.js")
    expect(code).not.toMatch(/^\s*import\s/m)
    for (const [, specifier] of code.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) expect(specifier).toMatch(/^\.\//)
  })

  it("web-snapshot is a valid interface whose tool id is web_capture, and its code is there", async () => {
    const entry = plugins.find((p) => p.type === "patchwork:skill")
    expect(interfaceErrors(entry)).toEqual([])
    expect(Object.keys(entry.methods).map((m) => toolIdOf(entry, m))).toEqual(["web_capture"])
    const loaded = await entry.load()
    for (const name of Object.keys(entry.methods)) expect(typeof loaded.methods[name]).toBe("function")
    expect(typeof loaded.documentation).toBe("string")
    const method = entry.methods.capture
    expect([method.kind, method.where, method.risk, method.scoped, method.group]).toEqual(["create", "worker", "external", true, "web"])
  })

  describe("web_capture explains itself to the model", () => {
    const method = plugins.find((p) => p.type === "patchwork:skill").methods.capture
    const properties = Object.entries(method.args.properties)

    it("has a description with something in it", () => {
      expect(method.description.length).toBeGreaterThan(40)
    })

    it("documents every parameter, names every required one", () => {
      expect(properties.filter(([, spec]) => !spec?.description?.trim()).map(([name]) => name)).toEqual([])
      for (const name of method.args.required ?? []) expect(Object.keys(method.args.properties)).toContain(name)
    })

    // A research step has neither of these; the description is read there too.
    it("names no tool a research step lacks", () => {
      expect(method.description).not.toMatch(/\b(source_file|doc_read|fs_write|web_import)\b/)
    })
  })

  it("load the datatype and the view", async () => {
    const byKey = Object.fromEntries(plugins.map((p) => [`${p.type} ${p.id}`, p]))
    expect(await byKey["patchwork:datatype web-snapshot"].load()).toBe(WebSnapshotDatatype)
    expect(typeof (await byKey["patchwork:tool web-snapshot"].load())).toBe("function")
    expect(typeof SnapshotView).toBe("function")
  })

  it("the datatype makes an empty snapshot with every field, which nothing has captured into", () => {
    const doc = {}
    WebSnapshotDatatype.init(doc)
    expect(doc).toEqual({
      "@patchwork": { type: "web-snapshot" },
      title: null,
      source: null,
      capture: null,
      html: null,
      base: null,
      resources: {},
      blobs: {},
      budget: null,
      tally: null,
      complete: false,
      text: null,
      textVia: null,
      marks: [],
      pages: null,
      missing: null,
    })
    expect(WebSnapshotDatatype.getTitle(doc)).toBe("Web snapshot")
  })
})

describe("the modules web_capture runs", () => {
  const CAPTURE = readdirSync(join(here, "capture")).filter((f) => f.endsWith(".js") && !f.endsWith(".test.js")).map((f) => `capture/${f}`)
  const MODULES = ["web-capture.js", "keep.js", "guard.js", "snapshot/datatype.js", ...CAPTURE]
  const ALL = ["index.js", "interface.js", "ui.js", "snapshot/view.js", "snapshot/fetch.js", ...MODULES]

  it("include the whole capture pipeline", () => {
    expect(CAPTURE.sort()).toEqual(["bytes", "charset", "crawl", "css", "freeze", "links", "scan", "sniff", "svg", "text"].map((m) => `capture/${m}.js`))
  })

  it("are every module web-capture.js imports, transitively", () => {
    const seen = new Set()
    const visit = (file) => {
      if (seen.has(file)) return
      seen.add(file)
      for (const [, from] of read(file).matchAll(/^import\s[^"']*["'](\.[^"']+)["']/gm)) visit(new URL(from, `file:///pkg/${file}`).pathname.slice("/pkg/".length))
    }
    visit("web-capture.js")
    expect([...seen].sort()).toEqual([...MODULES].sort())
  })

  // Capture code runs in a tab, a worker and node alike: it imports nothing
  // but its own modules, so no DOM, network or automerge can creep in.
  it.each(CAPTURE)("%s imports only capture modules", (file) => {
    const code = read(file)
    for (const [, from] of code.matchAll(/^import\s[^"']*["']([^"']+)["']/gm)) expect(from, file).toMatch(/^\.\/[\w-]+\.js$/)
    expect(code).not.toMatch(/\bimport\(/)
  })

  it.each(MODULES)("%s uses no globalThis, no bare fetch( and no host import", (file) => {
    const code = read(file)
    expect(code).not.toMatch(/globalThis/)
    expect(code).not.toMatch(/(^|[^.\w])fetch\(/m)
    expect(code).not.toMatch(/@inkandswitch\//)
    expect(code).not.toMatch(/\bimport\(/)
  })

  it("names the platform's fetch in one place only, the view's guarded fetch", () => {
    expect(ALL.filter((file) => /(^|[^.\w])fetch\(/m.test(read(file)))).toEqual(["snapshot/fetch.js"])
  })

  it("never import the agent, or anything outside this package", () => {
    for (const file of ALL) {
      for (const [, from] of read(file).matchAll(/(?:^import\s[^"']*|import\()\s*["']([^"']+)["']/gm)) {
        expect(from, file).not.toMatch(/agent/)
        if (from.startsWith(".")) expect(new URL(from, `file:///pkg/${file}`).pathname, file).toMatch(/^\/pkg\//)
      }
    }
  })
})
