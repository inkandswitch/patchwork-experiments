/**
 * The request a provider is sent: a session's transcript in provider-neutral
 * form, with old results tapered and images and files limited.
 */

import { describeContext, describeEvent, describeNotice, readCarry } from "./blocks.js"
import { isInterruptedResult } from "./recovery.js"

/**
 * How many screenshots to carry in a request.
 *
 * Images are expensive on every subsequent turn, not just the one that took
 * them, so only the most recent few travel. Older ones keep their text and lose
 * the picture, with a note saying so — the agent can always take another.
 */
export const MAX_IMAGES_IN_REQUEST = 2

/**
 * Which large tool results still travel in full, and which go as a one-line
 * stand-in (taperedResult).
 *
 * A transcript is almost all tool results, and every one is re-sent on every
 * turn: nearly all of a long session's weight. So old large results are
 * shortened. But how they are shortened matters as much as how much:
 *
 *   - Keeping only a small window of the newest results is too little. A few
 *     file reads fill it, so an agent working across a handful of files loses
 *     each one a few turns after reading it, recalls it, loses the recall,
 *     and reads the same files over and over.
 *   - A line between kept and shortened that moves on every turn changes the
 *     request in the middle on every turn. A provider reusing the previous
 *     prefix can only reuse the part before the first change.
 *
 * So results are now shortened in batches. Large results stay whole until they
 * pass HIGH characters in all; then the oldest are shortened, in one go, until
 * what stays whole is under LOW. Between batches nothing earlier in the
 * request changes. The decision is a fold over the results in order, so it
 * depends on nothing but the transcript, and a result once shortened stays
 * shortened (each prefix's choice is contained in the next one's).
 *
 * A small result always travels whole, and so does a pinned one (a result the
 * agent asked to have back).
 */
export const TAPER_ABOVE = 2000

export const RESULTS_HIGH = 160_000

export const RESULTS_LOW = 80_000

/** How much pinned text travels in full at most; past it, the oldest pins are let go. */
const PIN_BUDGET = 60_000

/**
 * Pin a result so it travels in full, inside a change. Pins are numbered in
 * order, and when what is pinned passes PIN_BUDGET the oldest are released —
 * so asking for things back never grows a conversation without bound.
 * Returns { pinned, released: [result ids] }.
 */
export function pinResult(doc, resultId, { budget = PIN_BUDGET } = {}) {
  const results = (doc.turns ?? []).flatMap((t) => (t.blocks ?? []).filter((b) => b.type === "result"))
  const target = results.find((b) => b.id === resultId)
  if (!target) return { pinned: false, released: [] }
  doc.pinSeq = (doc.pinSeq ?? 0) + 1
  target.pinned = doc.pinSeq
  const pins = results.filter((b) => b.pinned).sort((a, b) => a.pinned - b.pinned)
  let total = pins.reduce((sum, b) => sum + String(b.output ?? "").length, 0)
  const released = []
  for (const pin of pins) {
    if (total <= budget || pin === target) break
    delete pin.pinned
    total -= String(pin.output ?? "").length
    released.push(pin.id)
  }
  return { pinned: true, released }
}

export function resultsToKeepWhole(results, config = {}) {
  const taperAbove = config.taperAbove ?? TAPER_ABOVE
  const high = config.resultsHigh ?? RESULTS_HIGH
  const low = Math.min(config.resultsLow ?? RESULTS_LOW, high)
  const size = (block) => String(block.output ?? "").length

  const whole = [] // large results still whole, oldest first
  let wholeChars = 0
  const shortened = new Set()
  for (const block of results) {
    if (size(block) <= taperAbove || block.pinned) continue
    whole.push(block)
    wholeChars += size(block)
    if (wholeChars <= high) continue
    // A batch: down to LOW, but never the result just added — it is what the
    // agent asked for this turn.
    while (wholeChars > low && whole.length > 1) {
      const oldest = whole.shift()
      shortened.add(oldest.id)
      wholeChars -= size(oldest)
    }
  }

  const keep = new Set()
  for (const block of results) if (!shortened.has(block.id)) keep.add(block.id)
  return keep
}

/**
 * The stand-in for a result that is no longer carried in full.
 *
 * Has to say three things or it is worse than nothing: what the call was, that
 * this is an elision rather than the whole answer, and how to get the rest.
 */
