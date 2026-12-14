/**
 * Delegation (kernel/delegate.js, tools/delegate.js): what a child is made
 * as, what it may do, and a real parent burst running real child bursts
 * against a scripted model.
 */

import { describe, it, expect, beforeEach } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { initSession, _resetIds } from "../session/schema.js"
import { makeTurn, textBlock } from "../session/blocks.js"
import { sessionCapabilities } from "../session/capabilities.js"
import { stopOf } from "../session/status.js"
import { seedChild, specsProblem, DEFAULT_BUDGET, NEVER_DELEGATED, MAX_DELEGATES, lastText } from "../kernel/delegate.js"
import { fullTools, toolsetOf } from "../kernel/toolset.js"
import { needsWork } from "../kernel/runner.js"
import { memoryStore } from "../kernel/store.js"
import { burstRunner } from "../fixtures/burst.js"
import { makeMock } from "../fixtures/mock-provider.js"
import { delegateTool, answerTool } from "./delegate.js"
import { sessionTitleTool } from "./naming.js"

await initSubduction()
beforeEach(() => _resetIds())

const PARENT = { config: { providerId: "openrouter", model: "lab/big", params: { maxTokens: 9000 } }, grants: { "web@*": true }, folderUrl: "automerge:madeUpFolder" }

describe("a child, as made", () => {
  // Every combination of role, tools given, answer schema and the parent's grants and folder.
  const cases = []
  for (const role of [undefined, "delegate", "judge"])
    for (const tools of [undefined, [], ["doc_read"]])
      for (const answer of [undefined, { type: "object", properties: { x: { type: "number" } } }])
        for (const parent of [PARENT, { config: {} }]) cases.push({ role, tools, answer, parent })

  it.each(cases.map((c, i) => [i, c]))("case %i", (_, { role, tools, answer, parent }) => {
    const d = {}
    seedChild(d, { title: "T", task: "Do it", role, tools, answer }, parent, "automerge:madeUpParent", 5)
    const r = role ?? "delegate"
    expect(d.delegation).toEqual({ parent: "automerge:madeUpParent", role: r, schema: answer ?? null, about: null, answer: null, at: 5 })
    expect(d.config.budget).toBe(DEFAULT_BUDGET[r])
    expect(d.config.workflows).toEqual({ enabled: false })
    expect(d.config.model).toBe(parent.config.model)
    expect(d.tools.where).toBe("worker")
    expect(d.tools.disabled).toEqual(NEVER_DELEGATED)
    expect(d.tools.enabled).toEqual(tools ? [...tools, "delegation_answer"] : undefined)
    expect(d.grants).toEqual(parent.grants ?? {})
    expect(d.folderUrl).toBe(parent.folderUrl)
    expect(d.turns.map((t) => t.role)).toEqual(["user"])
    // Nothing Automerge cannot keep.
    expect(JSON.stringify(d)).not.toContain("undefined")
  })

  it("is refused a spec it cannot run", () => {
    expect(specsProblem([])).toMatch(/at least one/)
    expect(specsProblem(Array.from({ length: MAX_DELEGATES + 1 }, () => ({ task: "x" })))).toMatch(/At most/)
    expect(specsProblem([{ task: " " }])).toMatch(/needs `task`/)
    expect(specsProblem([{ task: "x", tools: "doc_read" }])).toMatch(/list of tool ids/)
    expect(specsProblem([{ task: "x", answer: { type: "string" } }])).toMatch(/JSON schema of type object/)
    expect(specsProblem([{ task: "x" }])).toBe(null)
  })
})

describe("who may delegate and who answers", () => {
  it("a full session delegates; a delegate answers and does not delegate; a research step does neither", () => {
    const has = (doc, opts) => [...sessionCapabilities(doc, opts)].filter((c) => c.startsWith("delegat")).sort()
    expect(has({ config: {} })).toEqual(["delegate"])
    expect(has({ config: {}, workflow: { planUrl: "automerge:p" } })).toEqual(["delegate"])
    expect(has({ config: {}, delegation: { parent: "automerge:p" } })).toEqual(["delegated"])
    // Nor may a delegate keep a watch that would wake it after its answer.
    expect(sessionCapabilities({ config: {}, delegation: { parent: "automerge:p" } }).has("watches")).toBe(false)
    expect(has({ config: {}, workflow: { planUrl: "automerge:p" } }, { scoped: true })).toEqual([])
  })

  it("a delegate's answer tool takes the schema it was given, and nobody else is offered it", () => {
    const schema = { type: "object", required: ["n"], properties: { n: { type: "number", description: "n" } } }
    const child = { config: {}, delegation: { parent: "automerge:p", schema } }
    const tools = fullTools(child, { builtins: [delegateTool, answerTool, sessionTitleTool] })
    expect(tools.map((t) => t.id).sort()).toEqual(["delegation_answer", "session_title"])
    expect(tools.find((t) => t.id === "delegation_answer").input_schema).toEqual(schema)
    expect(fullTools({ config: {} }, { builtins: [delegateTool, answerTool] }).map((t) => t.id)).toEqual(["delegate"])
  })
})

