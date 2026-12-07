import { describe, expect, it } from "vitest"
import { verifyVerdicts } from "./check.js"
import { judgedWords, counts, isJudgedRequirement, judgeAnswered } from "./judged.js"
import { evaluate } from "./register.js"
import { codeFingerprint, codeOf } from "./where.js"

// Made-up URLs: never a real document's.
const D = "automerge:fakeDeliverable1"
const T = "2026-12-01T10:00:00.000Z"
const before = "2026-12-01T09:00:00.000Z"
const after = "2026-12-01T11:00:00.000Z"

const words = (text) => ({ kind: "requirement", basis: "claims", claims: [{ key: "c1", stated: text, quote: text }] })
const verdict = (extra = {}) => ({ key: "j1", by: { kind: "person", who: "Ana" }, at: [], time: T, on: null, verdict: "met", says: "it is", reads: { entries: { ui_readable: "readable in direct sun", cell_mass_kg: { nominal: 5 } }, docs: { [D]: { heads: ["h1"], code: "t:abc" } } }, ...extra })

describe("which requirements are judged", () => {
  it("exactly those with no check whose value is not a number", () => {
    for (const kind of ["fact", "decision", "requirement", "result"]) {
      for (const basis of ["claims", "estimate", "unknown", "choice", "formula", "model", "check"]) {
        for (const value of [null, "words", { nominal: 5 }, { max: 60 }]) {
          expect(isJudgedRequirement({ kind, basis }, value), `${kind} ${basis} ${JSON.stringify(value)}`).toBe(kind === "requirement" && basis !== "check" && (value === null || typeof value === "string"))
        }
      }
    }
  })
})

describe("a verdict is stale exactly when something it read moved", () => {
  // Every combination of what can happen after a verdict: its requirement's
  // words changed (or changed and changed back), an entry it read changed or
  // went, an entry it didn't read changed, a note edited, the document it read
  // (unchanged, new heads with the same code, new code, unreachable) and the
  // scan newer or older than the verdict. 3 × 3 × 2 × 2 × 4 × 2 = 288 cases.
  const cases = []
  for (const req of ["same", "changed", "back"])
    for (const mass of ["same", "changed", "gone"])
      for (const other of [false, true])
        for (const note of [false, true])
          for (const docState of ["same", "heads", "code", "missing"])
            for (const scanAge of ["newer", "older"]) cases.push({ req, mass, other, note, docState, scanAge })

  it(`over all ${cases.length} cases`, () => {
    for (const c of cases) {
      const entries = {
        ui_readable: { ...words(c.req === "changed" ? "readable at dusk" : "readable in direct sun"), judgements: [verdict()], note: c.note ? "edited" : null },
        other_len_m: { kind: "fact", basis: "estimate", estimate: { value: { nominal: c.other ? 2 : 1 }, reasoning: "r" } },
      }
      if (c.mass !== "gone") entries.cell_mass_kg = { kind: "fact", basis: "estimate", estimate: { value: { nominal: c.mass === "changed" ? 6 : 5 }, reasoning: "r" } }
      const record = { same: { heads: ["h1"], code: "t:abc" }, heads: { heads: ["h2"], code: "t:abc" }, code: { heads: ["h2"], code: "t:def" }, missing: { missing: true, heads: [] } }[c.docState]
      const scan = { time: c.scanAge === "newer" ? after : before, docs: { [D]: record } }
      const ev = evaluate({ entries, scan }).byId.get("ui_readable")
      const expected = c.req === "changed" || c.mass !== "same" || (c.scanAge === "newer" && (c.docState === "code" || c.docState === "missing"))
      expect(ev.outcome.result, JSON.stringify(c)).toBe(expected ? "stale" : "met")
      expect(Boolean(ev.stale?.length), JSON.stringify(c)).toBe(expected)
    }
  })

  it("its reasons name what moved", () => {
    const entries = { ui_readable: { ...words("readable at dusk"), judgements: [verdict()] } }
    const ev = evaluate({ entries, scan: { time: after, docs: { [D]: { heads: ["h2"], code: "t:def", path: "report.md" } } } }).byId.get("ui_readable")
    expect(ev.stale).toEqual([
      { input: "cell_mass_kg", reason: "gone" },
      { input: "ui_readable", reason: "moved", was: "readable in direct sun", now: "readable at dusk" },
      { doc: D, path: "report.md", reason: "changed" },
    ])
  })
})

