/**
 * OpenRouter adapter.
 *
 * Chosen as the first real provider for three reasons: it serves permissive
 * CORS so the browser can call it directly with no proxy, it reaches Claude
 * along with everything else through one interface, and having a single
 * OpenAI-shaped adapter that fronts many models is the cheapest possible proof
 * that the transcript really is provider-neutral.
 *
 * The translation boundary lives here and nowhere else. Session documents never
 * contain an OpenAI-shaped message; `toOpenAIMessages` builds them on the way
 * out and `decodeStream` turns the wire format back into neutral events.
 *
 * A reasoning model's `reasoning_details` — its thinking, signed or encrypted
 * by its lab — are kept on the turn (`carry`) and sent back with it, exactly
 * as they came, to the same model. Without them every request starts the
 * model's thinking afresh: a session that thinks rather than writes decides
 * the same things again each turn, since nothing it decided is in what it is
 * sent.
 */

import { Interruption } from "../net/network.js"
import { dollars } from "../session/usage.js"
import { sseEvents, readBody, providerSays, watchdog, sleep, isRetryable, retryDelay, QUIET_MS } from "./http.js"

export { sseEvents, providerSays, QUIET_MS }

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions"

export const id = "openrouter"
export const name = "OpenRouter"

/**
 * Models worth offering in the picker. Any OpenRouter slug works.
 *
 * OpenRouter's `~…-latest` aliases follow each family's newest release, so a
 * session started on one does not go stale when the next model ships.
 */
export const SUGGESTED_MODELS = [
  { id: "~anthropic/claude-opus-latest", label: "Claude Opus (latest)" },
  { id: "~anthropic/claude-sonnet-latest", label: "Claude Sonnet (latest)" },
  { id: "~anthropic/claude-haiku-latest", label: "Claude Haiku (latest)" },
  { id: "~google/gemini-pro-latest", label: "Gemini Pro (latest)" },
]

/** Claude caches only when asked (see buildBody). */
export function isClaude(model) {
  return /(^|[~/])anthropic\/|claude/i.test(String(model ?? ""))
}

/**
 * Every effort level OpenRouter's gateway knows, highest first. A model whose
 * catalogue entry says `supported_efforts: null` accepts all of them.
 */
export const ALL_EFFORTS = ["max", "xhigh", "high", "medium", "low", "minimal", "none"]

/**
 * Which effort levels a model takes, from its catalogue `reasoning` entry.
 *
 * The catalogue distinguishes three cases, and they must not be merged: no
 * `supported_efforts` at all means the model has no effort setting; `null`
 * means any level goes; a list is the levels it takes. "none" turns reasoning
 * off, which a model that must reason rejects.
 */
export function effortsOf(reasoning) {
  if (!reasoning || typeof reasoning !== "object" || !("supported_efforts" in reasoning)) {
    return { efforts: [], defaultEffort: null }
  }
  let efforts = Array.isArray(reasoning.supported_efforts) ? [...reasoning.supported_efforts] : [...ALL_EFFORTS]
  if (reasoning.mandatory) efforts = efforts.filter((effort) => effort !== "none")
  return { efforts, defaultEffort: reasoning.default_effort ?? null }
}

// ---------------------------------------------------------------- outbound

/**
 * Neutral messages -> OpenAI chat messages.
 *
 * The shapes differ in a way worth naming: our transcript keeps a tool call and
 * its result as blocks inside turns, while OpenAI wants the call on an
 * assistant message and each result as its own `role: "tool"` message keyed by
 * id. So one neutral turn can fan out into several OpenAI messages.
 */
/**
 * What separates a turn's text parts when they become one message. They were
 * joined with nothing, so the workspace note's last URL ran straight into the
 * person's first word — `automerge:…2URokay, the board` — and the model, reading
 * base58, took `…2URo` for the address and edited the wrong document.
 */
export const PARTS = "\n\n"

/**
 * The reasoning a turn's carry gives back to `model`, or null. Only to the
 * model that thought it — a signature is its lab's, and another model's
 * thinking is not this one's — and only while the carry still describes the
 * turn: the same text, the same calls in the same order. The harness can
 * drop what a reply said (a repeating model's calls, a call cut off
 * mid-arguments), and reasoning that led to calls the transcript no longer
 * holds would tell the model it did what it did not.
 */
