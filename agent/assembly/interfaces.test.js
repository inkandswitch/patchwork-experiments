/**
 * Datatype interfaces (INTERFACES.md): the declaration's rules, its methods
 * as agent tools, and the registry's interfaces among a page's plugins.
 * Every combination of what decides a tool's shape and a call's document is
 * enumerated, not sampled.
 */

import { describe, it, expect } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { ACTORS, KINDS, interfaceErrors, isInterface, methodOf, toolIdOf, allows } from "../interfaces/contract.js"
import { interfaceTools, documentFor } from "../interfaces/tools.js"
import { interfaceNote, interfaceToolsFor, subjectInterface, withInterface } from "../interfaces/discovery.js"
import { loadPluginTools } from "./plugins.js"
import { BUILTIN_TOOLS } from "./builtin.js"
import { toolsetOf, requestSchemas, discoveryContext } from "../kernel/toolset.js"

await initSubduction()

const base = () => ({
  id: "board-manual",
  name: "Board",
  description: "A board of cards people move between columns.",
  supportedDatatypes: ["board"],
  methods: {
    read: { kind: "read", description: "What is on the board." },
    change: { kind: "change", description: "Move or add cards, all at once or none.", args: { type: "object", required: ["ops"], properties: { ops: { type: "array", description: "The changes." } } } },
    make: { kind: "create", description: "Make a board.", args: { type: "object", properties: { title: { type: "string", description: "Its name." } } } },
  },
})

describe("the declaration", () => {
  it("a good one has no errors", () => {
    expect(interfaceErrors(base())).toEqual([])
    expect(isInterface(base())).toBe(true)
    expect(isInterface({ id: "prose", description: "only words" })).toBe(false)
  })

  it("says what is wrong, each rule", () => {
    const wrong = (patch) => interfaceErrors({ ...base(), ...patch(base()) })
    expect(wrong(() => ({ description: " " }))[0]).toMatch(/^description/)
    expect(wrong(() => ({ supportedDatatypes: [] }))[0]).toMatch(/^supportedDatatypes/)
    expect(wrong(() => ({ supportedDatatypes: ["*"] }))[0]).toMatch(/doc_read/)
    expect(wrong(() => ({ toolPrefix: "Board-X" }))[0]).toMatch(/^toolPrefix/)
    expect(wrong(() => ({ methods: {} }))[0]).toMatch(/^methods/)
    expect(wrong(() => ({ methods: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`m${i}`, { kind: "read", description: "x" }])) }))[0]).toMatch(/more than 10/)
    expect(wrong((b) => ({ methods: { ...b.methods, Bad: { kind: "read", description: "x" } } }))[0]).toMatch(/lowercase/)
    expect(wrong((b) => ({ methods: { ...b.methods, x: { kind: "write", description: "x" } } }))[0]).toMatch(/kind is one of/)
    expect(wrong((b) => ({ methods: { ...b.methods, x: { kind: "read" } } }))[0]).toMatch(/when and why/)
    expect(wrong((b) => ({ methods: { ...b.methods, x: { kind: "read", description: "x", actors: ["robot"] } } }))[0]).toMatch(/actors/)
    expect(wrong((b) => ({ methods: { ...b.methods, x: { kind: "read", description: "x", args: { type: "object", properties: { url: { type: "string", description: "u" } } } } } }))[0]).toMatch(/`url` is the document/)
    expect(wrong((b) => ({ methods: { ...b.methods, x: { kind: "read", description: "x", args: { type: "object", properties: { n: { type: "number" } } } } } }))[0]).toMatch(/needs a description/)
    expect(wrong((b) => ({ methods: { ...b.methods, x: { kind: "read", description: "x", args: { type: "object", required: ["n"], properties: {} } } } }))[0]).toMatch(/'n' is not a property/)
  })

  it("a create method may take a url argument: it has no document", () => {
    const meta = base()
    meta.methods.make.args.properties.url = { type: "string", description: "A web page to keep." }
    expect(interfaceErrors(meta)).toEqual([])
  })

  it("tool ids are the prefix and the method; the prefix defaults from the datatype", () => {
    expect(toolIdOf(base(), "read")).toBe("board_read")
    expect(toolIdOf({ ...base(), supportedDatatypes: ["agent-brief"] }, "read")).toBe("agent_brief_read")
    expect(toolIdOf({ ...base(), toolPrefix: "brief" }, "read")).toBe("brief_read")
  })

  it("defaults: risk by kind, worker, both actors", () => {
    for (const kind of KINDS) {
      const m = methodOf({ methods: { x: { kind, description: "d" } } }, "x")
      expect(m.risk).toBe(kind === "read" ? "read" : "edit")
      expect(m.where).toBe("worker")
      expect(m.actors).toEqual(ACTORS)
    }
  })
})

