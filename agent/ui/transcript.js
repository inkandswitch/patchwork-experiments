/**
 * Rendering the transcript.
 *
 * Built with DOM calls rather than innerHTML: every string here is model
 * output, tool output, or something a person typed, and none of it should ever
 * be parsed as markup. Prose goes through the markdown renderer, which keeps
 * that rule — see ui/markdown.js.
 *
 * The narrow column drives the decisions — a tool call is one line until you
 * open it, reasoning is a duration until you open it, and only prose,
 * pictures and approvals get full width.
 */

import { formatCost } from "../session/usage.js"
import { CALL } from "../session/schema.js"
import { questionOptions } from "../session/calls.js"
import { STOP, stoppedFromOutside } from "../session/status.js"
import { isInterruptedResult } from "../session/recovery.js"
import { renderMarkdown } from "./markdown.js"
import { describeCall } from "./calls.js"
import { renderCallBody } from "./bodies.js"
import { approvalOf, drawApproval } from "./approval.js"
import { scrollKeeperFor } from "./scroll.js"

const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

/**
 * Map every result to the call it answers, so results render inside calls.
 * Where a call has two, the one the model is sent (session/request.js): a
 * real result over a placeholder, and otherwise the first.
 */
function indexResults(doc) {
  const byCallId = new Map()
  for (const turn of doc.turns ?? []) {
    for (const block of turn.blocks ?? []) {
      if (block.type !== "result") continue
      const held = byCallId.get(block.callId)
      if (!held || (isInterruptedResult(held) && !isInterruptedResult(block))) byCallId.set(block.callId, block)
    }
  }
  return byCallId
}

/**
 * The one-line description of a call.
 *
 * The table of per-tool verbs and details lives in ui/calls.js, which is pure
 * and has an entry for every tool. Kept as an export here because it is what
 * the tests and probes reach for.
 */
export function callSummary(block, result, subject = null) {
  return describeCall(block, result, { subject })
}

function renderCall(block, result, state, handlers, stopped = false) {
  const details = el("details", "agent-call")
  // Cleared to run, and the session stopped before it ran: it will not run
  // unless asked again (the message that ends the stop closes it,
  // session/recovery.js speak).
  const notRun = stopped && block.status === CALL.approved && !result
  // A refusal is a decision, not a failure: `denied` keeps its own styling even
  // though its result is recorded as an error for the model's benefit. A call
  // with a result is styled by the result shown, which is what it did: one
  // that ran across a Stop and a message keeps the abandon in its status, and
  // its real result says it did it.
  details.dataset.status = block.status === CALL.denied ? CALL.denied : result ? (result.isError ? "error" : CALL.done) : notRun ? "not-run" : block.status
  details.open = state.open.has(block.id) || !!result?.isError

  details.addEventListener("toggle", () => {
    if (details.open) state.open.add(block.id)
    else state.open.delete(block.id)
  })

  const { verb, detail, note } = callSummary(block, result, state.subject)
  const summary = el("summary")
  summary.append(el("span", "agent-call-verb", verb))
  if (detail) summary.append(el("span", "agent-call-detail", detail))
  if (note) summary.append(el("span", "agent-call-detail", note))
  if (notRun) summary.append(el("span", "agent-call-detail agent-not-run", "Not run: stopped"))
  details.append(summary)

  details.append(renderCallBody(block, result))

  // Everything below lives OUTSIDE the <details>, because a collapsed call
  // hides it. That was a real bug for approvals: the card asking permission
  // rendered inside the disclosure, so the session looked stuck with no way to
  // unstick it — visible to a querySelector, invisible to a person. A picture
  // is the same argument in a smaller way; a screenshot the agent took to check
  // its work is the thing you most want to see without clicking.
  const attachments = []
  if (block.status === CALL.pending) attachments.push(renderApproval(block, handlers))
  if (block.status === CALL.asking) attachments.push(renderQuestion(block, handlers))
  if (result?.image) attachments.push(renderImage(result.image, state, block.id))
  // What the call made or opened, live in the transcript when the host can
  // show it — a document in its tool, a package running, the agent's own
  // mount — and a chip that opens it elsewhere when it cannot.
  const view = handlers.view?.(block, result) ?? null
  if (view) attachments.push(view)
  else if (result?.doc) attachments.push(renderDocLink(result.doc, handlers))
  if (!attachments.length) return details

  const wrapper = el("div", "agent-call-group")
  wrapper.append(details, ...attachments)
  return wrapper
}