export function replayedReasoning(carry, model, texts, calls) {
  if (!carry || !Array.isArray(carry.details) || !carry.details.length) return null
  if (!model || carry.model !== model) return null
  if ((carry.said ?? "") !== texts.join("")) return null
  const ids = Array.isArray(carry.calls) ? carry.calls : []
  if (ids.length !== calls.length || !ids.every((callId, i) => callId === calls[i].id)) return null
  return carry.details
}

export function toOpenAIMessages(system, messages, { dropImages = false, model = null, replay = true } = {}) {
  const out = []
  if (system) out.push({ role: "system", content: system })

  for (const msg of messages) {
    const text = []
    const calls = []
    const results = []

    const images = []
    const files = []
    for (const part of msg.content ?? []) {
      if (part.type === "text") text.push(part.text)
      else if (part.type === "call") calls.push(part)
      else if (part.type === "result") results.push(part)
      else if (part.type === "image" && !dropImages) images.push(part.image)
      else if (part.type === "file" && part.data) files.push(part)
    }

    if (msg.role === "assistant" || calls.length) {
      const assistant = { role: "assistant", content: text.join(PARTS) || null }
      if (calls.length) {
        assistant.tool_calls = calls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
        }))
      }
      const reasoning = replay && msg.carry?.provider === id ? replayedReasoning(msg.carry.data, model, text, calls) : null
      if (reasoning) assistant.reasoning_details = reasoning
      // An assistant message with neither text nor calls is not useful to send.
      if (assistant.content || assistant.tool_calls) out.push(assistant)
    } else if ((images.length || files.length) && msg.role !== "system") {
      // What a person attached: their words, then each image and file.
      out.push({
        role: "user",
        content: [
          ...(text.length ? [{ type: "text", text: text.join(PARTS) }] : []),
          ...images.map((url) => ({ type: "image_url", image_url: { url } })),
          ...files.map(fileContent),
        ],
      })
    } else if (text.length) {
      out.push({ role: msg.role === "system" ? "system" : "user", content: text.join(PARTS) })
    }

    for (const r of results) {
      out.push({
        role: "tool",
        tool_call_id: r.callId,
        content: typeof r.output === "string" ? r.output : JSON.stringify(r.output),
      })

    }

    // Keep every tool result in this batch adjacent to the assistant call.
    for (const r of results) {
      // A tool message may only carry text, so a screenshot follows as its own
      // user message. This is the standard workaround and every vision model
      // reads it the same way — and a model that is not one rejects the whole
      // request, which is why this can be turned off.
      // A file a tool handed over (a PDF) follows as its own user message, as
      // an image does: a tool message carries text only.
      if (r.file?.data) {
        out.push({ role: "user", content: [{ type: "text", text: results.length === 1 ? "File from the tool call above:" : `File from tool call ${r.callId}:` }, fileContent(r.file)] })
      }
      if (r.image && !dropImages) {
        out.push({
          role: "user",
          content: [
            { type: "text", text: results.length === 1 ? "Image from the tool call above:" : `Image from tool call ${r.callId}:` },
            { type: "image_url", image_url: { url: r.image } },
          ],
        })
      }
    }
  }

  return out
}

/** A file as OpenRouter takes it: a name and the bytes as a data URL. */
function fileContent(file) {
  return { type: "file", file: { filename: file.name ?? "document.pdf", file_data: file.data } }
}

/** Neutral tool definitions -> OpenAI function schemas. */
export function toOpenAITools(tools = []) {
  if (!tools.length) return undefined
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.id,
      description: t.description ?? "",
      parameters: t.input_schema ?? { type: "object", properties: {} },
    },
  }))
}

/**
 * Our parameter names against OpenRouter's. Both spellings are accepted in a
 * session's `config.params`, since people edit that document by hand.
 */
const KNOBS = [
  ["temperature", "temperature"],
  ["topP", "top_p"],
  ["topK", "top_k"],
  ["minP", "min_p"],
  ["repetitionPenalty", "repetition_penalty"],
  ["frequencyPenalty", "frequency_penalty"],
  ["presencePenalty", "presence_penalty"],
  ["seed", "seed"],
]

/**
 * `capabilities` is what the catalogue knows about this model, when it knows
 * anything: { supports: [param names] | null, maxOutput: number | null,
 * efforts: [levels] }.
 */
