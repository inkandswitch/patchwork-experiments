/**
 * The Interface panel (INTERFACES.md, *People*): for any document, its
 * datatype's interface — what the document is for, then each method a
 * person may call as a form built from its arguments, and what the call
 * answered. The path every method has, whatever its datatype's own view
 * offers. Make methods are left to the new-document menu.
 */

import { interfacesOf, callMethod } from "../interfaces/open.js"
import { methodsOf, allows } from "../interfaces/contract.js"
import { typeOf } from "../interfaces/tools.js"
import { tryHostImport } from "../host/import.js"
import { ensureStyles } from "./styles.js"

const PERSON = { kind: "person" }
/** Arguments a person writes at length. */
const LONG = /^(text|prompt|note|statement|why|answer|source|code|description|summary)$/

function el(tag, className = null, text = null) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

/** How an argument is entered: `{ kind, node }`, and how its value is read back. */
export function fieldFor(name, schema = {}, required = false) {
  const label = el("label", "agent-iface-field")
  const words = el("span", "agent-iface-label", `${name}${required ? "" : " (optional)"}`)
  label.append(words)
  let input
  let kind
  if (Array.isArray(schema.enum)) {
    kind = "enum"
    input = el("select")
    if (!required) input.append(Object.assign(el("option", null, "—"), { value: "" }))
    for (const v of schema.enum) input.append(Object.assign(el("option", null, String(v)), { value: String(v) }))
  } else if (schema.type === "boolean") {
    kind = "boolean"
    input = Object.assign(el("input"), { type: "checkbox" })
  } else if (schema.type === "number" || schema.type === "integer") {
    kind = "number"
    input = Object.assign(el("input"), { type: "number", step: "any" })
  } else if (schema.type === "array" && schema.items?.type === "string") {
    kind = "lines"
    input = Object.assign(el("textarea"), { rows: 3, placeholder: "one per line" })
  } else if (schema.type === "string" || schema.type == null) {
    kind = "string"
    input = LONG.test(name) || String(schema.description ?? "").length > 120 ? Object.assign(el("textarea"), { rows: 3 }) : el("input")
  } else {
    kind = "json"
    input = Object.assign(el("textarea"), { rows: 5, placeholder: schema.type === "array" ? "[ … ] as JSON" : "{ … } as JSON" })
  }
  input.name = name
  label.append(input)
  if (schema.description) label.append(el("span", "agent-iface-hint", schema.description))
  return { name, kind, required, node: label, input }
}

/** A field's value, or undefined when an optional one is left empty. Throws on JSON that does not parse. */
export function valueOf(field) {
  const { kind, input, required, name } = field
  if (kind === "boolean") return input.checked
  const raw = String(input.value ?? "")
  if (!raw.trim()) {
    if (required) throw new Error(`Give ${name}.`)
    return undefined
  }
  if (kind === "number") return Number(raw)
  if (kind === "lines") return raw.split("\n").map((l) => l.trim()).filter(Boolean)
  if (kind === "json") {
    try {
      return JSON.parse(raw)
    } catch {
      throw new Error(`${name} is not JSON.`)
    }
  }
  return raw
}

const textOf = (result) => (typeof result === "string" ? result : typeof result?.text === "string" ? result.text : JSON.stringify(result, null, 2))

/**
 * Mount the panel for `handle` in `element`. `registry` is the
 * `patchwork:skill` registry (the host's when not given), `repo` the
 * person's. Returns its disposer.
 */
export function InterfacePanel(handle, element, { repo = globalThis.repo, registry = null } = {}) {
  ensureStyles()
  const root = el("div", "patchwork-agent agent-iface")
  element.append(root)
  let disposed = false

  const openDoc = (url) => root.dispatchEvent(new CustomEvent("patchwork:open-document", { detail: { url }, bubbles: true, composed: true }))

  function methodCard(skills, meta, method) {
    const card = el("details", "agent-iface-method")
    card.dataset.method = method.name
    const summary = el("summary")
    summary.append(el("span", "agent-iface-name", method.title ?? method.name), el("span", "agent-iface-kind", method.kind))
    card.append(summary, el("p", "agent-iface-description", method.description))
    const form = el("form", "agent-iface-form")
    const props = method.args.properties ?? {}
    const required = new Set(method.args.required ?? [])
    const fields = Object.entries(props).map(([name, schema]) => fieldFor(name, schema, required.has(name)))
    for (const f of fields) form.append(f.node)
    const run = Object.assign(el("button", null, method.present?.verb ?? method.title ?? method.name), { type: "submit" })
    const out = el("pre", "agent-iface-result")
    out.hidden = true
    form.append(run, out)
    form.addEventListener("submit", async (event) => {
      event.preventDefault()
      out.hidden = false
      out.classList.remove("error")
      let args
      try {
        args = Object.fromEntries(fields.map((f) => [f.name, valueOf(f)]).filter(([, v]) => v !== undefined))
      } catch (err) {
        out.classList.add("error")
        out.textContent = err.message
        return
      }
      run.disabled = true
      out.textContent = "…"
      try {
        const result = await callMethod(skills, meta, method.name, { handle, args, repo, actor: PERSON })
        if (disposed) return
        out.textContent = textOf(result)
        if (result?.doc?.url) {
          const open = Object.assign(el("button", null, `Open ${result.doc.name ?? "it"}`), { type: "button" })
          open.addEventListener("click", () => openDoc(result.doc.url))
          out.append("\n", open)
        }
      } catch (err) {
        if (disposed) return
        out.classList.add("error")
        out.textContent = String(err?.message ?? err)
      } finally {
        run.disabled = false
      }
    })
    card.append(form)
    return card
  }

  async function mount() {
    const skills = registry ?? (await tryHostImport("plugins"))?.getRegistry?.("patchwork:skill") ?? null
    if (disposed) return
    const type = typeOf(handle.doc())
    const metas = skills ? interfacesOf(skills, type) : []
    if (!metas.length) {
      root.append(el("p", "agent-iface-none", `${type ? `A ${type}` : "This document"} has no interface installed: read and edit it in its own view.`))
      return
    }
    for (const meta of metas) {
      const section = el("section", "agent-iface-interface")
      section.dataset.interface = meta.id
      section.append(el("h2", null, meta.name ?? meta.id), el("p", "agent-iface-purpose", meta.description))
      const mine = methodsOf(meta).filter((m) => m.kind !== "create" && allows(m, PERSON))
      for (const method of mine) section.append(methodCard(skills, meta, method))
      if (!mine.length) section.append(el("p", "agent-iface-none", "Nothing here for a person to call: an agent works it."))
      root.append(section)
    }
  }

  mount().catch((err) => {
    if (!disposed) root.append(el("p", "agent-iface-none error", String(err?.message ?? err)))
  })

  return () => {
    disposed = true
    root.remove()
  }
}