/**
 * A captured image, shown in the log rather than described in it.
 *
 * Small by default so a long session stays readable, and clicking it toggles
 * full width — the state lives in the same open-set as the disclosure
 * triangles, so a re-render does not close what you just opened.
 */
function renderImage(image_, state, callId = null) {
  // Stored frozen (see resultBlock), so this is an ImmutableString off the
  // document and a plain string from a test or a fresh call.
  const dataUrl = String(image_ ?? "")
  const key = `image:${dataUrl.length}:${dataUrl.slice(-24)}`
  // The same picture from the same call, drawn last time: reused, so it is
  // already decoded and the transcript does not shrink and grow around it.
  // By call as well as content: one node can only stand in one place. (Its
  // click handler reads `state.open`, the one set every render shares.)
  const cacheKey = callId ? `${callId}|${key}` : null
  if (cacheKey) state.shotsUsed?.add(cacheKey)
  const held = cacheKey ? state.shots?.get(cacheKey) : null
  if (held) return held
  const figure = el("figure", "agent-shot")
  if (cacheKey) state.shots?.set(cacheKey, figure)
  figure.dataset.size = state.open.has(key) ? "large" : "small"

  const viewport = el("div", "agent-shot-viewport")
  const image = el("img")
  const caption = el("figcaption")
  const updateCaption = () => {
    if (figure.dataset.size === "large") caption.textContent = "click to shrink"
    else caption.textContent = figure.dataset.tall ? "the top of it · click to see all of it" : "click to enlarge"
  }
  image.addEventListener("load", () => {
    // At the panel's width, taller than the preview's height cap (styles.css)
    // lets it be: only its top shows.
    const width = image.clientWidth || figure.clientWidth || image.naturalWidth
    const cap = parseFloat(globalThis.getComputedStyle?.(image).maxHeight) || 352
    if (image.naturalWidth && (image.naturalHeight / image.naturalWidth) * width > cap) figure.dataset.tall = "yes"
    updateCaption()
  }, { once: true })
  image.alt = "what the agent captured"
  image.loading = "lazy"
  image.src = dataUrl
  viewport.append(image)
  figure.append(viewport, caption)
  updateCaption()

  figure.addEventListener("click", () => {
    const large = figure.dataset.size === "large"
    figure.dataset.size = large ? "small" : "large"
    updateCaption()
    if (large) state.open.delete(key)
    else state.open.add(key)
  })
  return figure
}

/** A link to the document a tool put its content in. */
function renderDocLink(ref, handlers) {
  const link = el("a", "agent-doc-chip")
  // A package is the thing you install; it should not look like a text file.
  link.dataset.kind = ref.kind ?? "document"
  link.setAttribute("role", "link")
  link.tabIndex = 0
  link.append(el("span", "agent-doc-chip-name", ref.name ?? "document"))
  if (ref.bytes) link.append(el("span", "agent-doc-chip-size", `${Math.round(ref.bytes / 1000)} kB`))
  const open = (event) => {
    event.preventDefault()
    handlers.openDoc?.(ref.url)
  }
  link.addEventListener("click", open)
  link.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") open(event)
  })
  return link
}

/** The call's own card, asking in full (ui/approval.js). */
function renderApproval(block, handlers) {
  const card = el("div", "agent-approval")
  card.append(...drawApproval(approvalOf(block), (decision) => handlers.decide(block.id, decision)).nodes)
  return card
}