export function buildBody({ system, messages, tools, model, params = {}, dropImages = false, capabilities = null, cacheKey = null, replay = true }) {
  const body = {
    model,
    messages: toOpenAIMessages(system, messages, { dropImages, model, replay }),
    stream: true,
  }

  // Prompt caching. Every request re-sends the whole conversation, and in a
  // long session that is nearly all of the bill: one measured session spent
  // 1.2M input tokens against 19k output. Claude caches only when asked; the
  // top-level field lets the cache point advance with the conversation.
  // session_id requests sticky routing. Cache hits and prices depend on the
  // upstream. The session key is hashed to keep the document URL private.
  if (params.cache !== false && isClaude(model)) body.cache_control = { type: "ephemeral" }
  if (cacheKey) body.session_id = cacheKey
  const t = toOpenAITools(tools)
  if (t) body.tools = t

  // Only what was chosen goes on the wire. A knob the session leaves unset is
  // not sent, so the model runs at the values its authors recommend and the
  // provider applies — which differ per model (Claude 1.0; MiMo 1.0 and top_p
  // 0.95, with a repetition penalty; others again) and which this file should
  // not have to know. A knob the catalogue says the model does not take is
  // dropped rather than sent, since some upstreams reject the whole request
  // over one.
  const supports = (name) => !Array.isArray(capabilities?.supports) || capabilities.supports.includes(name)
  for (const [ours, theirs] of KNOBS) {
    const value = params[ours] ?? params[theirs]
    if (value != null && supports(theirs)) body[theirs] = value
  }
  if (params.maxTokens != null) {
    // Asking for more than the model can produce is a 400 on some upstreams.
    const ceiling = capabilities?.maxOutput
    body.max_tokens = ceiling ? Math.min(params.maxTokens, ceiling) : params.maxTokens
  }

  // Reasoning models spend the SAME output budget on thinking as on the answer,
  // so a model that thinks for five thousand tokens can exhaust the turn before
  // it emits a single tool call — which looks exactly like an agent that wrote a
  // long plan and then did nothing. This is the lever that fixes that:
  //   { effort: "low" }      think less
  //   { max_tokens: 1024 }   think at most this much
  //   { exclude: true }      think, but do not stream it back
  if (params.reasoning != null && supports("reasoning")) {
    // An effort the model does not take is dropped, not sent: a session keeps
    // its effort when its model changes, and "max" on a model without it is a
    // rejected request. Without a catalogue entry there is nothing to check
    // against, so it goes as chosen.
    const reasoning = { ...params.reasoning }
    if (reasoning.effort != null && Array.isArray(capabilities?.efforts) && !capabilities.efforts.includes(reasoning.effort)) {
      delete reasoning.effort
    }
    if (Object.keys(reasoning).length) body.reasoning = reasoning
  }
  return body
}

// ---------------------------------------------------------------- inbound

/**
 * SSE payloads -> neutral events.
 *
 * Tool calls arrive spread across deltas: an id and name in one chunk, then
 * argument JSON a few characters at a time, keyed by `index`. They are
 * accumulated here and emitted as whole `call` events at the end of the
 * stream, so the loop never sees a half-parsed call.
 */