export function taperedResult(block) {
  const size = String(block.output ?? "").length
  const what = block.summary || "an earlier tool result"
  // When the content is a kept source, reading it there is cheaper than
  // either route below, and its offsets are stable, so that comes first. Any
  // other document a call made is only pointed at.
  const url = block.doc?.url
  const saved = !url
    ? ""
    : block.doc.kind === "source"
      ? ` The content is kept at ${url}: read it with source_read {source:"${url}", offset:0}, or search it with find.`
      : ` It made ${url}.`
  // Two routes, and the difference between them matters: one is free and gives
  // exactly what this call said, the other does the work again and gives what
  // is true now.
  return (
    `[Not re-sent in full: ${what}. ${size} characters elided.${saved}` +
    ` Use session_recall with callId ${block.callId} for what it said,` +
    ` or make the call again for the current state.]`
  )
}

/**
 * What the model is told when a person refuses a call.
 *
 * A statement of fact, not an instruction. The policy — do not retry, say what
 * you wanted it for — belongs in the system prompt, where it is said once;
 * repeating it per denial per turn is what made the agent fixate on declining.
 */
export const DENIED_RESULT =
  "Declined by the user. Do not retry it. Carry on with everything that does not depend on it, and say in one line what you could not do."

/**
 * Mark the images a request would carry as refused by the provider, so no later
 * request carries them. The picture stays in the document — only the sending
 * stops; the agent can always take another.
 */
export function rejectSentImages(doc, { maxImages = MAX_IMAGES_IN_REQUEST } = {}) {
  const sent = []
  for (const turn of doc.turns ?? []) {
    for (const block of turn.blocks ?? []) {
      if ((block.type === "result" || block.type === "attachment") && block.image && !block.imageRejected) sent.push(block)
    }
  }
  for (const block of sent.slice(-maxImages)) block.imageRejected = true
}

/** The summary and transcript suffix still visible to the model. */
export function summaryWindow(turns) {
  for (let i = turns.length - 1; i >= 0; i--) {
    const summary = turns[i].blocks?.find((block) => block.type === "summary")
    if (!summary) continue
    const end = turns.findIndex((turn) => turn.id === summary.upToTurnId)
    return { startIndex: end >= 0 ? end + 1 : i + 1, summaryText: summary.text }
  }
  return { startIndex: 0, summaryText: null }
}

/**
 * Build the provider-neutral request from the session.
 *
 * This is the one place the transcript becomes a model input, and it is
 * deliberately lossy in three ways:
 *
 *   - reasoning blocks are dropped. Replaying another model's chain of thought
 *     back at it is not portable, and this transcript is model-agnostic by
 *     decision — a session can change models halfway through. What a model's
 *     own provider kept of its thinking travels as the turn's `carry`, which
 *     only that provider reads, and only for the model that thought it.
 *   - a reply still marked as streaming is left out: it is half a reply, a
 *     run's under way or one a run left (session/recovery.js).
 *   - calls and results go only in pairs: a call with no result, a result
 *     whose call is not sent, and a call's second result are left out, since
 *     a provider refuses each of them.
 */