/**
 * A question the agent asked, with its answers as buttons.
 *
 * Buttons AND a text box, always: the options are the agent's guess at what the
 * answers are, and being forced to pick one of three wrong ones is worse than
 * being asked in prose. Typing beats clicking when neither fits.
 */
function renderQuestion(block, handlers) {
  const card = el("div", "agent-question")
  const input = block.input ?? {}

  const heading = el("div", "agent-question-title")
  heading.append(renderMarkdown(input.question ?? "", { className: "agent-md" }))
  card.append(heading)

  if (input.context) {
    const context = el("div", "agent-question-context")
    context.append(renderMarkdown(input.context, { className: "agent-md" }))
    card.append(context)
  }

  const send = (text) => {
    const answer = String(text ?? "").trim()
    if (answer) handlers.answer?.(block.id, answer)
  }

  const options = questionOptions(block)
  if (options.length) {
    const row = el("div", "agent-question-options")
    for (const option of options) {
      const button = el("button", null, option.label)
      if (option.detail) button.title = option.detail
      button.addEventListener("click", (event) => {
        event.preventDefault()
        send(option.label)
      })
      row.append(button)
    }
    card.append(row)
  }

  const other = el("div", "agent-question-other")
  const field = document.createElement("input")
  field.type = "text"
  field.placeholder = options.length ? "or say something else…" : "your answer…"
  const submit = el("button", null, "Answer")
  submit.dataset.variant = "primary"

  const fromField = (event) => {
    event.preventDefault()
    send(field.value)
    field.value = ""
  }
  submit.addEventListener("click", fromField)
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter") fromField(event)
  })

  other.append(field, submit)
  card.append(other)
  return card
}

function renderReasoning(block, state) {
  const details = el("details", "agent-reasoning")
  details.open = state.open.has(block.id)
  details.addEventListener("toggle", () => {
    if (details.open) state.open.add(block.id)
    else state.open.delete(block.id)
  })

  const words = String(block.text ?? "").trim().split(/\s+/).filter(Boolean).length
  details.append(el("summary", null, `thought for ${words} word${words === 1 ? "" : "s"}`))
  const body = el("div", "agent-reasoning-body")
  body.append(prose(block.text ?? ""))
  details.append(body)
  return details
}

/** Model and human prose, rendered as markdown inside a text container. */
/**
 * Where the person was when they spoke: one muted line naming the focused
 * document, with the rest of what was open in its tooltip. The model gets the
 * full note (session/blocks.js `describeContext`); a person only needs the gist.
 */
function renderContext(block) {
  const focused = block.focused
  if (!focused && !block.open?.length) return null
  const text = focused ? `on ${focused.title ?? "untitled"}` : `${block.open.length} open`
  const chip = el("div", "agent-context", text)
  const open = (block.open ?? []).map((v) => v.title ?? v.url)
  chip.title = open.length ? `Also open: ${open.join(", ")}` : ""
  return chip
}

/**
 * Something attached to a person's message: a link to the document, with
 * the image when it is one. Opens like any document link (data-doc-url).
 */
function renderAttachment(block) {
  const chip = el("span", "agent-attachment-chip agent-doc-link")
  chip.dataset.docUrl = block.url
  chip.setAttribute("role", "link")
  chip.tabIndex = 0
  if (block.image) {
    const thumb = el("img", "agent-attachment-thumb")
    thumb.src = String(block.image)
    thumb.alt = block.name ?? "attached image"
    chip.append(thumb)
  }
  chip.append(el("span", "agent-attachment-name", block.name ?? "document"))
  chip.title = [block.docType, block.mimeType].filter(Boolean).join(" · ")
  return chip
}

function prose(text) {
  const node = el("div", "agent-text")
  node.append(renderMarkdown(text))
  return node
}