export async function* decodeStream(chunks, { model = null } = {}) {
  const calls = new Map() // index -> { id, name, args }
  const details = []
  let said = ""
  let stopReason = "end"
  let finished = false
  let usage = null
  const seen = {}

  for await (const payload of sseEvents(chunks, seen)) {
    let frame
    try {
      frame = JSON.parse(payload)
    } catch {
      continue // a keepalive or a truncated frame; nothing to do with it
    }

    if (frame.usage) usage = frame.usage

    const choice = frame.choices?.[0]
    if (!choice) continue
    const delta = choice.delta ?? {}

    if (typeof delta.content === "string" && delta.content) {
      said += delta.content
      yield { type: "text", delta: delta.content }
    }

    if (Array.isArray(delta.reasoning_details)) {
      for (const piece of delta.reasoning_details) mergeDetail(details, piece)
    }

    // OpenRouter surfaces reasoning models' thinking on a side channel.
    const reasoning = delta.reasoning ?? delta.reasoning_content
    if (typeof reasoning === "string" && reasoning) {
      yield { type: "reasoning", delta: reasoning }
    }

    for (const tc of delta.tool_calls ?? []) {
      const key = tc.index ?? 0
      const acc = calls.get(key) ?? { id: null, name: "", args: "" }
      if (tc.id) acc.id = tc.id
      if (tc.function?.name) acc.name += tc.function.name
      if (tc.function?.arguments) acc.args += tc.function.arguments
      calls.set(key, acc)
    }

    if (choice.finish_reason) {
      finished = true
      stopReason = choice.finish_reason === "tool_calls" ? "tool_use" : choice.finish_reason
    }
  }

  // A reply ends with a finish reason, then [DONE]. A body that closed with
  // neither was cut off in transit — a connection closed cleanly by a proxy or
  // a dropped link — and what came of it is part of a turn, not a turn: its
  // calls' arguments may be half-written. The loop discards it and asks again.
  if (!finished && !seen.done) throw new Interruption("The reply from OpenRouter ended before it was finished")

  const callIds = []
  for (const [, acc] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
    let input = {}
    let parseError = null
    try {
      input = acc.args ? JSON.parse(acc.args) : {}
    } catch (err) {
      parseError = String(err?.message ?? err)
    }
    const callId = acc.id ?? `call_${acc.name}_${Math.random().toString(36).slice(2, 8)}`
    callIds.push(callId)
    yield {
      type: "call",
      id: callId,
      name: acc.name,
      input,
      parseError,
      // How much the model wrote for it, which a cut-off call has no other
      // record of: the loop weighs it against the thinking before it.
      argsLength: acc.args?.length ?? 0,
    }
    stopReason = "tool_use"
  }

  // Kept only from a reply that ended on its own: one cut off by the output
  // limit ends mid-thought, and its last block has no signature to send back.
  if (details.length && finished && stopReason !== "length" && model) {
    yield { type: "carry", data: { model, details, said, calls: callIds } }
  }

  if (usage) {
    yield {
      type: "usage",
      in: usage.prompt_tokens ?? 0,
      out: usage.completion_tokens ?? 0,
      cached: usage.prompt_tokens_details?.cached_tokens ?? null,
      cacheWrite: usage.prompt_tokens_details?.cache_write_tokens ?? 0,
      reasoning: usage.completion_tokens_details?.reasoning_tokens ?? 0,
      // What the request actually cost, in dollars (OpenRouter credits),
      // reported on every response; null when an upstream leaves it out.
      cost: typeof usage.cost === "number" ? usage.cost : null,
    }
  }

  yield { type: "stop", reason: stopReason }
}

/**
 * Fold one streamed piece of `reasoning_details` into the list. A block
 * arrives in pieces under one `index`: its text (or summary, or encrypted
 * data) a little at a time, its signature at the end. Pieces with no index
 * extend the last block of their type until it is signed. Every field is
 * kept as it came, since the lab checks what is sent back against what it
 * sent.
 */
export function mergeDetail(details, piece) {
  if (!piece || typeof piece !== "object" || typeof piece.type !== "string") return
  const at =
    typeof piece.index === "number"
      ? details.findIndex((d) => d.index === piece.index && d.type === piece.type)
      : details.length && details.at(-1).type === piece.type && !details.at(-1).signature
        ? details.length - 1
        : -1
  if (at < 0) {
    details.push({ ...piece })
    return
  }
  const into = details[at]
  for (const [key, value] of Object.entries(piece)) {
    if (value == null) continue
    if (["text", "summary", "data"].includes(key) && typeof value === "string") into[key] = (into[key] ?? "") + value
    else into[key] = value
  }
}

/**
 * The error a refused request is said with. A 401 is the provider refusing the
 * API key, said as what a person can do about it, with the provider's own
 * words after it; any other keeps its status and the provider's words.
 */
export function refusal(status, detail) {
  const said = providerSays(detail).slice(0, 400)
  if (status === 401) {
    return `OpenRouter refused the API key (${status}). Change it in this session's settings.${said ? ` OpenRouter said: ${said}` : ""}`
  }
  return `OpenRouter ${status}: ${said}`
}

/**
 * Statuses that say "not now", never "not this": past the retries here, they
 * are an interruption and the session waits (net/network.js). A plain 500 is not
 * one of them — some upstreams answer a request they cannot take with it, and
 * waiting for ever on that would be a session that never says why it stopped.
 */
export const NOT_NOW = new Set([408, 429, 502, 503, 504, 529])

