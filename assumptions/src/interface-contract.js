// A copy of agent/interfaces/contract.js (the datatype-interface validator), kept here so this package's tests stand alone. Re-copy when that changes.
/**
 * A datatype's interface (INTERFACES.md): a `patchwork:skill` plugin that says
 * which datatype it is the manual for and declares the methods its documents
 * can be worked with. This module reads such a declaration and says what is
 * wrong with one. No imports, so a package may copy it.
 *
 *   {
 *     type: "patchwork:skill",
 *     id, name,
 *     description,             what a document of this kind is for
 *     supportedDatatypes: [T], the datatypes it is the interface of
 *     toolPrefix?,             tools are `<prefix>_<method>`; default from T
 *     pin?: { method, args? }, a standing view: one of its read methods,
 *                              with the arguments that make it bounded
 *     methods: { <name>: { kind, description, args?, risk?, where?, actors?,
 *                          needs?, scoped?, upfront?, present?, name? } },
 *     load() → { documentation, methods: { <name>: (handle, args, ctx) | (args, ctx) } }
 *   }
 *
 * Everything above `load` is plain JSON, so a registry can list the whole
 * interface, and hand it to a worker, without loading the package.
 */

/** What a method does: reads, changes the document (one list of ops, all or none), starts work, or makes a document. */
export const KINDS = Object.freeze(["read", "change", "do", "create"])
export const ACTORS = Object.freeze(["person", "agent"])
const RISKS = ["read", "self", "edit", "write", "external"]
const WHERE = ["worker", "host"]
const NAME = /^[a-z][a-z0-9_]*$/
/** More than this and an interface stops being one thing a reader takes in at once. */
export const MAX_METHODS = 10
/** How much of a schema's text a model reads in every request that offers the method. */
const MAX_DESCRIPTION = 2000

/** Is this registry entry an interface, rather than a skill that is only prose? */
export const isInterface = (meta) => !!meta && Array.isArray(meta.supportedDatatypes) && !!meta.methods && typeof meta.methods === "object"

