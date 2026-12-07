import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import * as m from "./agent-tools.js"
import { readSource } from "./check.js"
import { evaluate } from "./register.js"
import { setDatatypeLoader } from "./registry.js"
import { STANDING_LIMIT, standingText } from "./text.js"

await initSubduction()

// The register as the job's sheet: purpose, requirements in the person's
// words, questions for the person, verdicts from a person or a fresh judge.
// URLs that aren't documents made here are made up.

let repo, folder
const agent = { kind: "agent", session: "automerge:fakeWorkSession1" }
const person = { kind: "person" }

function makeDoc(value) {
  const handle = repo.create()
  handle.change((d) => Object.assign(d, value))
  return handle
}

// An agent session's datatype gives the person's words, one message a paragraph.
const sessionDatatype = { asSource: (doc, ext) => (ext === "txt" ? doc.messages.filter((x) => x.role === "user").map((x) => x.text).join("\n\n") : null) }

beforeEach(() => {
  repo = new Repo({ network: [] })
  folder = makeDoc({ "@patchwork": { type: "folder" }, title: "Task", docs: [] })
  setDatatypeLoader(async (type) => (type === "agent-session" ? sessionDatatype : null))
})
afterEach(() => setDatatypeLoader(null))

const call = (name, handleUrl, args, actor = agent, extra = {}) => repo.find(handleUrl).then((h) => m.methods[name](h, args, { repo, actor, session: actor.session ? { url: actor.session } : undefined, ...extra }))

async function job() {
  const session = makeDoc({ "@patchwork": { type: "agent-session" }, title: "Chat", messages: [{ role: "user", text: "Build a bilge alarm. The display must be readable in direct sun." }, { role: "assistant", text: "On it." }] })
  const made = await m.create({ folder: folder.url, title: "Bilge alarm", purpose: "A bilge alarm for a 30 ft boat: warn before water reaches the batteries. Not a pump controller." }, { repo, actor: agent })
  const url = made.doc.url
  const out = await call("set", url, {
    entries: [
      { id: "ui_readable", kind: "requirement", label: "Readable in direct sun", claims: [{ source: session.url, quote: "The display must be readable in direct sun.", stated: "readable in direct sun" }] },
      { id: "alarm_level_mm", kind: "fact", unit: "mm", estimate: { value: "50 (45–55)", reasoning: "below the battery tray" } },
      { id: "alarm_level_max_mm", kind: "fact", unit: "mm", estimate: { value: "80 (75–85)", reasoning: "battery tray height" } },
      { id: "alarm_level_ok", kind: "requirement", label: "Alarm sounds before water reaches the batteries", check: "alarm_level_mm <= alarm_level_max_mm" },
      { id: "alarm_part", kind: "decision", choice: { value: "Rule A-Larm", rationale: "cheapest with a datasheet" } },
      { id: "site_shore_V", kind: "fact", unknown: { settle: "Is shore power 230 V or 120 V?", ask: "person" } },
      { id: "site_hull_kind", kind: "fact", unknown: { settle: "find the survey" } },
    ],
  })
  expect(out).toMatch(/^Wrote 7 entries/)
  return { url, session }
}

describe("a person's words, through the session datatype", () => {
  it("quotes them as a checked claim on the session, and says the person said it", async () => {
    const { url } = await job()
    const entry = (await repo.find(url)).doc().entries.ui_readable
    expect(entry.claims[0]).toMatchObject({ verified: true, sourceType: "agent-session" })
    expect(standingText((await repo.find(url)).doc(), evaluate((await repo.find(url)).doc()))).toMatch(/ui_readable: Readable in direct sun · the person said: "The display must be readable in direct sun\." · unjudged/)
  })

  it("reads a source's text from its datatype's asSource when there is one, else its fields", async () => {
    const session = makeDoc({ "@patchwork": { type: "agent-session" }, messages: [{ role: "user", text: "Make it red." }, { role: "user", text: "And loud." }] })
    const file = makeDoc({ "@patchwork": { type: "file" }, content: "a datasheet" })
    expect((await readSource(repo, session.url)).text).toBe("Make it red.\n\nAnd loud.")
    expect((await readSource(repo, file.url)).text).toBe("a datasheet")
    setDatatypeLoader(async () => ({ asSource: () => null }))
    expect((await readSource(repo, session.url)).text).toBe("")
    setDatatypeLoader(async () => ({ asSource: () => { throw new Error("broken") } }))
    expect((await readSource(repo, file.url)).text).toBe("a datasheet")
    setDatatypeLoader(null) // no registry here: every lookup is null
    expect((await readSource(repo, file.url)).text).toBe("a datasheet")
  })
})

