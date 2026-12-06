/**
 * A brief, end to end, with real sessions run as bursts and a page; only the
 * models are scripted (BRIEF.md).
 *
 * The lead starts a brief and drafts a goal; the person merges its draft; the
 * lead sends the goal out to a step; when the step is done the driver adds a
 * check, a fresh session written from the brief alone, whose goal_verdict
 * lands in the brief; and the goal is met. Along the way: the lead cannot
 * edit documents, the step is handed the brief's slice, and the check sees
 * none of the lead's words.
 */

import { describe, it, expect, afterEach } from "vitest"
import * as A from "@automerge/automerge"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { showSession } from "../fixtures/page.js"
import { handleStore } from "../kernel/store.js"
import { createEvents } from "../kernel/events.js"
import { buildToolset } from "../assembly/toolset.js"
import { makeMock } from "../fixtures/mock-provider.js"
import { initSession, STATUS } from "../session/schema.js"
import { makeTurn, textBlock } from "../session/blocks.js"
import { PLAN, STEP } from "../workflow/plan.js"
import { _resetDrivers } from "../workflow/driver.js"
import { statusOf } from "../session/status.js"
import { goalStates, GOAL_STATE } from "../workflow/brief.js"
import { leadDraftOf } from "../workflow/brief-draft.js"
import { plansOf } from "../workflow/brief-tools.js"
import { briefSection, LEAD_GUIDANCE } from "../workflow/brief-section.js"

const ON_OPENROUTER = { providerId: "openrouter", model: "~anthropic/claude-opus-latest" }

await initSubduction()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check, ms = 10000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check()) return true
    await sleep(25)
  }
  return false
}

const runners = []
afterEach(() => {
  for (const r of runners.splice(0)) r.stop()
  _resetDrivers()
})

const LEAD_WORDS = "SIZE-IT-FROM-THE-LOAD-TABLE"