/** `agent-brief` → `agent_brief`: what a datatype id is as the front of a tool name. */
export const slug = (id) => String(id ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")

export const prefixOf = (meta) => meta.toolPrefix ?? slug(meta.supportedDatatypes?.[0])

/** A method's tool id: `<prefix>_<name>`, which every provider accepts as a tool name. */
export const toolIdOf = (meta, name) => `${prefixOf(meta)}_${name}`

/** A method as its declaration says, with the defaults filled in. */
export function methodOf(meta, name) {
  const m = meta.methods?.[name]
  if (!m) return null
  return {
    ...m,
    name,
    kind: m.kind,
    risk: m.risk ?? (m.kind === "read" ? "read" : "edit"),
    where: m.where ?? "worker",
    actors: Array.isArray(m.actors) ? m.actors : [...ACTORS],
    args: m.args ?? { type: "object", properties: {} },
  }
}

export const methodsOf = (meta) => Object.keys(meta.methods ?? {}).map((name) => methodOf(meta, name))

/** May `actor` (`{ kind: "person" | "agent" }`) call this method? */
export const allows = (method, actor) => method.actors.includes(actor?.kind)

/** Why `meta` is not a usable interface; empty when it is. */
export function interfaceErrors(meta) {
  const errors = []
  const at = (where, what) => errors.push(`${where}: ${what}`)
  if (!meta || typeof meta !== "object") return ["not an object"]
  if (typeof meta.id !== "string" || !meta.id) at("id", "a non-empty string")
  if (typeof meta.description !== "string" || !meta.description.trim()) at("description", "say what a document of this kind is for")
  if (!Array.isArray(meta.supportedDatatypes) || !meta.supportedDatatypes.length) at("supportedDatatypes", "name at least one datatype")
  else if (meta.supportedDatatypes.some((t) => typeof t !== "string" || !t || t === "*")) at("supportedDatatypes", "datatype ids; '*' has doc_read and doc_edit")
  if (meta.toolPrefix != null && !NAME.test(String(meta.toolPrefix))) at("toolPrefix", "lowercase letters, digits and _")
  else if (!NAME.test(prefixOf(meta) || "")) at("toolPrefix", "the datatype id does not make a tool name; give toolPrefix")
  const names = Object.keys(meta.methods ?? {})
  if (!names.length) at("methods", "declare at least one")
  if (names.length > MAX_METHODS) at("methods", `${names.length} is more than ${MAX_METHODS}: fold verbs into a change method's ops`)
  for (const name of names) {
    const m = meta.methods[name]
    const where = `methods.${name}`
    if (!NAME.test(name)) at(where, "a method name is lowercase letters, digits and _")
    if (!m || typeof m !== "object") {
      at(where, "not an object")
      continue
    }
    if (!KINDS.includes(m.kind)) at(where, `kind is one of ${KINDS.join(", ")}`)
    if (typeof m.description !== "string" || !m.description.trim()) at(where, "description: when and why to call it, not only what it does")
    else if (m.description.length > MAX_DESCRIPTION) at(where, `description is over ${MAX_DESCRIPTION} characters`)
    if (m.risk != null && !RISKS.includes(m.risk)) at(where, `risk is one of ${RISKS.join(", ")}`)
    if (m.where != null && !WHERE.includes(m.where)) at(where, `where is one of ${WHERE.join(", ")}`)
    if (m.actors != null && (!Array.isArray(m.actors) || !m.actors.length || m.actors.some((a) => !ACTORS.includes(a)))) at(where, `actors is a non-empty list of ${ACTORS.join(", ")}`)
    if (m.needs != null && (!Array.isArray(m.needs) || m.needs.some((n) => typeof n !== "string"))) at(where, "needs is a list of strings")
    if (m.present != null && (typeof m.present !== "object" || typeof m.present.verb !== "string" || (m.present.detail != null && typeof m.present.detail !== "string" && typeof m.present.detail !== "function"))) at(where, "present is { verb, detail? }, detail naming an argument")
    const args = m.args ?? { type: "object", properties: {} }
    if (args.type !== "object" || (args.properties != null && typeof args.properties !== "object")) at(`${where}.args`, "a JSON Schema of type object")
    for (const [key, prop] of Object.entries(args.properties ?? {})) {
      if (key === "url" && m.kind !== "create") at(`${where}.args.${key}`, "`url` is the document the method is called on; name the argument otherwise")
      if (!prop || typeof prop.description !== "string" || !prop.description.trim()) at(`${where}.args.${key}`, "every argument needs a description")
    }
    for (const key of args.required ?? []) if (!(key in (args.properties ?? {}))) at(`${where}.args.required`, `'${key}' is not a property`)
  }
  // The standing view a session about such a document is shown (SESSION.md, *The subject's standing view*): one of its read methods.
  if (meta.pin != null) {
    const read = meta.methods?.[meta.pin?.method]
    if (typeof meta.pin !== "object" || !read || read.kind !== "read") at("pin", "{ method, args? }, method naming one of its read methods")
    else if (meta.pin.args != null && (typeof meta.pin.args !== "object" || Array.isArray(meta.pin.args))) at("pin.args", "an object of that method's arguments")
  }
  return errors
}

/** A tool's or panel's words for a call: the method's verb, and the argument it names as the detail. */
export function presentOf(method) {
  const p = method.present
  if (!p) return null
  if (typeof p.detail === "function") return p
  const field = p.detail
  return { verb: p.verb, detail: field ? (input) => (input?.[field] == null ? null : String(input[field])) : null }
}

/**
 * The methods part of an interface's manual, from its declaration: what a
 * reader of the documentation can call, as tools, and what each is for.
 */
export function methodsSection(meta) {
  const lines = [`## Methods of ${meta.name ?? meta.id} (${meta.supportedDatatypes.join(", ")})`, ""]
  for (const m of methodsOf(meta)) {
    const who = m.actors.length === 1 ? (m.actors[0] === "person" ? " — a person's only" : " — an agent's only") : ""
    const args = Object.keys(m.args.properties ?? {})
    const on = m.kind === "create" ? "" : "url, "
    lines.push(`- \`${toolIdOf(meta, m.name)}\`(${on}${args.join(", ")}) — ${m.kind}${who}. ${m.description.split("\n")[0]}`)
  }
  return lines.join("\n")
}
