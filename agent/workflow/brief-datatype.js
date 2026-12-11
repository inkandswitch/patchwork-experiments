import { initBrief, BRIEF_VERSION } from "./brief.js"

/**
 * The brief datatype (BRIEF.md): what a job is for, kept apart from the
 * conversation about it. Made by brief_create, or by hand; its view's
 * *Discuss* gives it a lead session.
 */
export const AgentBriefDatatype = {
  init(doc) {
    initBrief(doc, { title: null })
  },
  getTitle(doc) {
    return doc.title || "Brief"
  },
  setTitle(doc, title) {
    if (doc.schemaVersion === BRIEF_VERSION) doc.title = title
  },
  markCopy(doc) {
    doc.title = `Copy of ${this.getTitle(doc)}`
    // A copy is its own job: the lead session, plans and checks are the original's.
    doc.sessionUrl = null
    doc.plans = []
    doc.evaluations = {}
  },
}

export default AgentBriefDatatype
