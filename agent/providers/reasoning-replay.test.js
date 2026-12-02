// A reasoning model's thinking, kept on its turn and sent back to it.
//
// The case that made this matter: a session whose model wrote no text, only
// thinking and tool calls, decided the same window-sill clearance in eight
// separate turns, because each request held its calls and their results and
// nothing it had decided.

import { describe, it, expect } from "vitest"
import { decodeStream, mergeDetail, replayedReasoning, toOpenAIMessages, buildBody, stream } from "./openrouter.js"
import { toRequest } from "../session/request.js"
import { makeTurn, textBlock, reasoningBlock, callBlock, resultBlock, carryOf } from "../session/blocks.js"
import { CALL } from "../session/schema.js"

const MODEL = "anthropic/claude-test"

const frame = (delta, finish = null) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`

async function* chunked(text, size = 11) {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size)
}

const collect = async (iterable) => {
  const out = []
  for await (const item of iterable) out.push(item)
  return out
}

/** A Claude reply as OpenRouter streams it: thinking in pieces, its signature last, then a call. */
const thinkingThenCall = () =>
  frame({ reasoning: "The sill is at 65 in", reasoning_details: [{ type: "reasoning.text", text: "The sill is at 65 in", index: 0, format: "anthropic-claude-v1" }] }) +
  frame({ reasoning: ", so the ledger goes at 61.5.", reasoning_details: [{ type: "reasoning.text", text: ", so the ledger goes at 61.5.", index: 0, format: "anthropic-claude-v1" }] }) +
  frame({ reasoning_details: [{ type: "reasoning.text", text: "", signature: "sig-abc", index: 0, format: "anthropic-claude-v1" }] }) +
  frame({ tool_calls: [{ index: 0, id: "toolu_1", function: { name: "doc_edit", arguments: '{"url":"automerge:x"}' } }] }) +
  frame({}, "tool_calls") +
  "data: [DONE]\n\n"

const SIGNED = [{ type: "reasoning.text", text: "The sill is at 65 in, so the ledger goes at 61.5.", signature: "sig-abc", index: 0, format: "anthropic-claude-v1" }]

describe("collecting reasoning_details from a stream", () => {
  it("folds a block's pieces into one, with the signature that came last", async () => {
    const events = await collect(decodeStream(chunked(thinkingThenCall()), { model: MODEL }))
    const carry = events.find((e) => e.type === "carry")
    expect(carry.data).toEqual({ model: MODEL, details: SIGNED, said: "", calls: ["toolu_1"] })
  })

  it("still shows the thinking on its own channel, as before", async () => {
    const events = await collect(decodeStream(chunked(thinkingThenCall()), { model: MODEL }))
    expect(events.filter((e) => e.type === "reasoning").map((e) => e.delta).join("")).toBe("The sill is at 65 in, so the ledger goes at 61.5.")
  })

  it("comes before the stop, so the loop has it when the reply ends", async () => {
    const events = await collect(decodeStream(chunked(thinkingThenCall()), { model: MODEL }))
    const types = events.map((e) => e.type)
    expect(types.indexOf("carry")).toBeLessThan(types.indexOf("stop"))
  })

  it("records the text the reply said, so a replay can be checked against the transcript", async () => {
    const wire =
      frame({ reasoning_details: [{ type: "reasoning.text", text: "hm", signature: "s", index: 0 }] }) +
      frame({ content: "Here " }) +
      frame({ content: "it is." }, "stop")
    const carry = (await collect(decodeStream(chunked(wire), { model: MODEL }))).find((e) => e.type === "carry")
    expect(carry.data.said).toBe("Here it is.")
    expect(carry.data.calls).toEqual([])
  })

  it("keeps nothing from a reply cut off by the output limit: its last block is unsigned", async () => {
    const wire = frame({ reasoning_details: [{ type: "reasoning.text", text: "still thinking", index: 0 }] }) + frame({}, "length")
    const events = await collect(decodeStream(chunked(wire), { model: MODEL }))
    expect(events.some((e) => e.type === "carry")).toBe(false)
  })

  it("keeps nothing when the model's thinking came only as a plain string", async () => {
    const wire = frame({ reasoning: "plain" }) + frame({ content: "ok" }, "stop")
    const events = await collect(decodeStream(chunked(wire), { model: MODEL }))
    expect(events.some((e) => e.type === "carry")).toBe(false)
  })

  it("keeps nothing without knowing which model thought it", async () => {
    const events = await collect(decodeStream(chunked(thinkingThenCall())))
    expect(events.some((e) => e.type === "carry")).toBe(false)
  })
})

describe("mergeDetail", () => {
  it("keeps blocks with different indices apart, in the order they began", () => {
    const details = []
    mergeDetail(details, { type: "reasoning.text", text: "a", index: 0 })
    mergeDetail(details, { type: "reasoning.encrypted", data: "XX", index: 1 })
    mergeDetail(details, { type: "reasoning.text", text: "b", index: 0 })
    mergeDetail(details, { type: "reasoning.encrypted", data: "YY", index: 1 })
    expect(details).toEqual([
      { type: "reasoning.text", text: "ab", index: 0 },
      { type: "reasoning.encrypted", data: "XXYY", index: 1 },
    ])
  })

  it("extends the last unsigned block of the same type when pieces have no index", () => {
    const details = []
    mergeDetail(details, { type: "reasoning.summary", summary: "one " })
    mergeDetail(details, { type: "reasoning.summary", summary: "two", signature: "s1" })
    mergeDetail(details, { type: "reasoning.summary", summary: "three" })
    expect(details).toEqual([
      { type: "reasoning.summary", summary: "one two", signature: "s1" },
      { type: "reasoning.summary", summary: "three" },
    ])
  })

  it("ignores what is not a reasoning detail", () => {
    const details = []
    mergeDetail(details, null)
    mergeDetail(details, { text: "no type" })
    expect(details).toEqual([])
  })
})

describe("sending it back", () => {
  const carry = { model: MODEL, details: SIGNED, said: "", calls: ["toolu_1"] }
  const call = { type: "call", id: "toolu_1", name: "doc_edit", input: { url: "automerge:x" } }
  const turn = (data, provider = "openrouter") => ({ role: "assistant", content: [call], carry: { provider, data } })

  it("goes on the assistant message, beside its calls, exactly as it came", () => {
    const [assistant] = toOpenAIMessages("", [turn(carry)], { model: MODEL })
    expect(assistant.reasoning_details).toEqual(SIGNED)
    expect(assistant.tool_calls[0].id).toBe("toolu_1")
  })

  it("only to the model that thought it", () => {
    const [assistant] = toOpenAIMessages("", [turn(carry)], { model: "openai/gpt-test" })
    expect(assistant).not.toHaveProperty("reasoning_details")
  })

  it("not from another provider's carry", () => {
    const [assistant] = toOpenAIMessages("", [turn(carry, "chatgpt")], { model: MODEL })
    expect(assistant).not.toHaveProperty("reasoning_details")
  })

  it("not once the transcript's calls differ from the reply's", () => {
    const dropped = { role: "assistant", content: [], carry: { provider: "openrouter", data: carry } }
    const other = { role: "assistant", content: [{ ...call, id: "toolu_2" }], carry: { provider: "openrouter", data: carry } }
    expect(toOpenAIMessages("", [dropped], { model: MODEL })[0]?.reasoning_details).toBeUndefined()
    expect(toOpenAIMessages("", [other], { model: MODEL })[0]).not.toHaveProperty("reasoning_details")
  })

  it("not once the transcript's text differs from what the reply said", () => {
    expect(replayedReasoning({ ...carry, said: "I said this" }, MODEL, ["something else"], [call])).toBeNull()
    expect(replayedReasoning({ ...carry, said: "I said this" }, MODEL, ["I said this"], [call])).toEqual(SIGNED)
  })

  it("not when replay is turned off", () => {
    const [assistant] = toOpenAIMessages("", [turn(carry)], { model: MODEL, replay: false })
    expect(assistant).not.toHaveProperty("reasoning_details")
  })
})

describe("from a reply to the next request, through the session document", () => {
  it("is what the next request carries for that turn", async () => {
    const events = await collect(decodeStream(chunked(thinkingThenCall()), { model: MODEL }))
    const kept = events.find((e) => e.type === "carry").data

    const doc = {
      turns: [
        makeTurn("user", [textBlock("Design a greenhouse.")]),
        {
          ...makeTurn("assistant", [reasoningBlock("The sill is at 65 in, so the ledger goes at 61.5."), callBlock("doc_edit", { url: "automerge:x" }, { id: "toolu_1", status: CALL.done })]),
          carry: carryOf("openrouter", kept),
        },
        makeTurn("tool", [resultBlock("toolu_1", "edited")]),
      ],
    }
    const { messages } = toRequest(doc)
    const body = buildBody({ system: "s", messages, model: MODEL })
    const assistant = body.messages.find((m) => m.role === "assistant")
    expect(assistant.reasoning_details).toEqual(SIGNED)
    expect(body.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "toolu_1" })
  })
})

describe("a provider that refuses the reasoning it is sent", () => {
  it("is asked again without it, once", async () => {
    const bodies = []
    const fetchImpl = async (_url, options) => {
      bodies.push(JSON.parse(options.body))
      if (bodies.length === 1) {
        return { ok: false, status: 400, headers: { get: () => null }, text: async () => JSON.stringify({ error: { message: "Invalid `signature` in `thinking` block" } }) }
      }
      const encoder = new TextEncoder()
      const chunks = [frame({ content: "ok" }, "stop"), "data: [DONE]\n\n"]
      let i = 0
      return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: encoder.encode(chunks[i++]) } : { done: true }), releaseLock() {} }) } }
    }
    const carry = { model: MODEL, details: SIGNED, said: "", calls: ["toolu_1"] }
    const messages = [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "call", id: "toolu_1", name: "doc_edit", input: {} }], carry: { provider: "openrouter", data: carry } },
      { role: "tool", content: [{ type: "result", callId: "toolu_1", output: "edited" }] },
    ]
    const retries = []
    const events = await collect(stream({ system: "", messages, model: MODEL, key: "k", fetchImpl, onRetry: (r) => retries.push(r) }))

    expect(bodies).toHaveLength(2)
    expect(JSON.stringify(bodies[0])).toContain("reasoning_details")
    expect(JSON.stringify(bodies[1])).not.toContain("reasoning_details")
    expect(retries[0].reason).toMatch(/earlier reasoning/)
    expect(events).toContainEqual({ type: "text", delta: "ok" })
  })
})