describe("purpose", () => {
  it("is set at create and by set, and starts every read", async () => {
    const { url } = await job()
    expect((await call("read", url, {})).split("\n")[0]).toBe("PURPOSE: A bilge alarm for a 30 ft boat: warn before water reaches the batteries. Not a pump controller.")
    expect(await call("set", url, { purpose: "A louder bilge alarm." })).toMatch(/^Set the purpose\. Wrote 0 entries/)
    expect((await repo.find(url)).doc().purpose).toBe("A louder bilge alarm.")
    expect(await call("set", url, { purpose: "A louder bilge alarm." })).toMatch(/^Nothing written/)
  })
})

describe("questions for the person", () => {
  it("are unknowns with ask: person; other unknowns stay research gaps", async () => {
    const { url } = await job()
    const doc = (await repo.find(url)).doc()
    expect(doc.entries.site_shore_V.unknown).toEqual({ range: null, settle: "Is shore power 230 V or 120 V?", ask: "person" })
    expect(doc.entries.site_hull_kind.unknown).toEqual({ range: null, settle: "find the survey" })
    const standing = standingText(doc, evaluate(doc))
    expect(standing).toMatch(/QUESTIONS FOR THE PERSON\n {2}site_shore_V: Is shore power 230 V or 120 V\?$/)
    expect(standing).not.toMatch(/site_hull_kind/)
    const checked = await call("check", url, {})
    expect(checked).toMatch(/QUESTIONS FOR THE PERSON \(1\)[^\n]*\n {2}site_shore_V: Is shore power/)
    expect(checked).toMatch(/UNKNOWNS \(1\): site_hull_kind\./)
    expect(await call("set", url, { entries: [{ id: "site_x_kind", unknown: { ask: "agent" } }] })).toMatch(/unknown\.ask is "person"/)
  })
})

describe("verdicts through assumptions_set", () => {
  it("are refused from an agent or an unknown caller, and recorded from a person", async () => {
    const { url } = await job()
    for (const actor of [agent, {}]) {
      const out = await call("set", url, { verdicts: [{ id: "ui_readable", verdict: "met", says: "it is" }] }, actor)
      expect(out).toMatch(/^Nothing written\.\n {2}verdicts: only a person, or a fresh judge session \(assumptions_judge\), may judge/)
    }
    expect((await repo.find(url)).doc().entries.ui_readable.judgements ?? []).toEqual([])
    expect(await call("set", url, { verdicts: [{ id: "ui_readable", verdict: "unmet" }] }, person)).toMatch(/say why/)
    expect(await call("set", url, { verdicts: [{ id: "alarm_level_ok", verdict: "met" }] }, person)).toMatch(/not a requirement judged by people/)
    expect(await call("set", url, { verdicts: [{ id: "ui_readable", verdict: "unmet", says: "washes out at noon" }] }, person)).toMatch(/recorded 1 verdict/)
    const entry = (await repo.find(url)).doc().entries.ui_readable
    expect(entry.judgements[0]).toMatchObject({ key: "j1", by: { kind: "person" }, on: null, verdict: "unmet", says: "washes out at noon", reads: { entries: { ui_readable: "readable in direct sun" }, docs: {} } })
    expect(entry.outcome).toMatchObject({ result: "unmet", judged: true, key: "j1" })
  })
})

