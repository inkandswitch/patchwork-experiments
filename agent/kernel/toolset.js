/**
 * Which tools a session is offered, out of those a runner has.
 *
 * Decided by what each tool declares and what the session document says, and
 * by nothing else: no list of tool ids anywhere says who gets what.
 *
 *   scoped   true: a research step may have it too. "only": a research step
 *            alone has it. Otherwise a full-access session alone.
 *   needs    what it needs of the session (session/capabilities.js); a
 *            session without all of it is not offered the tool
 *   where    who can run it; a session placed on a worker is offered only
 *            what runs there (placement.js)
 *
 * The same functions say what a step would get before it has a session
 * (placement.js checkStepTools), so the answer cannot differ from what its
 * runner then builds.
 */

import { summaryWindow } from "../session/request.js"
import { sessionCapabilities } from "../session/capabilities.js"
import { fitsPlacement, WORKER } from "./placement.js"
import { toSchema } from "./tool.js"
import { interfaceToolsFor } from "../interfaces/discovery.js"

/** Rank installed descriptions, without loading the packages. An exact ID always wins. */
export function matchingActions(entries, query, limit = 6) {
  const terms = String(query ?? "").toLowerCase().match(/[a-z0-9_]+/g) ?? []
  const words = [...new Set(terms.filter((word) => !["the", "for", "and", "with", "from", "that", "this", "what", "make"].includes(word)))]
  const scored = []
  for (const entry of entries) {
    const label = [entry.id, entry.name, ...[].concat(entry.supportedDatatypes ?? [])].join(" ").toLowerCase()
    const detail = String(entry.description ?? "").toLowerCase()
    let score = entry.id === query ? 1000 : 0
    for (const word of words) score += label.includes(word) ? 4 : detail.includes(word) ? 1 : 0
    if (score || !terms.length) scored.push({ entry, score })
  }
  return scored.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id)).slice(0, limit).map(({ entry }) => entry)
}

/** Editors offered by the registry, with datatype-specific views before generic inspectors. */
export function viewsForDatatype(views, datatype) {
  const specific = []
  const generic = []
  for (const view of views) {
    if (view.unlisted) continue
    const supported = [].concat(view.supportedDatatypes ?? [])
    if (supported.includes(String(datatype))) specific.push(view)
    else if (supported.includes("*")) generic.push(view)
  }
  return [...specific, ...generic]
}

/**
 * Does this tool describe itself in every request? Its own word (`upfront:
 * true`), a built-in's or a package's alike: the everyday operations, and
 * whatever an installed package says a model should know it can reach for
 * from the start — a notebook to compute in, say — rather than find out by
 * searching for something it does not know is there.
 */
export const isUpfront = (tool) => tool?.upfront === true

/**
 * The tool descriptions a request carries. Only descriptions sent to the
 * model change: pending calls keep the same executor and scope.
 *
 * In a session that discovers its actions (it has registry_list and no list
 * of enabled tools): the tools that are upfront, then each action discovered
 * or called since the last summary, in the order it was found, so the
 * request's prefix stays byte-stable as the work finds more.
 */
export function requestSchemas(toolset, doc) {
  if (isLeading(doc)) return discoveredSchemas({ ...toolset, schemas: toolset.schemas.filter((s) => leadMay(toolset.get(s.id))) }, doc)
  return discoveredSchemas(toolset, doc)
}

function discoveredSchemas(toolset, doc) {
  if (!toolset.get("registry_list") || Array.isArray(doc.tools?.enabled)) return toolset.schemas
  const turns = (doc.turns ?? []).filter((turn) => !turn.streaming)
  const { startIndex } = summaryWindow(turns)
  const discovered = new Set()
  for (let i = startIndex; i < turns.length; i++) {
    for (const block of turns[i].blocks ?? []) {
      if (block.type === "call") discovered.add(block.tool)
      if (block.type === "result" && Array.isArray(block.facts?.offeredTools)) {
        for (const id of block.facts.offeredTools) discovered.add(id)
      }
    }
  }
  // The interface of the session's subject is offered from the start (kernel/runner.js prepareRun).
  const upfront = (id) => isUpfront(toolset.get(id)) || !!toolset.met?.has(id)
  const schemas = toolset.schemas.filter((schema) => upfront(schema.id))
  const byId = new Map(toolset.schemas.map((schema) => [schema.id, schema]))
  for (const id of discovered) {
    if (!upfront(id) && byId.has(id)) schemas.push(byId.get(id))
  }
  return schemas
}