export function toRequest(doc, { system = "", maxImages = MAX_IMAGES_IN_REQUEST } = {}) {
  const messages = []
  const turns = (doc.turns ?? []).filter((turn) => !turn.streaming)
  const confined = doc.scope != null

  // Find which result blocks still get to carry their image, and which calls
  // have an answer at all.
  const withImages = []
  const results = []
  const sent = theResultOfEachCall(turns)
  for (const turn of turns) {
    for (const block of turn.blocks ?? []) {
      // What a person attached shares the images-in-a-request budget with
      // screenshots: the newest are sent, older ones only named.
      if (block.type === "attachment") {
        if (block.image && !block.imageRejected) withImages.push(block.id)
        continue
      }
      if (block.type !== "result" || sent.get(block.callId) !== block.id) continue
      results.push(block)
      if (block.image && !block.imageRejected) withImages.push(block.id)
    }
  }
  const keepImages = new Set(withImages.slice(-maxImages))
  // Files handed to the model (a PDF a tool read, or one attached): only the
  // newest goes with a request; each can be read again on demand.
  const withFiles = []
  for (const turn of turns) {
    for (const block of turn.blocks ?? []) {
      if (block.type === "result" && block.file?.url && sent.get(block.callId) === block.id) withFiles.push(block.id)
      if (block.type === "attachment" && isPdfAttachment(block)) withFiles.push(block.id)
    }
  }
  const keepFiles = new Set(withFiles.slice(-MAX_FILES_IN_REQUEST))
  const keepWhole = resultsToKeepWhole(results, doc.config ?? {})

  const { startIndex, summaryText } = summaryWindow(turns)

  if (summaryText) {
    messages.push({
      role: "user",
      content: [{ type: "text", text: `[Summary of the earlier conversation]\n${summaryText}` }],
    })
  }

  for (const turn of turns.slice(startIndex)) {
    const content = []

    for (const block of turn.blocks ?? []) {
      if (block.type === "text") {
        if (block.text) content.push({ type: "text", text: block.text })
      } else if (block.type === "context") {
        // What a person had open is the names and URLs of their documents. A
        // research step must never hold those (kernel/scope.js), and the view adds
        // this note on its own, unasked, so it is not sent to one.
        if (!confined) content.push({ type: "text", text: describeContext(block) })
      } else if (block.type === "event") {
        content.push({ type: "text", text: describeEvent(block) })
      } else if (block.type === "notice") {
        content.push({ type: "text", text: describeNotice(block, turn.role) })
      } else if (block.type === "attachment") {
        const what = [block.docType, block.mimeType].filter(Boolean).join(", ")
        const shown = block.image && keepImages.has(block.id)
        content.push({
          type: "text",
          text: `[Attached: ${block.name ?? "a document"}${what ? ` (${what})` : ""} — ${block.url}${block.image && !shown ? "; an image, not re-sent — doc_read it to look again" : ""}]`,
        })
        if (shown) content.push({ type: "image", image: String(block.image) })
        if (isPdfAttachment(block)) {
          if (keepFiles.has(block.id)) content.push({ type: "file", url: block.url, name: block.name ?? "document.pdf", mimeType: "application/pdf" })
          else content.push({ type: "text", text: "[That PDF is not re-sent: doc_read it to read it again.]" })
        }
      } else if (block.type === "call") {
        // A denial needs nothing here: it is the call's result, written when
        // the person said no (kernel/loop.js decide), and is sent as any other
        // outcome is — once, in order, attached to the call it belongs to.
        content.push({ type: "call", id: block.id, name: block.tool, input: block.input ?? {} })
      } else if (block.type === "result") {
        // One result per call, whatever the document holds (theResultOfEachCall).
        if (sent.get(block.callId) !== block.id) continue
        const part = {
          type: "result",
          callId: block.callId,
          // Plain strings from here on. This is the boundary with the
          // providers, and an ImmutableString is not a string to a `typeof`
          // check or to JSON.stringify.
          output: keepWhole.has(block.id) ? String(block.output ?? "") : taperedResult(block),
          isError: !!block.isError,
        }
        if (block.file?.url) {
          if (keepFiles.has(block.id)) part.file = { url: block.file.url, name: block.file.name ?? null, mimeType: block.file.mimeType ?? null }
          else part.output = `${part.output}\n[The file is not re-sent: read it again if you need it.]`
        }
        if (block.image) {
          if (keepImages.has(block.id)) part.image = String(block.image)
          else part.output = `${part.output}\n[screenshot from earlier, not re-sent — take another if you need to look again]`
        }
        content.push(part)
      }
      // reasoning: intentionally dropped, see above
    }

    if (!content.length) continue
    const carry = turn.role === "assistant" ? readCarry(turn) : null
    messages.push(carry ? { role: turn.role, content, carry } : { role: turn.role, content })
  }

  return { system, messages: resultsAfterTheirCalls(messages) }
}

/**
 * Each call's result straight after the message that made the call.
 *
 * A provider takes a call's result only next to it. The document keeps them
 * in the order they were written, and something can come between: a stop's
 * notice written while the call ran, its result landing after it
 * (session/recovery.js stopSession); a message that ended the stop after
 * that. Each result is moved up to follow its call, in the order the results
 * were written. Only pairs travel: a call with no result in the request, and
 * a result whose call is not in it (a call left out with its marked reply,
 * or one before a summary), are both left out. A transcript with nothing
 * between and nothing unpaired is sent as it was.
 */