describe("the standing view", () => {
  it("reads as the job, deterministically, with no times, heads or values of facts", async () => {
    const { url } = await job()
    const handle = await repo.find(url)
    const text = await call("read", url, { view: "standing" })
    expect(text).toBe(standingText(JSON.parse(JSON.stringify(handle.doc())), evaluate(JSON.parse(JSON.stringify(handle.doc())))))
    expect(text).toBe(
      [
        "JOB: Bilge alarm",
        "PURPOSE: A bilge alarm for a 30 ft boat: warn before water reaches the batteries. Not a pump controller.",
        "",
        "REQUIREMENTS",
        "  alarm_level_ok: Alarm sounds before water reaches the batteries · computed: alarm_level_mm <= alarm_level_max_mm · holds",
        '  ui_readable: Readable in direct sun · the person said: "The display must be readable in direct sun." · unjudged',
        "",
        "DECISIONS",
        '  alarm_part: "Rule A-Larm" — cheapest with a datasheet',
        "",
        "QUESTIONS FOR THE PERSON",
        "  site_shore_V: Is shore power 230 V or 120 V?",
      ].join("\n"),
    )
    expect(text).not.toMatch(/\b(45|50|55|75|80|85)\b|20\d\d-|automerge:/)
  })

  it("is unchanged by every combination of writes to what it doesn't show (2^7 = 128)", async () => {
    const { url } = await job()
    const base = JSON.parse(JSON.stringify((await repo.find(url)).doc()))
    const writes = [
      (d) => (d.scan = { time: "2026-12-02T00:00:00.000Z", at: ["x"], docs: {}, sources: {} }),
      (d) => (d.entries.site_hull_kind.unknown.range = { min: 1, max: 2 }),
      (d) => (d.entries.alarm_level_mm.estimate.value = { nominal: 40, min: 38, max: 42 }), // still holds
      (d) => (d.entries.ui_readable.note = "a note"),
      (d) => (d.entries.ui_readable.claims[0].seen = { heads: ["y"], text: "t:other" }),
      (d) => (d.entries.alarm_level_mm.judgements = [{ key: "j1", by: { kind: "person" }, at: ["z"], on: null, verdict: "agrees", says: null }]),
      (d) => (d.entries.extra_len_m = { kind: "fact", basis: "estimate", estimate: { value: 3, reasoning: "r" } }),
    ]
    const before = standingText(base, evaluate(base))
    for (let mask = 0; mask < 1 << writes.length; mask++) {
      const d = JSON.parse(JSON.stringify(base))
      writes.forEach((w, i) => mask & (1 << i) && w(d))
      expect(standingText(d, evaluate(d)), `writes ${mask.toString(2)}`).toBe(before)
    }
  })

  it("changes with each thing it shows", async () => {
    const { url } = await job()
    const base = JSON.parse(JSON.stringify((await repo.find(url)).doc()))
    const before = standingText(base, evaluate(base))
    const shown = [
      (d) => (d.purpose = "Another job."),
      (d) => (d.title = "Renamed"),
      (d) => (d.entries.ui_readable.judgements = [{ key: "j1", by: { kind: "person" }, at: [], time: "2026-12-02T00:00:00.000Z", on: null, verdict: "met", says: null, reads: { entries: { ui_readable: "readable in direct sun" }, docs: {} } }]),
      (d) => (d.entries.alarm_level_mm.estimate.value = { nominal: 90, min: 88, max: 92 }), // the check fails
      (d) => (d.entries.alarm_part.choice.value = "Other part"),
      (d) => (d.entries.site_hull_kind.unknown.ask = "person"),
      (d) => (d.entries.ui_loud = { kind: "requirement", label: "Loud", basis: "estimate", estimate: { value: "loud", reasoning: "an alarm" } }),
    ]
    for (const [i, w] of shown.entries()) {
      const d = JSON.parse(JSON.stringify(base))
      w(d)
      expect(standingText(d, evaluate(d)), `change ${i}`).not.toBe(before)
    }
  })

  it("stays within its limit however large the register", () => {
    const entries = {}
    for (let i = 0; i < 300; i++) {
      entries[`req_${i}_words`] = { kind: "requirement", label: `Requirement ${i} ${"x".repeat(100)}`, basis: "estimate", estimate: { value: "words", reasoning: "r" } }
      entries[`dec_${i}_part`] = { kind: "decision", basis: "choice", choice: { value: `part ${i}`, rationale: "y".repeat(200) } }
      entries[`ask_${i}_q`] = { kind: "fact", basis: "unknown", unknown: { settle: "z".repeat(300), ask: "person" } }
    }
    const doc = { title: "Big", purpose: "p".repeat(5000), entries }
    const text = standingText(doc, evaluate(doc))
    expect(text.length).toBeLessThanOrEqual(STANDING_LIMIT)
    expect(text.match(/…and \d+ more \(assumptions_read\)/g)).toHaveLength(3)
  })
})

