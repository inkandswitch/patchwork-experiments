/**
 * Handing a bounded piece of work to a fresh session, and the child's way of
 * answering (kernel/delegate.js, SESSION.md *Delegation*).
 *
 * `delegate` is for one subtask whose answer you wait for: research a
 * question, read a long document and report, try an approach. Its child sees
 * nothing of this conversation, so its task carries everything it needs. A
 * workflow is the other way to hand work out — many steps, in parallel, that
 * outlive a page — and is not this.
 *
 * `delegation_answer` is offered only to a child (`delegated`), with the schema its
 * delegator gave as its input; what it is given is kept on the child's own
 * session (`delegation.answer`), where the runtime alone writes.
 */

import { MAX_DELEGATES } from "../kernel/delegate.js"
import { dollars } from "../session/usage.js"

export const delegateTool = {
  id: "delegate",
  name: "Delegate",
  needs: ["delegate"],
  present: { verb: "hand off", detail: (i) => (i.tasks ?? []).map((t) => t?.title).filter(Boolean).join(", ") || null },
  description: [
    "Hand bounded subtasks to fresh sessions and wait for their answers. Each child starts with nothing of this conversation: its `task` must say everything it needs — the question, the documents by URL, what to give back.",
    "",
    `Use it to keep this conversation's context for the job while a child reads a long source, researches a question, or tries an approach. Up to ${MAX_DELEGATES} tasks run at once. A child cannot ask the person anything or delegate further, and runs only tools that work without the page. What it spends counts toward this session's budget.`,
  ].join("\n"),
  where: "worker",
  risk: "self",
  input_schema: {
    type: "object",
    required: ["tasks"],
    properties: {
      tasks: {
        type: "array",
        maxItems: MAX_DELEGATES,
        items: {
          type: "object",
          required: ["title", "task"],
          properties: {
            title: { type: "string", description: "A few words naming the subtask; the child session's title." },
            task: { type: "string", description: "Everything the child needs: what to do, the documents by automerge: URL, and what to answer with." },
          },
        },
        description: "The subtasks, run at the same time.",
      },
    },
  },
  async execute(input, ctx) {
    if (typeof ctx.delegate !== "function") throw new Error("Delegation runs only in a task's burst of a full session, and this is not one.")
    const results = await ctx.delegate((input.tasks ?? []).map((t) => ({ title: t?.title, task: t?.task, role: "delegate" })))
    const text = results
      .map((r, i) => {
        const title = input.tasks[i]?.title ?? `Task ${i + 1}`
        const said = r.text || "(it said nothing)"
        return [`### ${title}`, r.error ? `Did not finish: ${r.error}` : null, said, `(its session: ${r.session}; spent ${dollars(r.cost)})`].filter(Boolean).join("\n")
      })
      .join("\n\n")
    return { text, facts: { delegated: results.map((r) => ({ session: r.session, error: r.error, cost: r.cost })) } }
  },
  summarize(input) {
    const n = input?.tasks?.length ?? 0
    return `handed off ${n} task${n === 1 ? "" : "s"}`
  },
}

/** The input schema a child's answer tool takes: its delegator's, or one field of text. */
const DEFAULT_ANSWER = { type: "object", required: ["answer"], properties: { answer: { type: "string", description: "Your answer." } } }

export const answerTool = {
  id: "delegation_answer",
  name: "Answer",
  needs: ["delegated", "session.write"],
  present: { verb: "answer" },
  description: "Give the session that delegated this task your answer, in the shape it asked for. Call it once, when you are done; then end with one short line.",
  where: "worker",
  risk: "self",
  input_schema: DEFAULT_ANSWER,
  /** This session's copy: the schema its delegator gave (kernel/toolset.js fullTools). */
  forSession(doc) {
    const schema = doc?.delegation?.schema
    return schema && typeof schema === "object" ? { ...this, input_schema: JSON.parse(JSON.stringify(schema)) } : this
  },
  async execute(input, ctx) {
    if (!ctx.session?.change) throw new Error("This runner cannot reach the session document, so the answer cannot be kept here.")
    const value = JSON.parse(JSON.stringify(input ?? {}))
    ctx.session.change((d) => {
      if (!d.delegation) throw new Error("This session was not delegated: there is no one to answer.")
      d.delegation.answer = value
    })
    return "Kept. End now with one short line."
  },
  summarize() {
    return "answered"
  },
}

export default [delegateTool, answerTool]
