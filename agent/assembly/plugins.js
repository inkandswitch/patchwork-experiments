/** The `agent:tool` plugins of this realm's registry, as tools: a page's, or a pool's (a burst's). */

import { tryHostImport } from "../host/import.js"
import { pluginTool } from "../kernel/tool.js"
import { builtinIds, builtinInterfaceIds, takesBuiltin } from "./builtin.js"
import { interfaceErrors, isInterface } from "../interfaces/contract.js"
import { interfaceTools } from "../interfaces/tools.js"
import { packageOfPlugin } from "../knowledge/guides.js"

/** A registry of this realm's, or null where there is none (tests, a plain Node program). */
async function hostRegistry(type) {
  const plugins = await tryHostImport("plugins")
  return plugins ? plugins.getRegistry(type) : null
}

/** `ctx.packageOf`: the package behind a plugin of this realm's registry, `{ url, heads, name }`, or null (knowledge/guides.js). */
export async function packageOf(type, id) {
  return packageOfPlugin((await hostRegistry(type))?.get(id))
}

/**
 * Every `agent:tool` plugin of the registry, as a tool, as its package
 * declares it. A tool that would take a built-in's id is left out, and
 * `onError` is told.
 *
 * No code is loaded here. A tool's code is looked up at each call, and only
 * where the call runs: a tool that needs a page is offered in a pool, and its
 * calls park for a page, without its code ever loading in the pool. Code
 * failing to load costs that one call: it fails, saying so, and the run goes
 * on.
 */
export async function loadPluginTools({ onError, registry: given, skillRegistry: givenSkills } = {}) {
  const registry = given ?? (await hostRegistry("agent:tool"))
  const skills = givenSkills !== undefined ? givenSkills : given ? null : await hostRegistry("patchwork:skill")
  const found = []
  const taken = builtinIds()
  if (!registry) return skills ? interfaceToolsOf(skills, { onError, taken, found }) : []

  for (const description of registry.all()) {
    const id = description.id
    const refused = takesBuiltin(id, taken)
    if (refused) {
      onError?.(id, refused)
      continue
    }
    const current = async () => {
      const now = await registry.load(id).catch((err) => {
        throw new Error(`The code of ${id} did not load here: ${String(err?.message ?? err)}`)
      })
      if (!now) throw new Error(`${id} is no longer installed here.`)
      if (!now.module?.execute) throw new Error(`The ${id} package no longer provides an execute function.`)
      return now
    }
    found.push(pluginTool(description, current))
  }

  return skills ? interfaceToolsOf(skills, { onError, taken, found }) : found
}

/**
 * The tools of every datatype interface in the `patchwork:skill` registry
 * (INTERFACES.md), after the `agent:tool`s already `found`. An interface whose
 * declaration is wrong is left out whole, and `onError` told why; so is a
 * method whose tool would take a built-in's id or one already taken. This
 * package's own interfaces are registered too, for other readers, and built
 * in here (assembly/builtin.js), so they are skipped.
 */
function interfaceToolsOf(registry, { onError, taken, found }) {
  const own = builtinInterfaceIds()
  const ids = new Set(found.map((t) => t.id))
  for (const meta of registry.all()) {
    if (!isInterface(meta) || own.has(meta.id)) continue
    const errors = interfaceErrors(meta)
    if (errors.length) {
      onError?.(meta.id, new Error(`Not a usable interface: ${errors.join("; ")}`))
      continue
    }
    const current = async () => {
      const now = await registry.load(meta.id).catch((err) => {
        throw new Error(`The code of the ${meta.id} interface did not load here: ${String(err?.message ?? err)}`)
      })
      if (!now) throw new Error(`The ${meta.id} interface is no longer installed here.`)
      return now
    }
    const implementation = async () => {
      const module = (await current()).module
      const methods = module?.methods ?? module?.default?.methods
      if (!methods) throw new Error(`The ${meta.id} package gives no methods.`)
      return methods
    }
    for (const tool of interfaceTools(meta, implementation, { current })) {
      const refused = takesBuiltin(tool.id, taken) ?? (ids.has(tool.id) ? new Error(`'${tool.id}' is already a tool; the ${meta.id} interface cannot take it.`) : null)
      if (refused) {
        onError?.(tool.id, refused)
        continue
      }
      ids.add(tool.id)
      found.push(tool)
    }
  }
  return found
}
