/**
 * A datatype's interface as agent tools (INTERFACES.md): one tool per method
 * an agent may call, named `<prefix>_<method>`.
 *
 * A method on a document takes `url`, the document, which defaults to this
 * session's (its subject) — or, for an interface of this package that says
 * so, to a document of its own choosing (`builtin.defaultDoc`: a workflow's
 * is the last one this session started). The document must be of one of the
 * interface's datatypes. A `create` method takes no document.
 *
 * The code behind a method is looked up at each call, as a plugin tool's is
 * (kernel/tool.js pluginTool): a package edited mid-run is called as it now
 * is, and a package whose code fails to load fails that one call.
 */

import { allows, methodsOf, presentOf, toolIdOf } from "./contract.js"

/** The actor an agent's call is made as: the calling session. */
export const agentActor = (ctx) => ({ kind: "agent", session: ctx?.session?.url ?? null })

/** `ctx` with `actor` over it, everything else as it was (getters included). */
export function asActor(ctx, actor) {
  const over = Object.create(ctx ?? {})
  Object.defineProperty(over, "actor", { value: Object.freeze({ ...actor }), enumerable: true })
  return over
}

const article = (name) => (/^[aeiou]/i.test(String(name)) ? `an ${name}` : `a ${name}`)

/** The type of a document, as Patchwork marks it. */
export const typeOf = (doc) => doc?.["@patchwork"]?.type ?? null

/**
 * The document a method is called on: `url`, else the interface's own
 * default, else the session's subject. Throws, saying what to pass, when
 * there is none or it is of another kind.
 */
export async function documentFor(meta, url, ctx, builtin = null) {
  const subject = ctx?.session?.doc?.()?.subject ?? ctx?.subject ?? null
  const chosen = url ?? (builtin?.defaultDoc ? await builtin.defaultDoc(ctx) : null) ?? subject
  if (!chosen) throw new Error(`Say which ${meta.name ?? meta.id} with \`url\`: this session has no document attached.`)
  const repo = builtin?.repo?.(ctx) ?? ctx.repo
  const handle = await repo.find(chosen)
  const type = typeOf(handle.doc())
  if (!meta.supportedDatatypes.includes(type)) {
    const what = type ? article(type) : "not a typed document"
    throw new Error(`${chosen} is ${what}, not ${article(meta.supportedDatatypes.join(" or "))}.${url ? "" : " Pass the document's `url`."}`)
  }
  return handle
}

/** A tool's input schema: `url` for a method on a document, then the method's own arguments. */
function schemaOf(meta, method, builtin) {
  const own = method.args.properties ?? {}
  const url = method.kind === "create" ? {} : { url: { type: "string", description: builtin?.urlDescription ?? `The ${meta.name ?? meta.supportedDatatypes[0]}'s automerge: URL. Defaults to this session's document.` } }
  return { type: "object", properties: { ...url, ...own }, ...(method.args.required?.length ? { required: [...method.args.required] } : {}) }
}

/**
 * The tools of interface `meta`. `implementation()` is the package's methods
 * as registered now (`{ <name>: fn }`); `builtin` is what only this package's
 * own interfaces may say, in code: `repo(ctx)`, `defaultDoc(ctx)`,
 * `urlDescription`, and per method `summarize`.
 */
export function interfaceTools(meta, implementation, { builtin = null, current = null } = {}) {
  return methodsOf(meta)
    .filter((method) => allows(method, { kind: "agent" }))
    .map((method) => {
      const id = toolIdOf(meta, method.name)
      const call = async (input, ctx) => {
        const fns = await implementation()
        const fn = fns?.[method.name]
        if (typeof fn !== "function") throw new Error(`The ${meta.name ?? meta.id} package no longer provides ${method.name}.`)
        const { url, ...args } = input ?? {}
        const as = asActor(ctx, agentActor(ctx))
        if (method.kind === "create") return fn(args, as)
        return fn(await documentFor(meta, url, as, builtin), args, as)
      }
      return {
        id,
        name: method.title ?? `${meta.name ?? meta.id}: ${method.name}`,
        description: method.description,
        input_schema: schemaOf(meta, method, builtin),
        // A browser-only method on a host with no workers runs in a page (as kernel/tool.js pluginTool).
        where: method.requiresWebWorker === true && typeof Worker !== "function" ? "host" : method.where,
        risk: method.risk,
        ...(method.needs?.length ? { needs: [...method.needs] } : {}),
        scoped: method.scoped === true,
        ...(method.upfront === true ? { upfront: true } : {}),
        ...(typeof method.group === "string" ? { group: method.group } : {}),
        ...(typeof method.groupCovers === "string" ? { groupCovers: method.groupCovers } : {}),
        target: method.kind === "create" ? "none" : { fields: ["url"], fallback: "subject" },
        supportedDatatypes: [...meta.supportedDatatypes],
        interface: Object.freeze({ id: meta.id, name: meta.name ?? meta.id, purpose: meta.description, method: method.name, kind: method.kind, pin: meta.pin ? Object.freeze({ method: meta.pin.method, args: { ...(meta.pin.args ?? {}) } }) : null }),
        present: presentOf(method),
        // As registered now, for a caller that admitted this tool by what it
        // declared (kernel/scope.js admitted).
        ...(current
          ? {
              current: async () => {
                const now = await current()
                return { ...(now?.methods?.[method.name] ?? {}), module: now?.module ?? null }
              },
            }
          : {}),
        execute: call,
        summarize: builtin?.summarize?.[method.name] ?? null,
        source: meta.importUrl ?? null,
      }
    })
}