/** The text of a request's first user message: which session is asking. */
const firstUser = (request) => {
  const m = (request.messages ?? []).find((x) => x.role === "user")
  return typeof m?.content === "string" ? m.content : (m?.content ?? []).map((p) => p.text ?? "").join("")
}

/**
 * A scripted model answering parent and children alike, each by what its
 * first message says: `scripts` maps a prefix of it to that session's turns.
 */
function routed(scripts) {
  const at = new Map()
  const requests = []
  return {
    requests,
    provider: {
      id: "mock",
      name: "Mock",
      async *stream(request) {
        requests.push(request)
        const first = firstUser(request)
        const key = Object.keys(scripts).find((k) => first.startsWith(k))
        const n = at.get(key) ?? 0
        at.set(key, n + 1)
        const step = scripts[key]?.[n]
        const events = typeof step === "function" ? await step(request) : (step ?? [{ type: "text", delta: "(done)" }])
        for (const e of events) yield e
        if (!events.some((e) => e.type === "stop")) yield { type: "stop", reason: events.some((e) => e.type === "call") ? "tool_use" : "end" }
      },
    },
  }
}

function world(scripts, { builtins = [delegateTool, answerTool], extra = [] } = {}) {
  const repo = new Repo({ network: [] })
  const doc = {}
  initSession(doc, { config: { providerId: "openrouter", model: "lab/big" } })
  doc.turns.push(makeTurn("user", [textBlock("PARENT: do the job")]))
  const store = memoryStore(doc)
  const { provider, requests } = routed(scripts)
  const runner = burstRunner({ store, ctx: { repo }, builtins: [...builtins, ...extra], getProvider: async () => provider })
  return { repo, store, runner, requests }
}

const usage = (cost) => ({ type: "usage", in: 100, out: 10, cost })

