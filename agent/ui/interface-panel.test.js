/**
 * The Interface panel and the library behind it (INTERFACES.md, *People*,
 * *Code*), on a small interface declared here as a package would: a person's
 * calls go through the same methods an agent's do, as a person.
 */

import { describe, it, expect, beforeEach } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { InterfacePanel, fieldFor, valueOf } from "./interface-panel.js"
import { open, create, interfacesOf } from "../interfaces/open.js"

await initSubduction()

const tick = () => new Promise((resolve) => setTimeout(resolve, 30))
beforeEach(() => document.body.replaceChildren())

/** A tally: a count a person or an agent adds to, that only an agent may claim. */
const meta = {
  type: "patchwork:skill",
  id: "tally-sheet",
  name: "Tally",
  description: "A running count of something, kept as a document.",
  supportedDatatypes: ["tally"],
  methods: {
    read: { kind: "read", description: "The count as it stands." },
    add: { kind: "change", description: "Add to the count.", args: { type: "object", properties: { edits: { type: "array", items: { type: "object" }, description: "Each `{ by }`: how much to add." } }, required: ["edits"] } },
    check: { kind: "do", description: "Say whether the count is positive." },
    claim: { kind: "do", description: "An agent's own.", actors: ["agent"] },
    create: { kind: "create", description: "Make a tally.", args: { type: "object", properties: { title: { type: "string", description: "Its name." } } } },
  },
}
const methods = {
  read: (handle) => `${handle.doc().title}: ${handle.doc().count}`,
  add(handle, { edits }) {
    if (!Array.isArray(edits) || edits.some((e) => !Number.isFinite(e?.by))) throw new Error("That cannot be changed: each edit needs a number `by`.")
    handle.change((d) => (d.count += edits.reduce((n, e) => n + e.by, 0)))
    return `Changed: count is ${handle.doc().count}.`
  },
  check: (handle) => (handle.doc().count > 0 ? "positive" : "not positive"),
  claim: () => "claimed",
  create: async ({ title }, ctx) => {
    const handle = ctx.repo.create({ "@patchwork": { type: "tally" }, title: title ?? "Tally", count: 0 })
    return { text: "made", doc: { url: handle.url, kind: "tally" } }
  },
}

/** A registry as Patchwork's, listing the interface. */
const registry = {
  all: () => [meta],
  load: async (id) => (id === meta.id ? { ...meta, module: { documentation: "the manual", methods } } : null),
}

function setup(over = () => {}) {
  const repo = new Repo({ network: [] })
  const brief = repo.create({ "@patchwork": { type: "tally" }, title: "Patio", count: 0 })
  brief.change((d) => over(d))
  const element = document.createElement("div")
  document.body.append(element)
  const cleanup = InterfacePanel(brief, element, { repo, registry })
  return { repo, brief, element, cleanup }
}

const card = (element, name) => element.querySelector(`[data-method="${name}"]`)

describe("the Interface panel", () => {
  it("says what the document is for, and offers each method a person may call — not an agent's own, nor make", async () => {
    const { element } = setup()
    await tick()
    expect(element.querySelector("h2").textContent).toBe("Tally")
    expect(element.textContent).toContain(meta.description)
    const shown = [...element.querySelectorAll("[data-method]")].map((c) => c.dataset.method)
    expect(shown).toEqual(["read", "add", "check"])
  })

  it("a person's change applies at once", async () => {
    const { brief, element } = setup()
    await tick()
    const change = card(element, "add")
    change.querySelector('[name="edits"]').value = JSON.stringify([{ by: 3 }])
    change.querySelector("form").requestSubmit()
    await tick()
    expect(brief.doc().count).toBe(3)
    expect(change.querySelector(".agent-iface-result").textContent).toContain("Changed: count is 3.")
  })

  it("says why a call failed, and what a field needs", async () => {
    const { element } = setup()
    await tick()
    const change = card(element, "add")
    const result = () => change.querySelector(".agent-iface-result")
    change.querySelector("form").requestSubmit()
    await tick()
    expect(result().textContent).toBe("Give edits.")
    change.querySelector('[name="edits"]').value = "[{nope"
    change.querySelector("form").requestSubmit()
    await tick()
    expect(result().textContent).toBe("edits is not JSON.")
    change.querySelector('[name="edits"]').value = JSON.stringify([{ by: "lots" }])
    change.querySelector("form").requestSubmit()
    await tick()
    expect(result().textContent).toMatch(/^That cannot be changed:/)
    expect(result().classList.contains("error")).toBe(true)
  })

  it("a document with no interface says so", async () => {
    const repo = new Repo({ network: [] })
    const note = repo.create({ "@patchwork": { type: "note" } })
    const element = document.createElement("div")
    InterfacePanel(note, element, { repo, registry })
    await tick()
    expect(element.textContent).toContain("A note has no interface installed")
  })

  it("fields by schema, every kind, read back as the method takes them", () => {
    const cases = [
      [{ enum: ["a", "b"] }, "b", "b"],
      [{ type: "boolean" }, true, true],
      [{ type: "number" }, "2.5", 2.5],
      [{ type: "array", items: { type: "string" } }, "one\n two \n\n", ["one", "two"]],
      [{ type: "string" }, "words", "words"],
      [{ type: "array", items: { type: "object" } }, '[{"x":1}]', [{ x: 1 }]],
    ]
    for (const [schema, entered, expected] of cases) {
      const f = fieldFor("x", schema, false)
      if (schema.type === "boolean") f.input.checked = entered
      else f.input.value = entered
      expect(valueOf(f)).toEqual(expected)
    }
    expect(valueOf(fieldFor("x", { type: "string" }, false))).toBe(undefined)
    expect(() => valueOf(fieldFor("x", { type: "string" }, true))).toThrow("Give x.")
    const bad = fieldFor("x", { type: "object" }, false)
    bad.input.value = "{nope"
    expect(() => valueOf(bad)).toThrow("x is not JSON.")
  })
})

describe("a document as an object", () => {
  it("open gives the methods its actor may call, and create makes one", async () => {
    const repo = new Repo({ network: [] })
    const made = await create("tally", { title: "Patio" }, { repo, registry })
    expect(made.doc.kind).toBe("tally")
    const tally = await open(made.doc.url, { repo, registry })
    expect(Object.keys(tally).filter((k) => typeof tally[k] === "function")).toEqual(["read", "add", "check"])
    await tally.add({ edits: [{ by: 2 }, { by: 5 }] })
    expect(await tally.read()).toBe("Patio: 7")

    const asAgent = await open(made.doc.url, { repo, registry, actor: { kind: "agent", session: "automerge:someone" } })
    expect(typeof asAgent.claim).toBe("function")
    expect(tally.claim).toBeUndefined()
    expect(interfacesOf(registry, "note")).toEqual([])
    await expect(open(repo.create({ "@patchwork": { type: "note" } }).url, { repo, registry })).rejects.toThrow("A note has no interface installed.")
  })
})