describe("a brief, end to end", () => {
  it("a goal drafted, merged, pursued by a step and judged met by a fresh check", async () => {
    const repo = new Repo({ network: [] })
    const report = repo.create({ "@patchwork": { type: "note" }, text: "Bank: 300 Ah at 12 V; the load is 290 Ah/day." })

    const prompts = {}
    const stepSession = async (handle) => {
      const doc = handle.doc()
      const id = doc.workflow.stepId
      prompts[id] = String(doc.turns[0].blocks[0].text)
      const provider = doc.workflow.check
        ? makeMock([
            [{ type: "call", id: "v", name: "goal_verdict", input: { verdicts: doc.workflow.check.criteria.map((c) => ({ criterion: c.id, met: "yes", evidence: `read ${report.url}` })), summary: "Met." } }],
            [{ type: "text", delta: "The goal is met." }],
          ])
        : makeMock([[{ type: "text", delta: `Sized the bank: 300 Ah. Report: ${report.url}` }]])
      const { runner } = showSession(handle, { provider, toolset: (d) => buildToolset(d, { skipPlugins: true }), ctx: { repo } })
      runners.push(runner)
      return { asked: true, outcome: "idle" }
    }

    const lead = repo.create({})
    lead.change((d) => {
      initSession(d, { config: { ...ON_OPENROUTER, workflows: { enabled: false } } })
      d.turns.push(makeTurn("user", [textBlock("We need a battery bank for the boat.")]))
    })
    const goal = { op: "add-goal", id: "bank", statement: "The battery bank is sized for the boat's daily load", criteria: ["The bank's capacity is at least the daily load", "A report says the capacity"] }
    const provider = makeMock([
      [{ type: "call", id: "s", name: "brief_create", input: { title: "Battery bank" } }],
      (request) => {
        // Leading now: it may not edit documents.
        const names = (request.tools ?? []).map((t) => t.name ?? t.id)
        if (names.includes("doc_edit")) throw new Error("a lead was offered doc_edit")
        return [{ type: "call", id: "p", name: "brief_change", input: { edits: [{ op: "problem", text: "The boat needs a battery bank." }, goal] } }]
      },
      [{ type: "text", delta: "I drafted the goal." }],
      // The person said go: the goal goes out to a step.
      [{ type: "call", id: "w", name: "workflow_create", input: { title: "Bank", goal: "Size the bank", steps: [{ id: "size", title: "Size it", prompt: LEAD_WORDS, where: "worker", tier: "standard", why: "sizing", goal: "bank" }] } }],
      [{ type: "text", delta: "Sent out." }],
      ...Array.from({ length: 8 }, () => [{ type: "text", delta: "Noted." }]),
    ])
    const events = createEvents(handleStore(lead, A.splice), { policy: { settleMs: 10, maxDelayMs: 50, minGapMs: 0 } })
    const { runner } = showSession(lead, {
      provider,
      toolset: (doc) => buildToolset(doc, { skipPlugins: true }),
      ctx: { repo, events },
      startSession: stepSession,
    })
    runners.push(runner)

    // It leads a brief, which is its subject, with its draft waiting.
    expect(await until(() => lead.doc().turns.at(-1)?.blocks?.some((b) => b.text === "I drafted the goal."))).toBe(true)
    const briefUrl = lead.doc().brief.url
    expect(lead.doc().subject).toBe(briefUrl)
    expect(lead.doc().config.workflows.enabled).toBe(true)
    const brief = await repo.find(briefUrl)
    expect(brief.doc().goals).toEqual([])
    // The problem and the goal are in its draft of the brief, not the brief.
    const draft = await leadDraftOf(repo, brief, lead.url)
    expect(draft.clone.doc().problem).toBe("The boat needs a battery bank.")
    expect(draft.clone.doc().goals.map((g) => g.id)).toEqual(["bank"])
    // Leading, it watches for the person's changes, and its draft being merged or deleted (kernel/runner.js briefWatches).
    expect(lead.doc().watches.brief).toMatchObject({ url: briefUrl, path: ["log"] })
    expect(lead.doc().watches["brief-draft"]).toMatchObject({ url: draft.draft.url, path: ["mergedAt"] })
    expect(lead.doc().watches["brief-drafts"]).toMatchObject({ url: draft.main.url, path: ["drafts"] })

    // The person merges it, as the drafts sidebar does, and says go.
    brief.merge(draft.clone)
    draft.draft.change((d) => (d.mergedAt = Date.now()))
    expect(brief.doc().goals.map((g) => g.id)).toEqual(["bank"])
    lead.change((d) => d.turns.push(makeTurn("user", [textBlock("Go.")])))

    // The step runs, handed the brief's slice; a check follows and finds it met.
    expect(await until(() => brief.doc().plans?.length === 1)).toBe(true)
    const plan = await repo.find(brief.doc().plans[0])
    expect(await until(() => plan.doc().status === PLAN.done && plan.doc().steps.length === 2)).toBe(true)
    expect(plan.doc().steps.map((s) => [s.id, s.status])).toEqual([["size", STEP.done], ["check-bank-1", STEP.done]])
    expect(prompts.size).toContain(LEAD_WORDS)
    expect(prompts.size).toContain("bank.1: The bank's capacity is at least the daily load")
    expect(prompts["check-bank-1"]).not.toContain(LEAD_WORDS)
    expect(prompts["check-bank-1"]).toContain(report.url)
    expect(await until(() => Object.keys(brief.doc().evaluations ?? {}).length === 1)).toBe(true)
    const derived = goalStates(brief.doc(), await plansOf(repo, brief.doc())).get("bank")
    expect(derived.state).toBe(GOAL_STATE.met)
    expect(derived.evaluation.verdicts.map((v) => v.met)).toEqual(["yes", "yes"])

    // And the lead hears of it, and the brief its prompt carries says so.
    expect(await until(() => statusOf(lead.doc()) === STATUS.idle)).toBe(true)
    const section = await briefSection({ session: { doc: () => lead.doc() }, repo })
    expect(section).toContain(LEAD_GUIDANCE)
    expect(section).toContain("[met] bank (v1)")
    events.stop()
  }, 30000)
})