describe("a parent's burst running its children's", () => {
  it("runs every task at once, each to its answer, and counts what they spent", async () => {
    const w = world({
      "PARENT": [
        [usage(0.5), { type: "call", id: "c1", name: "delegate", input: { tasks: [{ title: "Rain", task: "CHILD A: how much rain?" }, { title: "Sun", task: "CHILD B: how much sun?" }] } }],
        [usage(0.5), { type: "text", delta: "Both answered." }],
      ],
      "CHILD A": [[usage(0.25), { type: "text", delta: "600 mm a year." }]],
      "CHILD B": [[usage(0.75), { type: "text", delta: "2,200 hours." }]],
    })
    const result = await w.runner.tick()
    expect(result.outcome).toBe("idle")
    const output = String(w.store.doc().turns.flatMap((t) => t.blocks).find((b) => b.type === "result")?.output)
    expect(output).toContain("### Rain\n600 mm a year.")
    expect(output).toContain("### Sun\n2,200 hours.")
    expect(w.store.doc().usage.delegated).toBe(1)
    expect(w.store.doc().usage.cost).toBe(1)
    // The children are real sessions, done, delegated by the parent, and never filed.
    const facts = w.store.doc().turns.flatMap((t) => t.blocks).find((b) => b.type === "result").facts
    for (const { session, error } of facts.delegated) {
      const child = (await w.repo.find(session)).doc()
      expect(error).toBe(null)
      expect(child.delegation.parent).toBe(w.store.url)
      expect(needsWork(child)).toBe(false)
      expect(child.burst).toBe(null)
      expect(child.folderUrl ?? null).toBe(null)
    }
  })

  it("a child answers in the shape asked, offered only the tools it was given, and its answer is kept on its session", async () => {
    const asking = {
      id: "ask_child",
      name: "ask_child",
      where: "worker",
      risk: "read",
      description: "test",
      input_schema: { type: "object", properties: {} },
      async execute(_, ctx) {
        const [r] = await ctx.delegate([{ title: "Judge", task: "CHILD J: judge it", role: "judge", tools: ["session_title"], answer: { type: "object", required: ["verdict"], properties: { verdict: { enum: ["met", "unmet"] } } } }])
        return JSON.stringify(r)
      },
    }
    let childTools = null
    const w = world(
      {
        "PARENT": [[{ type: "call", id: "c1", name: "ask_child", input: {} }], [{ type: "text", delta: "ok" }]],
        "CHILD J": [
          (request) => {
            childTools = request.tools.map((t) => t.name ?? t.id).sort()
            return [{ type: "call", id: "j1", name: "delegation_answer", input: { verdict: "met" } }]
          },
          [{ type: "text", delta: "Judged." }],
        ],
      },
      { extra: [asking, sessionTitleTool] },
    )
    await w.runner.tick()
    const said = JSON.parse(String(w.store.doc().turns.flatMap((t) => t.blocks).find((b) => b.type === "result").output))
    expect(said.answer).toEqual({ verdict: "met" })
    expect(said.text).toBe("Judged.")
    expect(childTools).toEqual(["delegation_answer", "session_title"])
    const child = (await w.repo.find(said.session)).doc()
    expect(child.delegation).toMatchObject({ role: "judge", answer: { verdict: "met" } })
  })

  it("a child left with work it cannot do here is stopped, and the call says why", async () => {
    const pageOnly = { id: "page_thing", name: "page_thing", where: "host", risk: "read", description: "needs a page", input_schema: { type: "object", properties: {} }, execute: () => "never" }
    const w = world(
      {
        "PARENT": [[{ type: "call", id: "c1", name: "delegate", input: { tasks: [{ title: "Stuck", task: "CHILD S: use the page" }] } }], [{ type: "text", delta: "noted" }]],
        // Its toolset holds worker tools only, so asking for a page's tool is a call to no tool: it then says it cannot.
        "CHILD S": [[{ type: "call", id: "s1", name: "page_thing", input: {} }], [{ type: "text", delta: "I could not." }]],
      },
      { extra: [pageOnly] },
    )
    await w.runner.tick()
    const facts = w.store.doc().turns.flatMap((t) => t.blocks).find((b) => b.type === "result").facts
    const child = (await w.repo.find(facts.delegated[0].session)).doc()
    expect(needsWork(child)).toBe(false)
    expect(child.burst).toBe(null)
  })

  it("a child left waiting on an approval is stopped, not left for a person to set going later", async () => {
    const asks = { id: "write_thing", name: "write_thing", where: "worker", risk: "write", description: "writes", input_schema: { type: "object", properties: {} }, execute: () => "wrote" }
    const w = world(
      {
        "PARENT": [[{ type: "call", id: "c1", name: "delegate", input: { tasks: [{ title: "Write", task: "CHILD W: write it" }] } }], [{ type: "text", delta: "noted" }]],
        "CHILD W": [[{ type: "call", id: "w1", name: "write_thing", input: {} }]],
      },
      { extra: [asks] },
    )
    await w.runner.tick()
    const facts = w.store.doc().turns.flatMap((t) => t.blocks).find((b) => b.type === "result").facts
    expect(facts.delegated[0].error).toMatch(/could not do here \(awaiting-approval\)/)
    const child = (await w.repo.find(facts.delegated[0].session)).doc()
    expect(stopOf(child)?.kind).toBe("halted")
  })

  it("children share what the parent has left, and none is started when nothing is", async () => {
    const budgets = []
    const look = { id: "ask_two", name: "ask_two", where: "worker", risk: "read", description: "test", input_schema: { type: "object", properties: {} }, async execute(_, ctx) {
      const results = await ctx.delegate([{ title: "A", task: "CHILD A: a" }, { title: "B", task: "CHILD B: b" }])
      for (const r of results) budgets.push((await ctx.repo.find(r.session)).doc().config.budget)
      return "ok"
    } }
    const w = world({ "PARENT": [[{ type: "call", id: "c1", name: "ask_two", input: {} }], [{ type: "text", delta: "ok" }]] }, { extra: [look] })
    w.store.change((d) => (d.config.budget = 1.5))
    await w.runner.tick()
    expect(budgets).toEqual([0.75, 0.75])

    // Nearly spent: the one child gets what is left, not its own $2. (With
    // nothing left the parent's own budget stops it before it can call.)
    budgets.length = 0
    const low = world({ "PARENT": [[{ type: "call", id: "c1", name: "ask_two", input: {} }], [{ type: "text", delta: "ok" }]] }, { extra: [look] })
    low.store.change((d) => {
      d.config.budget = 3
      d.usage.delegated = 2.9
    })
    await low.runner.tick()
    expect(budgets.map((x) => +x.toFixed(2))).toEqual([0.05, 0.05])
  })

  it("a delegate has no ctx.delegate of its own, and a full session's tools do", async () => {
    const seen = []
    const probe = { id: "probe", name: "probe", where: "worker", risk: "read", description: "test", input_schema: { type: "object", properties: {} }, execute: (_, ctx) => (seen.push(typeof ctx.delegate), "ok") }
    const w = world(
      {
        "PARENT": [[{ type: "call", id: "p1", name: "probe", input: {} }, { type: "call", id: "c1", name: "delegate", input: { tasks: [{ title: "Look", task: "CHILD P: look" }] } }], [{ type: "text", delta: "ok" }]],
        "CHILD P": [[{ type: "call", id: "q1", name: "probe", input: {} }], [{ type: "text", delta: "looked" }]],
      },
      { extra: [probe] },
    )
    await w.runner.tick()
    expect(seen).toEqual(["function", "undefined"])
  })

  it("the last thing a child said is what the call reports", () => {
    const doc = { turns: [makeTurn("assistant", [textBlock("first")]), makeTurn("user", [textBlock("more")]), makeTurn("assistant", [textBlock(" second ")])] }
    expect(lastText(doc)).toBe("second")
    expect(lastText({ turns: [] })).toBe("")
  })
})