describe("methods as agent tools", () => {
  const actorSets = [["person"], ["agent"], ["person", "agent"]]

  it("every kind × every actor set: a tool exactly when an agent may call it, shaped by its kind", () => {
    for (const kind of KINDS) {
      for (const actors of actorSets) {
        const meta = { ...base(), methods: { x: { kind, description: "d", actors, args: { type: "object", required: ["n"], properties: { n: { type: "number", description: "n" } } } } } }
        const tools = interfaceTools(meta, async () => ({}))
        expect(tools.length).toBe(allows(methodOf(meta, "x"), { kind: "agent" }) ? 1 : 0)
        if (!tools.length) continue
        const [tool] = tools
        expect(tool.id).toBe("board_x")
        expect(Object.keys(tool.input_schema.properties)).toEqual(kind === "create" ? ["n"] : ["url", "n"])
        expect(tool.input_schema.required).toEqual(["n"])
        expect(tool.target).toEqual(kind === "create" ? "none" : { fields: ["url"], fallback: "subject" })
        expect(tool.interface).toMatchObject({ id: "board-manual", method: "x", kind })
        expect(tool.supportedDatatypes).toEqual(["board"])
      }
    }
  })

  // The document a call works on: url given or not × subject or not × the
  // interface's own default or not × of the right type or not.
  it("which document a call gets, every case", async () => {
    const repo = new Repo({ network: [] })
    const board = repo.create({ "@patchwork": { type: "board" } }).url
    const note = repo.create({ "@patchwork": { type: "note" } }).url
    const meta = base()
    for (const url of [null, board, note]) {
      for (const subject of [null, board, note]) {
        for (const own of [null, board]) {
          const ctx = { repo, session: { url: "s", doc: () => ({ subject }) } }
          const builtin = own ? { defaultDoc: async () => own } : null
          const chosen = url ?? own ?? subject
          const got = documentFor(meta, url, ctx, builtin)
          if (chosen === board) expect((await got).url).toBe(board)
          else await expect(got).rejects.toThrow(chosen ? /is a note, not a board/ : /Say which Board/)
        }
      }
    }
  })

  it("a call runs the method as registered now, as the calling session, on its document", async () => {
    const repo = new Repo({ network: [] })
    const board = repo.create({ "@patchwork": { type: "board" }, cards: [] })
    let version = 1
    const calls = []
    const methods = () => ({
      change: async (handle, args, ctx) => {
        calls.push({ version, url: handle.url, args, actor: ctx.actor, repo: ctx.repo === repo })
        return `changed v${version}`
      },
      make: async (args, ctx) => ({ text: `made ${args.title}`, facts: { actor: ctx.actor.kind } }),
    })
    const tools = interfaceTools(base(), async () => methods())
    const change = tools.find((t) => t.id === "board_change")
    const ctx = { repo, session: { url: "automerge:session", doc: () => ({ subject: board.url }) } }
    expect(await change.execute({ ops: [1] }, ctx)).toBe("changed v1")
    version = 2
    expect(await change.execute({ url: board.url, ops: [2] }, ctx)).toBe("changed v2")
    expect(calls).toEqual([
      { version: 1, url: board.url, args: { ops: [1] }, actor: { kind: "agent", session: "automerge:session" }, repo: true },
      { version: 2, url: board.url, args: { ops: [2] }, actor: { kind: "agent", session: "automerge:session" }, repo: true },
    ])
    expect(await tools.find((t) => t.id === "board_make").execute({ title: "Sprint" }, ctx)).toEqual({ text: "made Sprint", facts: { actor: "agent" } })
  })

  it("a package that no longer provides a method fails the call, saying so", async () => {
    const [read] = interfaceTools(base(), async () => ({}))
    await expect(read.execute({}, { repo: new Repo({ network: [] }), session: { doc: () => ({}) } })).rejects.toThrow(/no longer provides read/)
  })
})

