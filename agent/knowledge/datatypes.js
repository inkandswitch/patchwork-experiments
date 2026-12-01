/**
 * The document types installed here, named in the system prompt.
 *
 * A model can only search for words it already has. Asked to design a
 * greenhouse, one searched the datatypes for `drawing|svg|cad|sketch|
 * markdown|…` and never learned that a notebook to compute in or an
 * assumptions register was installed: nothing had told it they existed.
 * So every listed datatype is named up front, in its own words — its `name`,
 * and its `description` when its package gives one — and a model picks from
 * what is there instead of guessing at it. A type's actions come with it
 * once it is chosen (doc_create, doc_read), so the types are the list.
 *
 * Unlisted types are left out: they are a package's own machinery (drafts,
 * settings, a run's record), not something a person makes. Sorted by id, so
 * the prompt changes only when a package is installed or removed and the
 * prompt cache holds.
 */

import { hostImport } from "../host/import.js"

/** At most this many lines; past it, the rest are counted and found with registry_list. */
export const MAX_TYPES = 200
const MAX_DESCRIPTION = 200

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim()
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text)

/** The section's text for these registry entries, or null when none is listed. Pure. */
export function datatypesText(entries) {
  const listed = (entries ?? [])
    .filter((d) => d && typeof d.id === "string" && d.id && !d.unlisted)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  if (!listed.length) return null
  const lines = listed.slice(0, MAX_TYPES).map((d) => {
    const name = oneLine(d.name)
    const description = clip(oneLine(typeof d.description === "string" ? d.description : ""), MAX_DESCRIPTION)
    return `- ${d.id}${name && name !== d.id ? ` (${name})` : ""}${description ? `: ${description}` : ""}`
  })
  const more = listed.length - lines.length
  return [
    "Document types installed here. Choose the one that fits the work (doc_create with its datatype); its actions come with it:",
    ...lines,
    ...(more > 0 ? [`… and ${more} more: registry_list with type 'patchwork:datatype' lists them.`] : []),
  ].join("\n")
}

/** The prompt section: this realm's registry of datatypes, as datatypesText says it. */
export async function datatypesSection() {
  const { getRegistry } = await hostImport("plugins")
  return datatypesText(getRegistry("patchwork:datatype")?.all?.() ?? [])
}