const number = (value) => value.toLocaleString("en")
const percent = (part, total) => total ? `${Math.round(100 * part / total)}%` : "—"

function renderUsage(doc, state) {
  const usage = doc.usage
  const details = el("details", "agent-usage")
  const share = percent(usage.in, usage.in + usage.out)
  const requests = `${number(usage.turns)} request${usage.turns === 1 ? "" : "s"}`
  details.append(el("summary", null, `Usage · ${requests} · ${share} input`))
  const body = el("div")
  details.append(body)
  const populate = () => {
    if (body.childElementCount) return
    body.append(el("p", null, `${number(usage.in)} input tokens · ${number(usage.out)} output tokens`))
    const cache = Number.isFinite(usage.cached) ? `${number(usage.cached)} cached input tokens recorded` : "Cached input unrecorded"
    const coverage = usage.cacheReports ? ` (reported on ${usage.cacheReports} of ${requests})` : ""
    const cost = formatCost(usage)
    body.append(el("p", null, cache + coverage + (cost ? ` · Recorded cost ${cost}` : "")))
    if (doc.config?.providerId === "chatgpt") body.append(el("p", null, "ChatGPT plan quota charged is unavailable."))
    if (usage.analysis) body.append(el("p", "agent-usage-analysis", String(usage.analysis)))
    const receipts = doc.turns.filter(t => t.role === "assistant" && t.usage).map(t => t.usage)
    if (!receipts.length) return
    const table = el("table")
    table.append(el("caption", null, "Recorded replies, in order"))
    const row = (group, tag, cells) => {
      const tr = el("tr")
      group.append(tr)
      for (const cell of cells) tr.append(el(tag, null, cell))
    }
    const head = el("thead")
    const tbody = el("tbody")
    table.append(head, tbody)
    row(head, "th", ["Input", "Cached", "Output", "Tools offered", "Repeated text", "Cost"])
    let repeated = 0
    let results = 0
    let compared = 0
    for (const r of receipts) {
      const text = r.text
      const comparable = Number.isFinite(text?.repeated)
      if (comparable) {
        compared += text.chars
        repeated += text.repeated
        results += text.repeatedResults
      }
      row(tbody, "td", [number(r.in), Number.isFinite(r.cached) ? number(r.cached) : "—", number(r.out),
        r.tools ?? "—", comparable ? percent(text.repeated, text.chars) : "—", formatCost(r) ?? "—"])
    }
    if (compared) {
      body.append(el("p", null, `${percent(repeated, compared)} of visible text repeated across comparable requests (${number(repeated)} characters, including ${number(results)} in tool results).`))
    }
    body.append(table, el("p", null, "Repeated text counts matching messages, call arguments and results from the preceding request in the same run. It excludes schemas, media and provider-only data. A dash means unavailable."))
  }
  details.open = state.open.has("usage")
  if (details.open) populate()
  details.addEventListener("toggle", () => {
    if (!details.parentNode) return
    if (details.open) {
      state.open.add("usage")
      populate()
    } else state.open.delete("usage")
  })
  return details
}

/**
 * Render the whole transcript into `container`.
 *
 * Where the person is reading is kept (ui/scroll.js): at the end it follows
 * the stream down, anywhere else what was at the top of the panel stays put —
 * across this rebuild, and as pictures and views settle afterwards. Every
 * top-level node carries a data-key for that: `t<index>` for a turn.
 * Pictures already decoded are reused, not rebuilt, so they keep their height.
 */
export function renderTranscript(container, doc, state, handlers) {
  const keeper = scrollKeeperFor(container)
  keeper.before()
  const shots = shotsFor(container)
  state = { ...state, shots, shotsUsed: new Set() }

  container.replaceChildren()
  try {
    drawTurns(container, doc, state, handlers)
  } finally {
    for (const key of shots.keys()) if (!state.shotsUsed.has(key)) shots.delete(key)
    keeper.after()
  }
}