describe("assumptions_judge", () => {
  it("says it needs a host that delegates when there is none", async () => {
    const { url } = await job()
    const out = await call("judge", url, {})
    expect(out.isError).toBe(true)
    expect(out.text).toMatch(/Judging needs an agent that can start a fresh session/)
  })

  async function judged(answerFor, { delegation = true } = {}) {
    const { url, session } = await job()
    const code = makeDoc({ "@patchwork": { type: "file" }, name: "display.scad", extension: "scad", content: "contrast = 900;" })
    const image = makeDoc({ "@patchwork": { type: "file" }, name: "render.png", mimeType: "image/png", content: "" })
    folder.change((d) => d.docs.push({ name: "display.scad", type: "file", url: code.url }))
    const specs = []
    const delegate = async (list) => {
      specs.push(...list)
      return list.map(() => {
        const answer = answerFor({ code: code.url, image: image.url, register: url })
        const child = makeDoc({ "@patchwork": { type: "agent-session" }, title: "Judge", messages: [], ...(delegation ? { delegation: { parent: agent.session, role: "judge", about: list[0].about, answer, at: "2026-12-01T10:00:00.000Z" } } : {}) })
        return { session: child.url, answer, text: "done", error: null }
      })
    }
    const out = await call("judge", url, { evidence: [code.url, image.url] }, agent, { delegate })
    return { url, session, code, image, specs, out, delegate }
  }

  it("builds one judge from the register alone and records its verdicts with what they read", async () => {
    const { url, code, image, specs, out } = await judged(({ code, register }) => ({
      verdicts: [
        { id: "ui_readable", verdict: "met", says: "contrast 900 in display.scad", entries: ["alarm_part"], docs: [code, register] },
        { id: "alarm_level_ok", verdict: "unmet", says: "not asked" },
      ],
    }))
    expect(specs).toHaveLength(1)
    const [spec] = specs
    expect(spec).toMatchObject({ role: "judge", tools: ["doc_read", "doc_tree", "doc_search", "source_read", "source_list", "assumptions_read"], about: { register: url } })
    // An image is named for the judge to doc_read, not attached without its pixels.
    expect(spec.attach).toBeUndefined()
    expect(spec.task).toContain(`${image.url} (an image: doc_read it to look at it)`)
    expect(Object.keys(spec.about.words)).toEqual(["ui_readable"])
    expect(spec.answer.properties.verdicts.items.properties.verdict.enum).toEqual(["met", "unmet", "unclear"])
    expect(spec.task).toMatch(/THE JOB: A bilge alarm for a 30 ft boat/)
    expect(spec.task).toMatch(/- ui_readable: Readable in direct sun — the person said: "The display must be readable in direct sun\."/)
    expect(spec.task).not.toMatch(/alarm_level_ok/) // decided by its check, never judged
    expect(spec.task).toMatch(new RegExp(`render.png: ${image.url} \\(an image: doc_read it to look at it\\)`))
    expect(out).toMatch(/^Judged 1 requirement; judge session automerge:/)
    const entry = (await repo.find(url)).doc().entries.ui_readable
    expect(entry.judgements).toHaveLength(1)
    const j = entry.judgements[0]
    expect(j).toMatchObject({ by: { kind: "agent" }, on: null, verdict: "met", verified: true })
    expect(j.by.session).toMatch(/^automerge:/)
    expect(j.reads.entries).toEqual({ alarm_part: "Rule A-Larm", ui_readable: "readable in direct sun" })
    // The register has no code fingerprint, so it isn't recorded: it would go stale on every write.
    expect(Object.keys(j.reads.docs)).toEqual([code.url])
    expect(j.reads.docs[code.url].code).toMatch(/^t:/)
    expect(entry.outcome).toMatchObject({ result: "met", judged: true })
    expect((await repo.find(url)).doc().entries.alarm_level_ok.judgements ?? []).toEqual([])
  })

  it("counts an agent's verdict only once the check finds it in a judge session's answer, and stales it when the code moves", async () => {
    const { url, code, out, specs } = await judged(() => ({ verdicts: [{ id: "ui_readable", verdict: "met", says: "ok" }] }), { delegation: false })
    expect(out).toMatch(/not verified/)
    const handle = await repo.find(url)
    expect(handle.doc().entries.ui_readable.outcome.result).toBe("unverified")
    // The runtime writes the session's delegation; the check finds it.
    const sessionUrl = handle.doc().entries.ui_readable.judgements[0].by.session
    ;(await repo.find(sessionUrl)).change((d) => (d.delegation = { role: "judge", about: specs[0].about, answer: { verdicts: [{ id: "ui_readable", verdict: "met", says: "ok" }] } }))
    await call("check", url, {})
    expect(handle.doc().entries.ui_readable.judgements[0].verified).toBe(true)
    expect(handle.doc().entries.ui_readable.outcome.result).toBe("met")
    // Another check changes nothing.
    const heads = handle.heads()
    await m.checkRegister(handle, repo, { quiet: true })
    expect(handle.heads()).toEqual(heads)
    // The judged document's code changes: the verdict is stale after the next check.
    code.change((d) => (d.content = "contrast = 300;"))
    await call("check", url, {})
    expect(handle.doc().entries.ui_readable.outcome.result).toBe("stale")
    expect(handle.doc().entries.ui_readable.stale).toEqual([{ doc: code.url, path: "display.scad", reason: "changed" }])
    expect(await call("read", url, { view: "standing" })).toMatch(/ui_readable: .* · stale$/m)
  })

  it("records nothing when the judge fails or answers nothing asked", async () => {
    for (const result of [{ session: "automerge:fakeJudgeSession1", answer: null, text: "", error: "budget spent" }, { session: "automerge:fakeJudgeSession1", answer: { verdicts: [{ id: "ui_other", verdict: "met", says: "x" }] }, text: "", error: null }]) {
      const { url } = await job()
      const out = await call("judge", url, {}, agent, { delegate: async () => [result] })
      expect(out.isError).toBe(true)
      expect((await repo.find(url)).doc().entries.ui_readable.judgements ?? []).toEqual([])
    }
  })
})