/**
 * Stream a completion, retrying transient failures.
 *
 * Retries happen here only *before* the first byte of the body. Once tokens
 * are flowing they have already been written into the document, so a reply
 * lost part-way is thrown as an Interruption and the loop discards the partial
 * turn before anyone asks again (net/network.js). So is a request that never got
 * an answer, and a "not now" status, once the retries here are spent.
 *
 * `key` is passed per call rather than held in module state, so nothing here
 * ever caches a credential.
 */
export async function* stream({
  system,
  messages,
  tools,
  model,
  params,
  capabilities = null,
  cacheKey = null,
  key,
  signal,
  fetchImpl = fetch,
  maxAttempts = 4,
  onRetry = null,
  quietMs = QUIET_MS,
}) {
  if (!key) throw new Error("No OpenRouter API key. Add one in the agent panel.")

  // Whether to include screenshots. Starts from what the caller believes and
  // is turned off for good the moment the provider says otherwise.
  let withImages = params?.images !== false
  // Whether to send kept reasoning back. Off for this request the moment a
  // provider refuses it: thinking the transcript kept is worth having, never
  // worth a failed turn.
  let replay = true
  const render = () =>
    JSON.stringify(buildBody({ system, messages, tools, model, params, capabilities, cacheKey, dropImages: !withImages, replay }))

  let body = render()
  let lastError = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) return

    let response
    const dog = watchdog(signal, quietMs)
    try {
      response = await fetchImpl(ENDPOINT, {
        method: "POST",
        signal: dog.signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
          "HTTP-Referer": "https://patchwork.inkandswitch.com",
          "X-Title": "Patchwork Agent",
        },
        body,
      })
    } catch (err) {
      dog.stop()
      if (signal?.aborted) throw err
      // No answer at all: worth another go, and past the last one an
      // interruption, not an error — nothing reached the model (net/network.js).
      const why = dog.fired() ? `no answer for ${quietMs / 1000} s` : String(err?.message ?? err)
      lastError = new Interruption(`Could not reach OpenRouter (${why})`, { cause: err })
      if (attempt === maxAttempts) throw lastError
      const delay = 500 * 2 ** (attempt - 1)
      onRetry?.({ attempt, delay, reason: why })
      await sleep(delay)
      continue
    }

    if (response.ok) {
      try {
        yield* decodeStream(readBody(response, dog, "OpenRouter"), { model })
      } finally {
        dog.stop()
      }
      return
    }
    dog.stop()

    const detail = await response.text().catch(() => "")
    lastError = new Error(refusal(response.status, detail))

    // A model that cannot read images rejects the ENTIRE request, so one
    // screenshot in the transcript kills every turn after it — permanently,
    // because the newest images are exactly the ones carried forward: a
    // view_mount attaches a picture, the next request is refused with "No
    // endpoints found that support image input", and so is every one after.
    //
    // Retry without them rather than failing. The catalogue says which models
    // take images, but it can be stale or unreachable, and this is the only
    // signal that is never wrong.
    // Reasoning sent back that the upstream will not take — a signature it
    // cannot check, after a model alias moved or a route changed lab — fails
    // the whole request. Send the turns without it.
    if (replay && body.includes('"reasoning_details"') && /signature|reasoning_details|thinking/i.test(detail)) {
      replay = false
      body = render()
      onRetry?.({ attempt, delay: 0, reason: "the model refused its earlier reasoning; retrying without it" })
      continue
    }

    if (withImages && /image input|image support|support image/i.test(detail)) {
      withImages = false
      body = render()
      onRetry?.({ attempt, delay: 0, reason: "this model cannot read images; retrying without them" })
      continue
    }

    // An image too large for the provider — a side over 8000 pixels, or too many
    // bytes — fails the whole request in the same way, and kept failing on
    // every retry because the image was resent each time. Retry without images,
    // and say which ones were refused, so the session stops sending them.
    if (withImages && /image[\w.\s]*(dimension|exceed|too large|too big|max(imum)? allowed)/i.test(detail)) {
      withImages = false
      body = render()
      onRetry?.({ attempt, delay: 0, reason: "an image was too large for the model; retrying without images", imagesRejected: true })
      continue
    }

    if (!isRetryable(response.status)) throw lastError
    if (attempt === maxAttempts) {
      if (NOT_NOW.has(response.status)) {
        const said = providerSays(detail).slice(0, 400)
        throw new Interruption(`OpenRouter is not taking requests just now (${response.status}${said ? `: ${said}` : ""})`, { cause: lastError })
      }
      throw lastError
    }

    const delay = retryDelay(response, attempt)

    onRetry?.({ attempt, delay, status: response.status })
    await sleep(delay)
  }

  throw lastError ?? new Error("OpenRouter: exhausted retries")
}