const shotCaches = new WeakMap()
function shotsFor(container) {
  let shots = shotCaches.get(container)
  if (!shots) shotCaches.set(container, (shots = new Map()))
  return shots
}

function drawTurns(container, doc, state, handlers) {
  const results = indexResults(doc)
  const turns = doc.turns ?? []
  const stopped = stoppedFromOutside(doc)

  if (!turns.length) {
    container.append(
      el(
        "div",
        "agent-empty",
        doc.subject
          ? "Ask for a change to this document, or a question about it."
          : "Ask about what you have open, or anything in your workspace."
      )
    )
    return
  }

  for (const [index, turn] of turns.entries()) {
    if (turn.role === "tool") continue // results render inside their call
    const put = (node) => {
      node.dataset.key = `t${index}`
      container.append(node)
    }

    // News a tool delivered (kernel/events.js). It rides in a user turn, but nobody
    // said it, so it must not look as if anybody did.
    if (turn.role === "user" && turn.blocks?.length && turn.blocks.every((b) => b.type === "event")) {
      const node = el("div", "agent-turn")
      node.dataset.role = "event"
      for (const block of turn.blocks) {
        const head = `${block.source}${block.label ? ` · ${block.label}` : ""}${block.count > 1 ? ` (${block.count} changes)` : ""}`
        node.append(el("div", "agent-author", `Woken by ${head}`))
        node.append(prose(block.text ?? ""))
      }
      put(node)
      continue
    }

    // The harness speaking (session/blocks.js noticeBlock): whichever role its
    // turn rides in, nobody said it, so it looks like neither.
    if (turn.blocks?.length && turn.blocks.every((b) => b.type === "notice")) {
      // Stops pressed at once on two copies each write a notice: shown as one.
      const shown = container.lastElementChild
      if (turn.blocks.every((b) => b.kind === STOP.stopped) && shown?.dataset.role === "notice" && shown.dataset.kind === STOP.stopped) continue
      const node = el("div", "agent-turn")
      node.dataset.role = "notice"
      // Who, when a person did it: a Stop records who pressed it.
      const author = turn.author ? state.names?.get(turn.author) : null
      if (author) node.append(el("div", "agent-author", author))
      for (const block of turn.blocks) {
        node.dataset.kind = block.kind
        node.append(prose(turn.role === "assistant" ? `⚠ ${block.text ?? ""}` : (block.text ?? "")))
      }
      put(node)
      continue
    }

    if (turn.role === "user") {
      const node = el("div", "agent-turn")
      node.dataset.role = "user"
      const author = state.names.get(turn.author)
      if (author) node.append(el("div", "agent-author", author))
      for (const block of turn.blocks ?? []) {
        if (block.type === "text") node.append(prose(block.text ?? ""))
        else if (block.type === "attachment") node.append(renderAttachment(block))
        else if (block.type === "context") {
          const chip = renderContext(block)
          if (chip) node.append(chip)
        }
      }
      put(node)
      continue
    }

    const node = el("div", "agent-turn")
    node.dataset.role = turn.role
    node.className = "agent-turn flow"

    for (const block of turn.blocks ?? []) {
      if (block.type === "text") {
        if (block.text) node.append(prose(block.text))
      } else if (block.type === "reasoning") {
        if (block.text) node.append(renderReasoning(block, state))
      } else if (block.type === "call") {
        node.append(renderCall(block, results.get(block.id), state, handlers, stopped))
      }
    }

    if (node.childElementCount) put(node)
  }

  if (doc.usage?.turns) {
    const usage = renderUsage(doc, state)
    usage.dataset.key = "usage"
    container.append(usage)
  }

  // What waits on the person at the end of the conversation — a spent budget,
  // the session's or its workflow's — answered right here, as a permission is.
  for (const [index, node] of (handlers?.inline?.() ?? []).entries()) {
    node.dataset.key = `inline${index}`
    container.append(node)
  }
}
