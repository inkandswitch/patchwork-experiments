/**
 * The Interface panel and the library behind it (INTERFACES.md, *People*,
 * *Code*), on the brief's own interface as the registry lists it: a person's
 * calls go through the same methods an agent's do, as a person.
 */

import { describe, it, expect, beforeEach } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { InterfacePanel, fieldFor, valueOf } from "./interface-panel.js"
import { open, create, interfacesOf } from "../interfaces/open.js"
import { meta, methods } from "../workflow/brief-interface.js"
import { initBrief, propose } from "../workflow/brief.js"

await initSubduction()

const tick = () => new Promise((resolve) => setTimeout(resolve, 30))
beforeEach(() => document.body.replaceChildren())

/** A registry as Patchwork's, listing the brief's interface. */
const registry = {
  all: () => [meta],
  load: async (id) => (id === meta.id ? { ...meta, module: { documentation: "the manual", methods } } : null),
}

function setup(over = () => {}) {
  const repo = new Repo({ network: [] })
  const brief = repo.create({})
  brief.change((d) => {
    initBrief(d, { title: "Patio" })
    over(d)
  })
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
    expect(element.querySelector("h2").textContent).toBe("Brief")
    expect(element.textContent).toContain(meta.description)
    const shown = [...element.querySelectorAll("[data-method]")].map((c) => c.dataset.method)
    expect(shown).toEqual(["read", "change", "accept", "decline", "check"])
  })

  it("a person's change applies at once; an accept decides a proposal", async () => {
    const { brief, element } = setup((d) => propose(d, { id: "p1", edits: [{ op: "add", kind: "constraint", id: "lfp", text: "LFP only" }], why: "w", by: "automerge:lead" }))
    await tick()
    const change = card(element, "change")
    change.querySelector('[name="edits"]').value = JSON.stringify([{ op: "problem", text: "A patio for all weathers" }])
    change.querySelector("form").requestSubmit()
    await tick()
    expect(brief.doc().problem).toBe("A patio for all weathers")
    expect(brief.doc().proposals).toHaveLength(1)
    expect(change.querySelector(".agent-iface-result").textContent).toContain("Changed: Problem: A patio for all weathers.")

    const accept = card(element, "accept")
    accept.querySelector('[name="proposal"]').value = "p1"
    accept.querySelector("form").requestSubmit()
    await tick()
    expect(brief.doc().proposals[0].status).toBe("accepted")
    expect(brief.doc().constraints.map((c) => c.id)).toEqual(["lfp"])
  })

  it("says why a call failed, and what a field needs", async () => {
    const { element } = setup()
    await tick()
    const accept = card(element, "accept")
    accept.querySelector("form").requestSubmit()
    await tick()
    expect(accept.querySelector(".agent-iface-result").textContent).toBe("Give proposal.")
    accept.querySelector('[name="proposal"]').value = "p9"
    accept.querySelector("form").requestSubmit()
    await tick()
    expect(accept.querySelector(".agent-iface-result").textContent).toBe("No proposal 'p9' in this brief.")
    expect(accept.querySelector(".agent-iface-result").classList.contains("error")).toBe(true)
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
    const made = await create("agent-brief", { title: "Patio" }, { repo, registry })
    expect(made.doc.kind).toBe("agent-brief")
    const brief = await open(made.doc.url, { repo, registry })
    expect(Object.keys(brief).filter((k) => typeof brief[k] === "function")).toEqual(["read", "change", "accept", "decline", "check"])
    await brief.change({ edits: [{ op: "add", kind: "finding", id: "rain", text: "Victoria gets about 600 mm of rain a year", source: "https://example.com/climate" }] })
    expect(await brief.read()).toContain("rain: Victoria gets about 600 mm of rain a year (https://example.com/climate)")

    const asAgent = await open(made.doc.url, { repo, registry, actor: { kind: "agent", session: "automerge:someone" } })
    expect(asAgent.accept).toBeUndefined()
    expect(typeof asAgent.lead).toBe("function")
    expect(interfacesOf(registry, "note")).toEqual([])
    await expect(open(repo.create({ "@patchwork": { type: "note" } }).url, { repo, registry })).rejects.toThrow("A note has no interface installed.")
  })
})
