/**
 * The host's datatype registry, late-bound, for one thing: a kept source's
 * text as its own datatype gives it (`asSource(doc, "txt")`). An agent
 * session's datatype gives the person's words there, so a requirement can
 * quote what the person said and the quote is checked like any other.
 *
 * The registry comes through Patchwork's importmap, which exists in a page
 * and nowhere else. The specifier is a variable with @vite-ignore so vitest
 * and bundlers leave it alone; where it can't be imported (tests, a worker
 * without the importmap) every lookup is null and callers fall back to
 * reading the document's fields (where.js sourceText). Tests inject a loader.
 */

const SPECIFIER = "@inkandswitch/patchwork-plugins"

let injected = null
let pending = null
let given = null

/**
 * A host's datatype registry handed in through a method's context
 * (`ctx.datatypes`, as the agent gives it in a worker, where the importmap
 * is not): used when the importmap cannot be.
 */
export function adoptRegistry(registry) {
  if (registry && typeof registry.load === "function") given = registry
}

/** Tests: look datatypes up with `load(type) → implementation | null`; null goes back to the host's registry. */
export function setDatatypeLoader(load) {
  injected = load
}

/** A datatype's implementation by id, or null when there is no registry or no such datatype. */
export async function loadDatatype(type) {
  if (!type) return null
  try {
    if (injected) return (await injected(type)) ?? null
    pending ??= import(/* @vite-ignore */ SPECIFIER).then((m) => (typeof m?.getRegistry === "function" ? m.getRegistry : null)).catch(() => null)
    const getRegistry = await pending
    const registry = getRegistry ? getRegistry("patchwork:datatype") : given
    if (!registry) return null
    const loaded = await registry.load(type)
    return loaded?.module ?? null
  } catch {
    return null
  }
}

/** A document's text as its datatype gives it (`asSource(doc, "txt")`), or null when it gives none. */
export async function datatypeText(doc) {
  const type = doc?.["@patchwork"]?.type
  if (typeof type !== "string" || !type) return null
  const impl = await loadDatatype(type)
  if (typeof impl?.asSource !== "function") return null
  try {
    const text = impl.asSource(doc, "txt")
    return typeof text === "string" ? text : null
  } catch {
    return null
  }
}