/** Descriptions are safe to pass to tool discovery. Never pass executable tool objects. */
export function discoveryContext(toolset, tool) {
  if (!tool?.discoversActions) return {}
  return {
    findActions: (query) => findActions(toolset, query),
    // A datatype's interface, as this run's tools (interfaces/discovery.js).
    interfaceFor: (type) => interfaceToolsFor(toolset, type),
    interfaceTools: (id) => toolset.tools.filter((t) => t.interface?.id === id),
    actionsForDatatype: (datatype, packageIsSpecific) => toolset.tools.filter((action) => {
      const supported = [].concat(action.supportedDatatypes ?? [])
      if (supported.length) return supported.includes(datatype.id) || supported.includes("*")
      return packageIsSpecific && action.source === datatype.importUrl
    }).slice(0, 6).map((action) => action.id),
  }
}

export function findActions(toolset, query) {
  return matchingActions(toolset.tools, query).map(({ id, name }) => ({ id, name }))
}

/** Tools as a toolset: what the loop is given, and what a view asks about calls. */
export function toolsetOf(tools) {
  const byId = new Map(tools.map((tool) => [tool.id, tool]))
  return { tools, schemas: tools.map(toSchema), get: (id) => byId.get(id) ?? null }
}

const offered = (tool, has) => (tool.needs ?? []).every((need) => has.has(need))

/** Does this plugin declare a tool a research step may have? Scoped as exactly true, and declared a worker tool. */
export const declaresScoped = (meta) => meta?.scoped === true && (meta.where ?? WORKER) === WORKER

/**
 * A full-access session's tools: every built-in not kept for research steps,
 * then the plugins, less what the session leaves out. A session that says
 * nothing gets everything; one whose `enabled` is a list gets exactly that
 * list, so an empty list is no tools, not all of them.
 */
export function fullTools(doc, { builtins = [], plugins = [] } = {}) {
  const has = sessionCapabilities(doc)
  const all = [...builtins.filter((tool) => tool.scoped !== "only"), ...plugins]
  const enabled = doc?.tools?.enabled
  const disabled = doc?.tools?.disabled ?? []
  const placement = doc?.tools?.where ?? null
  const lead = has.has("lead")
  return (Array.isArray(enabled) ? all.filter((tool) => enabled.includes(tool.id)) : all).filter(
    (tool) => !disabled.includes(tool.id) && offered(tool, has) && fitsPlacement(tool, placement) && (!lead || leadMay(tool)),
  )
}

/**
 * What a session leading a brief may use (BRIEF.md, *The lead's tools*):
 * tools that only read or touch its own session, the brief's and the
 * workflow's, and the web. It talks, proposes and sends goals out; the work
 * is done by steps, which see the brief and not the conversation.
 */
/** Does `doc` lead a brief now? Read off the document as it stands, so it holds from the call after brief_create or brief_lead, mid-run. */
export const isLeading = (doc) => !!doc?.brief?.url && !doc?.workflow?.planUrl

export const LEAD_REFUSAL = "This conversation leads a brief, so it does no work on the job itself. Send the work to a workflow step that pursues one of the brief's goals (workflow_create with `goal`), or change the brief with brief_change."

/**
 * `tool` as a call in `doc` may run it: itself, or — in a session that leads a
 * brief and may not use it — a stand-in that asks nobody and refuses. A run's
 * toolset is built once, before a brief_create in it; this is the rule from
 * the next call on.
 */
export function withinLead(tool, doc) {
  if (!tool || !isLeading(doc) || leadMay(tool)) return tool
  return Object.freeze({ ...tool, risk: "read", alwaysAsk: undefined, askWhen: undefined, execute: () => { throw new Error(LEAD_REFUSAL) } })
}

export const leadMay = (tool) => {
  const risk = tool.risk ?? "write"
  if (risk === "read" || risk === "self") return true
  if ((tool.needs ?? []).some((n) => n === "briefs" || n === "workflows")) return true
  return tool.group === "web"
}

/**
 * A research step's tools: the built-ins that declare `scoped`, then the
 * plugins that declare `scoped: true` on a worker and take no built-in's id,
 * the first of two with one id. Whatever the session says about its tools is
 * not consulted: it is not the session's to say.
 */
export function scopedTools(doc, { builtins = [], plugins = [] } = {}) {
  const has = sessionCapabilities(doc, { scoped: true })
  const taken = new Set(builtins.map((tool) => tool.id))
  const admitted = []
  for (const tool of plugins) {
    if (!declaresScoped(tool) || typeof tool.id !== "string" || taken.has(tool.id)) continue
    taken.add(tool.id)
    admitted.push(tool)
  }
  return [...builtins.filter((tool) => tool.scoped && offered(tool, has)), ...admitted]
}