describe("the outcome is the latest verdict that counts", () => {
  // Every sequence of up to three verdicts drawn from a person's met, a
  // person's unmet, a verified agent's met and an unverified agent's unmet
  // (1 + 4 + 16 + 64 = 85 sequences).
  const kinds = {
    personMet: { by: { kind: "person" }, verdict: "met" },
    personUnmet: { by: { kind: "person" }, verdict: "unmet" },
    agentMet: { by: { kind: "agent", session: "automerge:fakeJudgeSession1" }, verdict: "met", verified: true },
    agentUnverified: { by: { kind: "agent", session: "automerge:fakeJudgeSession2" }, verdict: "unmet" },
  }
  const sequences = [[]]
  for (let n = 1; n <= 3; n++) for (const seq of sequences.filter((s) => s.length === n - 1)) for (const k of Object.keys(kinds)) sequences.push([...seq, k])

  it(`over all ${sequences.length} sequences`, () => {
    for (const seq of sequences) {
      const judgements = seq.map((k, i) => ({ key: `j${i + 1}`, at: [], time: T, on: null, says: "why", reads: { entries: { ui_readable: "readable in direct sun" }, docs: {} }, ...kinds[k] }))
      const outcome = evaluate({ entries: { ui_readable: { ...words("readable in direct sun"), judgements } } }).byId.get("ui_readable").outcome
      const counting = seq.filter((k) => k !== "agentUnverified")
      const expected = counting.length ? kinds[counting.at(-1)].verdict : seq.length ? "unverified" : "unjudged"
      expect(outcome.result, seq.join(",")).toBe(expected)
      if (counting.length) expect(outcome.key).toBe(`j${seq.lastIndexOf(counting.at(-1)) + 1}`)
    }
  })

  it("a person's counts as given; an agent's only when verified", () => {
    expect(counts({ by: { kind: "person" } })).toBe(true)
    expect(counts({ by: { kind: "agent", session: "s" } })).toBe(false)
    expect(counts({ by: { kind: "agent", session: "s" }, verified: false })).toBe(false)
    expect(counts({ by: { kind: "agent", session: "s" }, verified: true })).toBe(true)
  })

  it("a verdict is never a judgement to answer, and an unmet one is a problem", () => {
    const evaluation = evaluate({ entries: { ui_readable: { ...words("readable in direct sun"), judgements: [verdict({ verdict: "unmet", says: "washes out at noon", reads: { entries: { ui_readable: "readable in direct sun" }, docs: {} } })] } } })
    expect(evaluation.judgements).toEqual([])
    expect(evaluation.problems.map((p) => p.kind)).toEqual(["UNMET"])
  })
})

describe("an agent's verdict is verified against its judge session", () => {
  const S = "automerge:fakeJudgeSession1"
  const R = "automerge:fakeRegister1"
  const entry = { ...words("readable in direct sun") }
  const W = judgedWords(entry)
  const judge = (over = {}) => ({ "@patchwork": { type: "agent-session" }, delegation: { role: "judge", about: { register: R, words: { ui_readable: W } }, answer: { verdicts: [{ id: "ui_other", verdict: "unmet" }, { id: "ui_readable", verdict: "met" }] }, ...over } })
  // What can be at the verdict's session.
  const sessions = {
    none: null, // the verdict names no session
    unopenable: "throw",
    plain: {},
    notASession: { delegation: judge().delegation }, // the right shape in a document any tool can write
    worker: judge({ role: "worker" }),
    noAnswer: judge({ answer: null }),
    otherId: judge({ answer: { verdicts: [{ id: "ui_other", verdict: "met" }] } }),
    otherVerdict: judge({ answer: { verdicts: [{ id: "ui_readable", verdict: "unmet" }] } }),
    otherRegister: judge({ about: { register: "automerge:fakeRegister2", words: { ui_readable: W } } }),
    otherWords: judge({ about: { register: R, words: { ui_readable: "readable indoors" } } }),
    noAbout: judge({ about: null }),
    matches: judge(),
  }

  it("over every session and what was recorded before (24 cases)", async () => {
    for (const [name, session] of Object.entries(sessions)) {
      for (const was of [false, true]) {
        const repo = {
          find: async (url) => {
            if (session === "throw" || url !== S) throw new Error("not available")
            return { doc: () => session }
          },
        }
        const j = { key: "j1", by: { kind: "agent", session: name === "none" ? null : S }, at: [], time: T, on: null, verdict: "met", says: "ok", reads: { entries: {}, docs: {} }, words: W, ...(was ? { verified: true } : {}) }
        const entries = { ui_readable: { ...entry, judgements: [j] } }
        const out = await verifyVerdicts(repo, entries, { timeout: 1000, register: R })
        // Unreachable disproves nothing: it stays as it was. Otherwise only an
        // agent session that judged, about this register and these words,
        // whose answer holds the same verdict for the same id.
        const now = name === "unopenable" ? was : name === "matches"
        expect(out, `${name} was ${was}`).toEqual(now === was ? [] : [{ id: "ui_readable", key: "j1", verified: now }])
        if (session && session !== "throw") expect(judgeAnswered(session, "ui_readable", "met", { register: R, words: W }), name).toBe(name === "matches")
        const outcome = evaluate({ entries: { ui_readable: { ...entries.ui_readable, judgements: [{ ...j, verified: now }] } } }).byId.get("ui_readable").outcome.result
        expect(outcome, `${name} was ${was}`).toBe(now ? "met" : "unverified")
      }
    }
  })

  it("a verdict on words the requirement no longer has is stale", () => {
    const j = { key: "j1", by: { kind: "person" }, at: [], time: T, on: null, verdict: "met", says: "ok", reads: { entries: {}, docs: {} }, words: W }
    expect(evaluate({ entries: { ui_readable: { ...entry, judgements: [j] } } }).byId.get("ui_readable").outcome.result).toBe("met")
    const reworded = { ...words("readable indoors"), judgements: [j] }
    const ev = evaluate({ entries: { ui_readable: reworded } }).byId.get("ui_readable")
    expect(ev.outcome.result).toBe("stale")
    expect(ev.stale).toEqual([{ reason: "reworded" }])
  })
})

describe("code fingerprints", () => {
  it("are real only for documents with code or text; codeOf falls back to heads", () => {
    const cases = [
      [{ cells: [{ cell_type: "code", source: "x = 1" }] }, true],
      [{ "@patchwork": { type: "file" }, content: "# Report", extension: "md" }, true],
      [{ "@patchwork": { type: "assumptions" }, entries: {} }, false],
      [{ "@patchwork": { type: "agent-session" }, messages: [] }, false],
      [{ "@patchwork": { type: "file" }, content: "" }, false],
    ]
    for (const [doc, real] of cases) {
      expect(codeFingerprint(doc) !== null, JSON.stringify(doc)).toBe(real)
      expect(codeOf(doc, ["h1"])).toBe(real ? codeFingerprint(doc) : "h:h1")
    }
  })
})