/** A registry as Patchwork's: descriptions listed, modules loaded by id. */
function fakeRegistry(entries) {
  return {
    all: () => entries.map(({ module, ...meta }) => meta),
    load: async (id) => {
      const e = entries.find((x) => x.id === id)
      if (!e) return null
      const { module, ...meta } = e
      return { ...meta, module }
    },
  }
}

describe("interfaces in the registry", () => {
  it("become tools beside the agent:tools; wrong ones and clashes are left out and reported", async () => {
    const errors = []
    const skills = fakeRegistry([
      { ...base(), module: { methods: { read: async () => "the board" } } },
      { id: "prose-only", name: "Prose", description: "only words", module: { documentation: "words" } },
      { ...base(), id: "broken", supportedDatatypes: ["broken"], methods: { read: { kind: "nope", description: "d" } } },
      { ...base(), id: "clash", supportedDatatypes: ["doc"], methods: { read: { kind: "read", description: "takes doc_read" } } },
      { ...base(), id: "twice", methods: { read: { kind: "read", description: "board_read again" } } },
    ])
    const tools = await loadPluginTools({ registry: fakeRegistry([]), skillRegistry: skills, onError: (id, err) => errors.push([id, err.message]) })
    expect(tools.map((t) => t.id)).toEqual(["board_read", "board_change", "board_make"])
    expect(errors.map(([id]) => id)).toEqual(["broken", "doc_read", "board_read"])
    expect(await tools[0].execute({}, { repo: null, session: { doc: () => ({}) } }).catch((e) => e.message)).toMatch(/Say which Board/)
  })
})

describe("meeting a document", () => {
  const repo = new Repo({ network: [] })
  const board = repo.create({ "@patchwork": { type: "board" } }).url
  const note = repo.create({ "@patchwork": { type: "note" } }).url
  const toolset = toolsetOf([...BUILTIN_TOOLS, ...interfaceTools(base(), async () => ({}))])
  const ids = ["board_read", "board_change", "board_make"]

  it("a first look at a board says what it is for and offers its whole interface", async () => {
    const ctx = { repo, ...discoveryContext(toolset, { discoversActions: true }) }
    expect(interfaceToolsFor(toolset, "board").map((t) => t.id)).toEqual(ids)
    const read = await withInterface("{ cards: [] }", board, ctx)
    expect(read.text).toContain("This is a Board: A board of cards people move between columns.")
    expect(read.text).toContain('skill_read "board-manual"')
    expect(read.facts.offeredTools).toEqual(ids)
    expect(await withInterface("text", note, ctx)).toBe("text")
    expect(interfaceNote([])).toBe(null)
  })

  it("offered tools join the next request; the subject's are there from the first", async () => {
    const doc = { turns: [{ role: "assistant", blocks: [{ type: "result", facts: { offeredTools: ids } }] }] }
    const names = (set, d) => requestSchemas(set, d).map((s) => s.id)
    expect(names(toolset, { turns: [] })).not.toContain("board_read")
    expect(names(toolset, doc)).toEqual(expect.arrayContaining(ids))
    const met = await subjectInterface({ subject: board }, repo, toolset)
    expect(met).toEqual(ids)
    expect(names({ ...toolset, met: new Set(met) }, { turns: [] })).toEqual(expect.arrayContaining(ids))
    expect(await subjectInterface({ subject: note }, repo, toolset)).toEqual([])
    expect(await subjectInterface({}, repo, toolset)).toEqual([])
  })
})
