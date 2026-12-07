/**
 * The assumptions datatype. The shape is documented in register.js.
 */

import { renderSource } from "./source.js"
import { ASSUMPTIONS, writeSet } from "./register.js"

const SOURCE_FORMATS = { py: "python", scad: "scad", json: "json" }

export const AssumptionsDatatype = {
  init(doc) {
    doc["@patchwork"] = { type: ASSUMPTIONS }
    doc.title = "Assumptions"
    doc.purpose = null
    doc.scope = null
    doc.entries = {}
    doc.scan = null
  },
  setFolder(doc, folder) {
    doc.scope = folder
  },
  getTitle(doc) {
    return doc.title || "Assumptions"
  },
  setTitle(doc, title) {
    doc.title = title
  },
  /**
   * The register as source another tool reads it as, by file extension:
   * "py", "scad" or "json" give its source (source.js: `id = value` with
   * id_min / id_max; JSON a flat id → value object), anything else null.
   * A notebook importing the register, or an OpenSCAD model, asks for this
   * through the datatype registry, so it always reads the register as it
   * is, not a pasted copy.
   *
   * `options.for`: the URL of the document asking. What a run of that
   * document writes in the register is left out (writeSet: its own results,
   * and every formula and check computed from them). So a model that imports
   * the register whole never reads its own writes: its read set and write
   * set can't meet, and its results going into the register can't change
   * what it read. In OpenSCAD it also keeps an included `id = value` from
   * taking the place of the model's own assignment and leaving it undef.
   */
  asSource(doc, ext, options = {}) {
    const format = SOURCE_FORMATS[String(ext ?? "").replace(/^\./, "").toLowerCase()]
    if (!format) return null
    const writes = options?.for ? writeSet(doc?.entries ?? {}, [options.for]) : new Set()
    const entries = Object.fromEntries(Object.entries(doc?.entries ?? {}).filter(([id]) => !writes.has(id)))
    return renderSource(entries, { format, title: doc?.title ?? "" })
  },
}

export default AssumptionsDatatype
