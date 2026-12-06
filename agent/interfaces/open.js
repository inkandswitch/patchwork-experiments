/**
 * A document as an object (INTERFACES.md, *Code*): its datatype's interface,
 * found in the `patchwork:skill` registry, with each method a function of
 * the method's arguments. The `datatype-interfaces` library (index.js) and
 * the Interface panel (ui/interface-panel.js) are this.
 *
 *   const brief = await open(url, { repo })
 *   await brief.change({ edits: [ … ] })
 *
 * Calls are a person's unless `actor` says otherwise, and a method the actor
 * may not call is not there.
 */

import { isInterface, methodsOf, allows } from "./contract.js"
import { typeOf } from "./tools.js"
import { tryHostImport } from "../host/import.js"

const PERSON = Object.freeze({ kind: "person" })

/** The host's `patchwork:skill` registry, or null where there is none. */
async function skillRegistry(given) {
  if (given) return given
  return (await tryHostImport("plugins"))?.getRegistry?.("patchwork:skill") ?? null
}

/** Every interface of `type` in `registry`, as declared: the first is the one `open` uses. */
export const interfacesOf = (registry, type) => (registry?.all?.() ?? []).filter((meta) => isInterface(meta) && meta.supportedDatatypes.includes(type))

/** The methods' code of interface `meta`, as registered now. */
export async function methodsCode(registry, meta) {
  const loaded = await registry.load(meta.id)
  const module = loaded?.module
  const methods = module?.methods ?? module?.default?.methods
  if (!methods) throw new Error(`The ${meta.name ?? meta.id} package gives no methods.`)
  return methods
}

/**
 * Call method `name` of `meta`: on `handle` (a create method takes none), as
 * `actor`, with `repo`. Refuses an actor the method does not allow.
 */
export async function callMethod(registry, meta, name, { handle = null, args = {}, repo, actor = PERSON, extra = {} }) {
  const method = methodsOf(meta).find((m) => m.name === name)
  if (!method) throw new Error(`${meta.name ?? meta.id} has no method ${name}.`)
  if (!allows(method, actor)) throw new Error(`${meta.name ?? meta.id}: ${name} is ${method.actors.join(" and ")} only.`)
  const fn = (await methodsCode(registry, meta))[name]
  if (typeof fn !== "function") throw new Error(`The ${meta.name ?? meta.id} package no longer provides ${name}.`)
  const ctx = { ...extra, repo, actor }
  return method.kind === "create" ? fn(args, ctx) : fn(handle, args, ctx)
}

/**
 * The document at `target` (a URL or a handle) as an object: `meta`, its
 * `handle`, and one async function per method `actor` may call on it.
 */
export async function open(target, { repo = globalThis.repo, actor = PERSON, registry = null } = {}) {
  const skills = await skillRegistry(registry)
  if (!skills) throw new Error("There is no plugin registry here to find the document's interface in.")
  const handle = typeof target === "string" ? await repo.find(target) : target
  const type = typeOf(handle.doc())
  const [meta] = interfacesOf(skills, type)
  if (!meta) throw new Error(`${type ? `A ${type}` : "This document"} has no interface installed.`)
  const object = { meta, handle }
  for (const method of methodsOf(meta)) {
    if (method.kind === "create" || !allows(method, actor)) continue
    object[method.name] = (args = {}) => callMethod(skills, meta, method.name, { handle, args, repo, actor })
  }
  return Object.freeze(object)
}

/** Make a document of `datatype` with its interface's create method `name` (the first create method, if not given). */
export async function create(datatype, args = {}, { repo = globalThis.repo, actor = PERSON, registry = null, name = null } = {}) {
  const skills = await skillRegistry(registry)
  const [meta] = interfacesOf(skills, datatype)
  if (!meta) throw new Error(`A ${datatype} has no interface installed.`)
  const method = methodsOf(meta).find((m) => m.kind === "create" && (!name || m.name === name))
  if (!method) throw new Error(`${meta.name ?? meta.id} declares no create method${name ? ` ${name}` : ""}.`)
  return callMethod(skills, meta, method.name, { args, repo, actor })
}
