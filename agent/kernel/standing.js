/**
 * The subject's standing view, in the transcript (SESSION.md, *The subject's
 * standing view*).
 *
 * A datatype's interface may declare `pin: { method, args }`: a read that
 * says, in a few kilobytes, what a document of its kind stands for — for the
 * register, the job's purpose, requirements, decisions and questions. A
 * session about such a document is shown it, so it works against what was
 * agreed rather than the last thing said, and sees what a person changed.
 *
 * Shown in the transcript, never the system prompt: the view changes as the
 * job does, and a system prompt that changes throws away the prompt cache for
 * the whole conversation. So, before a request the loop is making anyway, if
 * the view differs from the one last shown, it is shown as an event in a user
 * turn — the whole of it the first time (or for a new subject), after that
 * only its lines removed and added. The whole text rides on the block
 * (`standing.full`) to diff the next one against; only `text` is sent.
 * Nothing here makes work: it is shown only when a request is due.
 *
 * Never to a research step: its prompt may hold nothing of the person's.
 */

import { makeTurn, eventBlock } from "../session/blocks.js"
import { interfaceToolsFor } from "../interfaces/discovery.js"
import { typeOf } from "../interfaces/tools.js"
import { summaryWindow } from "../session/request.js"

export const STANDING = "standing"

/** At most this much of a view is shown; a datatype's view should be far shorter. */
export const MAX_STANDING = 8000

const bare = (url) => String(url ?? "").split("#")[0]

/**
 * The view last shown in `doc` that the model still has: `{ url, full }`, or
 * null. Turns a summary stands in for are not sent, so a view shown before it
 * counts as never shown, and the whole view is shown again.
 */
export function lastShown(doc) {
  const turns = (doc?.turns ?? []).filter((turn) => !turn.streaming)
  const { startIndex } = summaryWindow(turns)
  for (let i = turns.length - 1; i >= startIndex; i--) {
    const blocks = turns[i].blocks ?? []
    for (let j = blocks.length - 1; j >= 0; j--) {
      const b = blocks[j]
      if (b.type === "event" && b.source === STANDING && b.standing) return { url: String(b.standing.url ?? ""), full: String(b.standing.full ?? "") }
    }
  }
  return null
}

/**
 * The lines of `before` not in `after` and of `after` not in `before`, each
 * in its own order, by a longest common subsequence: a line that only moved
 * past others is not reported. Pure.
 */
export function lineDiff(before, after) {
  const a = String(before ?? "").split("\n")
  const b = String(after ?? "").split("\n")
  const n = a.length
  const m = b.length
  const lcs = Array.from({ length: n + 1 }, () => new Int32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  const removed = []
  const added = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) removed.push(a[i++])
    else added.push(b[j++])
  }
  while (i < n) removed.push(a[i++])
  while (j < m) added.push(b[j++])
  return { removed: removed.filter((l) => l.trim()), added: added.filter((l) => l.trim()) }
}

/**
 * What to show, given the view last shown and the view now (`{ url, title,
 * text }` or null): `{ text, full }`, or null when there is nothing new. Pure.
 */
export function standingNews(last, now) {
  if (!now?.text) return null
  const full = String(now.text).slice(0, MAX_STANDING)
  if (!last || bare(last.url) !== bare(now.url)) {
    return { full, text: `This session is about ${now.title} (${bare(now.url)}). What it stands for now — you are shown what changes in it, whoever changes it:\n\n${full}` }
  }
  if (last.full === full) return null
  const { removed, added } = lineDiff(last.full, full)
  if (!removed.length && !added.length) return null
  return { full, text: [`${now.title} changed since you were last shown it:`, ...removed.map((l) => `- ${l}`), ...added.map((l) => `+ ${l}`)].join("\n") }
}

/** The subject's standing view now, read through its interface's pin, or null. */
export async function readStanding(doc, { toolset, ctx, waitMs = 5000 }) {
  const url = doc?.subject
  if (!url || doc?.scope || !ctx?.repo) return null
  let timer
  const handle = await Promise.race([Promise.resolve(ctx.repo.find(url)).catch(() => null), new Promise((r) => (timer = setTimeout(() => r(null), waitMs)))]).finally(() => clearTimeout(timer))
  const subject = handle?.doc?.()
  if (!subject) return null
  const tools = interfaceToolsFor(toolset, typeOf(subject))
  const pin = tools[0]?.interface?.pin
  const tool = pin ? tools.find((t) => t.interface.method === pin.method) : null
  if (!tool) return null
  const out = await tool.execute({ url, ...(pin.args ?? {}) }, ctx)
  const text = typeof out === "string" ? out : out?.text
  if (typeof text !== "string" || !text.trim()) return null
  return { url: bare(url), title: subject.title || subject.name || typeOf(subject) || "its document", text }
}

/** Does a document of `type` have a standing view here: its interface pins one? */
export const pins = (toolset, type) => !!interfaceToolsFor(toolset, type)[0]?.interface?.pin

/** Show the subject's standing view if it changed since last shown; whether it did. A view that cannot be read is skipped. */
export async function showStanding(store, { toolset, ctx }) {
  let now = null
  try {
    now = await readStanding(store.doc(), { toolset, ctx })
  } catch {
    return false
  }
  const news = standingNews(lastShown(store.doc()), now)
  if (!news) return false
  return !!store.change((d) => {
    if (!d.turns) d.turns = []
    d.turns.push(makeTurn("user", [eventBlock(STANDING, news.text, { label: now.title, standing: { url: now.url, full: news.full } })]))
  })
}
