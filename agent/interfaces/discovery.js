/**
 * Meeting a document whose datatype has an interface (INTERFACES.md): the
 * reader is told what the document is for and handed the whole interface at
 * once — its methods become callable on the next request (kernel/toolset.js
 * requestSchemas, `offeredTools`) — rather than finding each verb by search.
 */

import { typeOf } from "./tools.js"

/** The interface tools in `toolset` for datatype `type`, in declaration order. */
export const interfaceToolsFor = (toolset, type) => (type ? (toolset?.tools ?? []).filter((t) => t.interface && (t.supportedDatatypes ?? []).includes(type)) : [])

/**
 * What a reader is told on meeting a document of `type`: what it is for, the
 * methods it can call, and where its manual is. Null when the type has no
 * interface here.
 */
export function interfaceNote(tools) {
  if (!tools.length) return null
  const { id, name, purpose } = tools[0].interface
  const methods = tools.map((t) => `${t.id} (${t.interface.kind})`).join(", ")
  return [`This is ${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}: ${purpose}`, `Work it with its methods, callable now: ${methods}. Its manual: skill_read "${id}".`].join("\n")
}

/** The methods part of an interface's manual, from its tools as a run has them. */
export function methodsText(tools) {
  const { name } = tools[0].interface
  const lines = [`## Methods of the ${name}, callable now`, ""]
  for (const t of tools) {
    const args = Object.keys(t.input_schema?.properties ?? {})
    lines.push(`- \`${t.id}\`(${args.join(", ")}) — ${t.interface.kind}. ${String(t.description ?? "").split("\n")[0]}`)
  }
  return lines.join("\n")
}

/**
 * The ids of the interface tools for the datatype of the session's subject,
 * which every request of the run offers (kernel/runner.js prepareRun): a
 * session attached to a brief knows the brief's verbs from its first turn.
 */
export async function subjectInterface(doc, repo, toolset, { waitMs = 3000 } = {}) {
  const url = doc?.subject
  if (!url || !repo) return []
  const type = await Promise.race([
    repo.find(url).then((h) => typeOf(h.doc()), () => null),
    new Promise((resolve) => setTimeout(() => resolve(null), waitMs)),
  ])
  return interfaceToolsFor(toolset, type).map((t) => t.id)
}

/**
 * `result` (a tool's answer about the document at `url`) with the interface
 * note after its text and the interface's tools offered. Unchanged when the
 * document's type has none, or `interfaceFor` is not given.
 */
export async function withInterface(result, url, ctx) {
  if (!ctx?.interfaceFor || !url) return result
  const type = await ctx.repo.find(url).then((h) => typeOf(h.doc()), () => null)
  const tools = ctx.interfaceFor(type)
  const note = interfaceNote(tools)
  if (!note) return result
  const offered = tools.map((t) => t.id)
  if (typeof result === "string") return { text: `${result}\n\n${note}`, facts: { offeredTools: offered } }
  if (result && typeof result === "object" && typeof result.text === "string") {
    return { ...result, text: `${result.text}\n\n${note}`, facts: { ...(result.facts ?? {}), offeredTools: [...new Set([...(result.facts?.offeredTools ?? []), ...offered])] } }
  }
  return result
}