/** Convert an optional catalogue price per token to dollars per million. */
function perMillion(price) {
  if (price == null || price === "") return null
  const n = Number(price)
  return Number.isFinite(n) && n >= 0 ? n * 1e6 : null
}

/**
 * The higher prices a model charges past a request size, from the catalogue's
 * `overrides` (`min_prompt_tokens` plus the prices that apply from there), or
 * null. Only the lowest such tier is kept: one is all any model lists.
 */
export function longContextPrices(overrides) {
  const tiers = (Array.isArray(overrides) ? overrides : [])
    .filter((o) => Number.isFinite(Number(o?.min_prompt_tokens)) && perMillion(o?.prompt) != null)
    .sort((a, b) => Number(a.min_prompt_tokens) - Number(b.min_prompt_tokens))
  const tier = tiers[0]
  if (!tier) return null
  return {
    from: Number(tier.min_prompt_tokens),
    promptPerM: perMillion(tier.prompt),
    completionPerM: perMillion(tier.completion),
    cacheReadPerM: perMillion(tier.input_cache_read),
    cacheWritePerM: perMillion(tier.input_cache_write),
  }
}

/**
 * Every model OpenRouter offers.
 *
 * No key required — the catalogue is public — so the picker can be populated
 * before anyone has pasted a credential.
 */
export async function models({ key, fetchImpl = fetch } = {}) {
  const response = await fetchImpl("https://openrouter.ai/api/v1/models", {
    headers: key ? { authorization: `Bearer ${key}` } : {},
  })
  if (!response.ok) throw new Error(`OpenRouter models ${response.status}`)
  const body = await response.json()

  return (body.data ?? [])
    .map((model) => ({
      id: model.id,
      label: model.name ?? model.id,
      context: model.context_length ?? null,
      // Prices come back as strings in dollars per token; per-million is the
      // unit people actually think in.
      promptPerM: perMillion(model.pricing?.prompt),
      completionPerM: perMillion(model.pricing?.completion),
      cacheReadPerM: perMillion(model.pricing?.input_cache_read),
      cacheWritePerM: perMillion(model.pricing?.input_cache_write),
      // Some models charge more per token once a request passes a size.
      longContext: longContextPrices(model.pricing?.overrides),
      tools: (model.supported_parameters ?? []).includes("tools"),
      // Whether a screenshot can be sent at all. A model without this rejects
      // the WHOLE request with a 404, not just the image, so it is not an
      // optional nicety — see the note on stream().
      images: (model.architecture?.input_modalities ?? []).includes("image"),
      // What the model's authors recommend, which parameters it takes, and the
      // most it can emit in one turn. This is how the harness avoids hardcoding
      // per-model sampling: unset knobs are left to these defaults, set ones
      // are filtered against `supports`, and maxTokens is capped at `maxOutput`.
      defaults: pickDefaults(model.default_parameters),
      supports: Array.isArray(model.supported_parameters) ? model.supported_parameters : null,
      maxOutput: model.top_provider?.max_completion_tokens ?? null,
      // Which effort levels it takes, and which it uses when none is chosen.
      ...effortsOf(model.reasoning),
    }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

/** The recommended sampling values the catalogue lists — numbers only; null means "no opinion". */
function pickDefaults(raw) {
  const out = {}
  for (const [name, value] of Object.entries(raw ?? {})) if (typeof value === "number") out[name] = value
  return out
}

/** "temperature 1 · top_p 0.95", or "" when the catalogue has no opinion. */
export function describeDefaults(model) {
  return Object.entries(model?.defaults ?? {})
    .map(([name, value]) => `${name} ${value}`)
    .join(" · ")
}

/** One line for a picker: what it is, how big, what it costs. */
export function describeModel(model) {
  const parts = [model.label]
  if (model.context) parts.push(`${Math.round(model.context / 1000)}k ctx`)
  if (model.promptPerM != null) {
    parts.push(model.promptPerM === 0 ? "free" : `${dollars(model.promptPerM)}/M in`)
  }
  if (!model.tools) parts.push("no tool use")
  if (model.images) parts.push("sees images")
  return parts.join(" · ")
}

export default { id, name, stream, models, describeModel, describeDefaults, SUGGESTED_MODELS }