function resultsAfterTheirCalls(messages) {
  const called = new Set(messages.flatMap((m) => m.content.filter((p) => p.type === "call").map((p) => p.id)))
  const results = messages.flatMap((m) => m.content.filter((p) => p.type === "result" && called.has(p.callId)))
  const answered = new Set(results.map((r) => r.callId))
  const unpaired = (p) => (p.type === "call" && !answered.has(p.id)) || (p.type === "result" && !called.has(p.callId))
  if (!results.length && !messages.some((m) => m.content.some(unpaired))) return messages
  const out = []
  for (const m of messages) {
    const rest = m.content.filter((p) => p.type !== "result" && !unpaired(p))
    if (rest.length) out.push(rest.length === m.content.length ? m : { ...m, content: rest })
    const ids = new Set(rest.filter((p) => p.type === "call").map((p) => p.id))
    const answers = results.filter((r) => ids.has(r.callId))
    if (answers.length) out.push({ role: "tool", content: answers })
  }
  return out
}

/**
 * The one result each call is answered with in a request.
 *
 * A provider refuses a call with two results, and a document can hold two:
 * a runner taking a session over closes a call it thinks was cut off, while
 * the runner it displaced finishes the call and writes what it found; a
 * message after a Stop closes a call "not run" that a runner which had not
 * heard the Stop is running; or two runners each record a result before
 * their writes meet. Both are writes to a shared document, so nothing can
 * stop them both landing. What is sent is decided here instead: a real result
 * over a placeholder (recovery.js isInterruptedResult), since it says what
 * actually happened, and otherwise the first.
 * Returns callId -> the id of its result block.
 */
function theResultOfEachCall(turns) {
  const chosen = new Map()
  for (const turn of turns ?? []) {
    for (const block of turn.blocks ?? []) {
      if (block.type !== "result") continue
      const held = chosen.get(block.callId)
      if (!held || (isInterruptedResult(held) && !isInterruptedResult(block))) chosen.set(block.callId, block)
    }
  }
  // By id: a document hands out a fresh object for a block on every read.
  return new Map([...chosen].map(([callId, block]) => [callId, block.id]))
}

/** How many files (PDFs) go with one request: the newest. */
const MAX_FILES_IN_REQUEST = 1

function isPdfAttachment(block) {
  return /application\/pdf/i.test(String(block.mimeType ?? "")) || /\.pdf$/i.test(String(block.name ?? ""))
}

/**
 * Estimate model input rather than transport bytes. Media costs are provisional
 * until the provider reports usage. Encrypted replay is opaque on the wire.
 */
export function estimateInput({ system = "", messages, tools = [] }) {
  let tokens = Math.ceil((system.length + JSON.stringify(tools).length) / 4)
  for (const { content } of messages) {
    tokens += 4
    for (const part of content) {
      const { image, file, data, ...text } = part
      tokens += Math.ceil(JSON.stringify(text).length / 4)
      if (image) tokens += 1024
      if (file || part.type === "file") tokens += 8192
    }
  }
  return tokens
}

export function estimateTokens(doc, system = "", tools = []) {
  return estimateInput({ ...toRequest(doc, { system }), tools })
}

/** Leave complete tool exchanges on one side of the summary boundary. */
export function compactionWindow(turns, keep) {
  const summary = turns.findLast((turn) => turn.blocks?.some((block) => block.type === "summary"))
  const prior = summary?.blocks.find((block) => block.type === "summary")
  const priorEnd = prior ? turns.findIndex((turn) => turn.id === prior.upToTurnId) : -1
  const first = prior && priorEnd < 0 ? turns.indexOf(summary) + 1 : priorEnd + 1
  let cut = turns.length - keep
  const resultTurns = new Map()
  for (const [index, turn] of turns.entries()) {
    for (const block of turn.blocks ?? []) {
      if (block.type === "result") resultTurns.set(block.callId, index)
    }
  }
  for (let index = cut - 1; index >= first; index--) {
    if (turns[index].blocks?.some((block) => block.type === "call" && resultTurns.get(block.id) >= cut)) cut = index
  }
  if (cut <= first) return null

  const prefix = turns.slice(0, cut)
  if (summary && !prefix.includes(summary)) prefix.push(summary)
  return { turns: prefix, upTo: turns[cut - 1] }
}
