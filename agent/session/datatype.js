import { initSession } from "./schema.js"
import { sessionTitle } from "./title.js"

/**
 * The agent session datatype.
 *
 * A session is an ordinary Patchwork document, which is the whole point: it
 * syncs, it has history, it can be shared, forked, and opened in more than one
 * view at once. The sidebar panel and the full-window tool are two views of
 * this one document.
 */
export const AgentSessionDatatype = {
  init(doc) {
    initSession(doc)
  },

  /**
   * What the agent called this work, else what was first asked of it. A new
   * session's title is null, not a placeholder, so that this fallback is
   * reached and the sessions in a list are not all called the same thing.
   */
  getTitle(doc) {
    return sessionTitle(doc) ?? "Agent"
  },

  setTitle(doc, title) {
    doc.title = title
  },

  /**
   * The session as a source another document can quote (`asSource(doc,
   * "txt")`, the register's way of reading one): the words people said in it,
   * one message to a paragraph — never the agent's replies, tools' results or
   * the harness's notes, so a quote checked against it is something a person
   * said. Other formats: none.
   */
  asSource(doc, ext) {
    if (ext !== "txt") return null
    return personText(doc)
  },

  markCopy(doc) {
    delete doc.folderUrl
    delete doc.pendingFiles
    delete doc.folderNeedsLink
    delete doc.filingError
    doc.title = `Copy of ${this.getTitle(doc)}`
    // A copied session must not inherit the burst mark: the run named in it
    // works on the original. Its marks are debris for the copy's first burst.
    if (doc.burst != null) doc.burst = null
  },
}

/**
 * What people said in a session: each user turn's text blocks, a paragraph
 * each. Events ride in user turns but are not a person speaking; and in a
 * workflow step or a delegate the user turns are another session's words,
 * so nothing there is a person's.
 */
export function personText(doc) {
  if (doc?.delegation || doc?.workflow?.planUrl) return ""
  const said = []
  for (const turn of doc?.turns ?? []) {
    if (turn.role !== "user") continue
    const text = (turn.blocks ?? []).filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join("\n").trim()
    if (text) said.push(text)
  }
  return said.join("\n\n")
}

export default AgentSessionDatatype
