/**
 * The brief as plain data (BRIEF.md): edits and what they count, a draft
 * against the brief,
 * when a check is needed — over every small case — goal states, what a
 * pursuer and a checker are handed, and decide() working a brief's plan to a
 * fixed point.
 */

import { describe, it, expect } from "vitest"
import {
  initBrief,
  applyEdits,
  editErrors,
  diffBriefs,
  describeDiff,
  checkNeeded,
  checkStep,
  goalStates,
  GOAL_STATE,
  evaluationKey,
  recordEvaluation,
  wholeVerdicts,
  duplicateSteps,
  dropDuplicates,
  describeBrief,
  goalSlice,
} from "./brief.js"
import { initPlan, STEP, beginStep, finishStep, stepPrompt, validateSteps, reopenErrors, editErrors as stepEditErrors, keepErrors, reopenSteps } from "./plan.js"
import { decide } from "./decide.js"
import { staleSteps } from "./driver.js"

const PLAN_URL = "automerge:planA"

function briefWith(edits = []) {
  const doc = {}
  initBrief(doc, { title: "B" })
  if (edits.length) expect(applyEdits(doc, edits, { now: 1 })).toEqual([])
  return doc
}

const GOAL = { op: "add-goal", id: "g", statement: "The bank is sized", why: "so it can be bought", criteria: ["Capacity within 10% of the load", "A view shows it"] }

const step = (id, over = {}) => ({ id, title: id, prompt: "p", why: "w", where: "worker", tier: "fast", after: [], ...over })

function planOf(steps, over = {}) {
  const doc = {}
  initPlan(doc, { title: "W", goal: "G", steps: steps.map(({ status, ...s }) => s), briefUrl: "automerge:brief" })
  steps.forEach((s, i) => Object.assign(doc.steps[i], s))
  return Object.assign(doc, over)
}

describe("edits", () => {
  it("a goal starts at version 1 with numbered criteria", () => {
    const b = briefWith([GOAL])
    expect(b.goals[0]).toMatchObject({ id: "g", version: 1, status: "active", criteria: [{ id: "g.1", text: "Capacity within 10% of the load" }, { id: "g.2", text: "A view shows it" }] })
    expect(b.log).toHaveLength(1)
  })

  it("only the statement and the criteria move a goal's version; a criterion kept by its text keeps its id; an id is never used twice", () => {
    const b = briefWith([GOAL])
    applyEdits(b, [{ op: "revise-goal", id: "g", why: "a better reason" }])
    expect(b.goals[0].version).toBe(1)
    applyEdits(b, [{ op: "revise-goal", id: "g", criteria: ["A view shows it", "It costs under $4000"] }])
    expect(b.goals[0].version).toBe(2)
    expect(b.goals[0].criteria).toEqual([{ id: "g.2", text: "A view shows it" }, { id: "g.3", text: "It costs under $4000" }])
    applyEdits(b, [{ op: "revise-goal", id: "g", criteria: ["Capacity within 10% of the load", "A view shows it"] }])
    // The first criterion's words came back, under a new id: g.1 was let go.
    expect(b.goals[0].criteria.map((c) => c.id)).toEqual(["g.4", "g.2"])
    applyEdits(b, [{ op: "revise-goal", id: "g", statement: "The bank is sized" }])
    // The same statement again: nothing judged changed, so no new version.
    expect(b.goals[0].version).toBe(3)
  })

  it.each([
    ["a constraint added", [{ op: "add", kind: "constraint", id: "c", text: "LFP only" }], 1],
    ["a non-goal added", [{ op: "add", kind: "non-goal", id: "n", text: "No wiring" }], 1],
    ["a decision added", [{ op: "add", kind: "decision", id: "d", text: "12 V", why: "the boat is 12 V" }], 0],
    ["a question added and answered", [{ op: "add", kind: "question", id: "q", text: "Which charger?" }, { op: "answer", id: "q", text: "Victron" }], 0],
    ["a constraint revised to the same words", [{ op: "add", kind: "constraint", id: "c", text: "LFP only" }, { op: "revise", id: "c", text: "LFP only" }], 1],
    ["a constraint revised", [{ op: "add", kind: "constraint", id: "c", text: "LFP only" }, { op: "revise", id: "c", text: "LFP or AGM" }], 2],
    ["a constraint removed", [{ op: "add", kind: "constraint", id: "c", text: "LFP only" }, { op: "remove", id: "c" }], 2],
    ["a decision removed", [{ op: "add", kind: "decision", id: "d", text: "12 V" }, { op: "remove", id: "d" }], 0],
  ])("the frame counts changes to constraints and non-goals: %s → %i", (_, edits, frame) => {
    expect(briefWith(edits).frame).toBe(frame)
  })

  it("a list applies whole or not at all", () => {
    const b = briefWith([GOAL])
    const before = JSON.stringify(b)
    const errors = applyEdits(b, [{ op: "add", kind: "decision", id: "d", text: "12 V" }, { op: "add-goal", id: "g", statement: "again", criteria: ["x"] }])
    expect(errors).toEqual(["edit 2 (add-goal 'g'): id 'g' is already used in this brief."])
    expect(JSON.stringify(b)).toBe(before)
  })

  it.each([
    [[], "Give at least one edit."],
    [[{ op: "nope" }], "op is one of"],
    [[{ op: "add-goal", id: "x", statement: "s", criteria: [] }], "at least one criterion"],
    [[{ op: "add-goal", id: "x", statement: "s", criteria: ["a", "a"] }], "say the same thing"],
    [[{ op: "add-goal", id: "bad id", statement: "s", criteria: ["a"] }], "id must be"],
    [[{ op: "revise-goal", id: "missing", statement: "s" }], "no goal 'missing'"],
    [[{ op: "revise-goal", id: "g" }], "say what to change"],
    [[{ op: "revise", id: "g", text: "t" }], "revise-goal"],
    [[{ op: "remove", id: "g" }], "drop-goal"],
    [[{ op: "answer", id: "g", text: "t" }], "no question"],
    [[{ op: "drop-goal", id: "g" }, { op: "revise-goal", id: "g", statement: "s" }], "was dropped"],
  ])("refused: %j", (edits, message) => {
    expect(editErrors(briefWith([GOAL]), edits).join(" ")).toContain(message === "Give at least one edit." ? message : message)
  })
})

describe("a draft against the brief", () => {
  const base = () =>
    briefWith([
      GOAL,
      { op: "add", kind: "constraint", id: "c", text: "No power" },
      { op: "add", kind: "non-goal", id: "n", text: "No pool" },
      { op: "add", kind: "decision", id: "d", text: "Pavers" },
      { op: "add", kind: "question", id: "q", text: "Which corner?" },
      { op: "add", kind: "finding", id: "f", text: "Rain 600 mm", source: "https://example.com" },
    ])
  // Every edit, and what a draft that made it shows against the brief.
  const EDITS = [
    [{ op: "problem", text: "A patio" }, { marks: [["problem", "changed"]], removed: [] }],
    [{ op: "add-goal", id: "g2", statement: "Seats", criteria: ["Six seats"] }, { marks: [["goal:g2", "added"]], removed: [] }],
    [{ op: "revise-goal", id: "g", criteria: ["Within 5%"] }, { marks: [["goal:g", "changed"]], removed: [] }],
    [{ op: "drop-goal", id: "g" }, { marks: [["goal:g", "changed"]], removed: [] }],
    ...["constraint", "non-goal", "decision", "question", "finding"].map((kind) => [{ op: "add", kind, id: "x", text: "New" }, { marks: [["item:x", "added"]], removed: [] }]),
    ...["c", "n", "d", "q", "f"].map((id) => [{ op: "revise", id, text: "Other" }, { marks: [[`item:${id}`, "changed"]], removed: [] }]),
    [{ op: "answer", id: "q", text: "North-east" }, { marks: [["item:q", "changed"]], removed: [] }],
    ...[["c", "constraint", "No power"], ["n", "non-goal", "No pool"], ["d", "decision", "Pavers"], ["q", "question", "Which corner?"], ["f", "finding", "Rain 600 mm"]].map(([id, kind, text]) => [{ op: "remove", id }, { marks: [], removed: [{ key: `item:${id}`, kind, text }] }]),
  ]
  const shown = (b, d) => {
    const { marks, removed } = diffBriefs(b, d)
    return { marks: [...marks], removed }
  }

  it("nothing changed shows nothing", () => {
    expect(shown(base(), base())).toEqual({ marks: [], removed: [] })
    expect(describeDiff(base(), base())).toEqual([])
  })

  it("each edit shows as exactly its mark, and in words", () => {
    for (const [edit, expected] of EDITS) {
      const draft = base()
      expect(applyEdits(draft, [edit], { by: "automerge:lead", now: 2 })).toEqual([])
      expect(shown(base(), draft), JSON.stringify(edit)).toEqual(expected)
      expect(describeDiff(base(), draft)).toHaveLength(expected.marks.length + expected.removed.length)
    }
  })

  it("every pair: what each shows, the later edit deciding an item both touch", () => {
    const key = (e) => (e.op === "problem" ? "problem" : `${["add-goal", "revise-goal", "drop-goal"].includes(e.op) ? "goal" : "item"}:${e.id}`)
    for (const [a, ea] of EDITS) {
      for (const [b, eb] of EDITS) {
        const draft = base()
        if (editErrors(draft, [a, b]).length) continue
        applyEdits(draft, [a, b], { now: 2 })
        const got = shown(base(), draft)
        if (key(a) !== key(b)) {
          expect(new Set(got.marks.map(([k]) => k)), JSON.stringify([a, b])).toEqual(new Set([...ea.marks, ...eb.marks].map(([k]) => k)))
          const byKey = (list) => [...list].sort((x, y) => x.key.localeCompare(y.key))
          expect(byKey(got.removed)).toEqual(byKey([...ea.removed, ...eb.removed]))
        } else if (b.op === "remove") expect(got.marks.some(([k]) => k === key(a))).toBe(false)
        else expect(got.marks.find(([k]) => k === key(a))?.[1] ?? null).toBe(a.op === "add" || a.op === "add-goal" ? "added" : "changed")
      }
    }
  })
})

describe("checkNeeded, over every small case", () => {
  // Two pursuing steps × every status each, × the last check in the plan
  // (none, or one of every status and judging this exact pursuit or not), ×
  // the goal and the frame as that check began on them or changed since.
  const STATUSES = [STEP.pending, STEP.running, STEP.done, STEP.failed, STEP.cancelled]
  const CHECKS = ["none", STEP.pending, STEP.running, STEP.done, STEP.failed, STEP.cancelled]
  const cases = []
  for (const a of STATUSES) for (const b of STATUSES) for (const c of CHECKS) for (const same of [true, false]) for (const goalMoved of [false, true]) for (const frameMoved of [false, true]) cases.push([a, b, c, same, goalMoved, frameMoved])

  it.each(cases)("pursuit %s,%s · check %s · same pursuit %s · goal moved %s · frame moved %s", (a, b, c, same, goalMoved, frameMoved) => {
    const brief = briefWith([GOAL])
    const steps = [step("a", { goal: "g", status: a, version: 1 }), step("b", { goal: "g", status: b, version: 1 })]
    if (c !== "none") {
      const began = c !== STEP.pending
      // "Same": what it began on is the pursuit as it now stands — its steps, cancelled ones aside, at their versions.
      const now = Object.fromEntries([["a", a], ["b", b]].filter(([, s]) => s !== STEP.cancelled).map(([id]) => [id, 1]))
      steps.push(step("check-g-1", { kind: "check", goal: "g", after: ["a", "b"], status: c, ...(began ? { inputs: same ? now : { ...now, a: 0 }, check: { goalVersion: 1, frame: 0 } } : {}) }))
    }
    const plan = planOf(steps)
    if (goalMoved) applyEdits(brief, [{ op: "revise-goal", id: "g", statement: "Sized and bought" }])
    if (frameMoved) applyEdits(brief, [{ op: "add", kind: "constraint", id: "c", text: "LFP" }])

    // The rule, written out (BRIEF.md, *Checks*).
    const pursuit = [a, b].filter((s) => s !== STEP.cancelled)
    const done = pursuit.length > 0 && pursuit.every((s) => s === STEP.done)
    const checking = c === STEP.pending || c === STEP.running
    const judged = (c === STEP.done || c === STEP.failed) && same && !goalMoved && !frameMoved
    const expected = done && !checking && !judged
    const need = checkNeeded(brief, plan, "g")
    expect(!!need).toBe(expected)
    if (need) expect(need.after).toEqual(["a", "b"].filter((id, i) => [a, b][i] !== STEP.cancelled))
    // Asked by hand: the same, whatever was judged.
    expect(!!checkNeeded(brief, plan, "g", { force: true })).toBe(done && !checking)
  })

  it("a dropped goal, or one nothing pursues, needs none", () => {
    const brief = briefWith([GOAL])
    expect(checkNeeded(brief, planOf([step("a", { status: STEP.done, version: 1 })]), "g")).toBeNull()
    applyEdits(brief, [{ op: "drop-goal", id: "g" }])
    expect(checkNeeded(brief, planOf([step("a", { goal: "g", status: STEP.done, version: 1 })]), "g")).toBeNull()
  })

  it("a pursuing step that is out of date holds the check", () => {
    const brief = briefWith([GOAL])
    const plan = planOf([step("x", { status: STEP.done, version: 2 }), step("a", { goal: "g", status: STEP.done, version: 1, after: ["x"], inputs: { x: 1 } })])
    expect(checkNeeded(brief, plan, "g")).toBeNull()
  })
})

describe("check steps in the plan", () => {
  it("are the driver's: not counted toward the step limit, never edited, reopened, kept or cascaded into", () => {
    const plan = planOf([step("a", { goal: "g", status: STEP.done, version: 1 }), step("check-g-1", { kind: "check", goal: "g", after: ["a"], status: STEP.done, inputs: { a: 1 } })])
    plan.limits.steps = 2
    expect(validateSteps(plan, [step("b")])).toEqual([])
    expect(reopenErrors(plan, ["check-g-1"])[0]).toContain("never continued")
    expect(stepEditErrors(plan, [{ id: "check-g-1", title: "x" }])[0]).toContain("not edited")
    expect(keepErrors(plan, ["check-g-1"])[0]).toContain("fresh one")
    const { reopened } = reopenSteps(plan, ["a"], { note: "n", cascade: true })
    expect(reopened).toEqual(["a"])
    expect(plan.steps[1].status).toBe(STEP.done)
    // And its being out of date is nobody's news: a fresh one replaces it.
    expect(staleSteps(plan)).toEqual([])
  })

  it("a goal is refused on a research step", () => {
    expect(validateSteps(planOf([]), [step("r", { access: "web", goal: "g" })])[0]).toContain("research step")
  })

  it("a later duplicate of an id is dropped, the first kept", () => {
    const plan = planOf([step("a"), step("c", { title: "first" }), step("c", { title: "second" })])
    expect(duplicateSteps(plan)).toEqual([2])
    expect(dropDuplicates(plan)).toBe(true)
    expect(plan.steps.map((s) => s.title)).toEqual(["a", "first"])
  })
})

describe("what a pursuer and a checker are handed", () => {
  const brief = briefWith([GOAL, { op: "problem", text: "A boat needs a battery bank" }, { op: "add", kind: "constraint", id: "c", text: "LFP only" }, { op: "add", kind: "non-goal", id: "n", text: "No wiring" }, { op: "add", kind: "decision", id: "d", text: "12 V", why: "the boat is" }])

  it("a pursuer: its own prompt, then the problem, its goal, the criteria, the frame", () => {
    const plan = planOf([step("a", { goal: "g", prompt: "THE LEAD'S WORDS" })])
    const text = stepPrompt(plan, plan.steps[0], { brief })
    expect(text).toContain("THE LEAD'S WORDS")
    expect(text).toContain(goalSlice(brief, brief.goals[0]))
    for (const s of ["A boat needs a battery bank", "g.1: Capacity within 10% of the load", "LFP only", "No wiring", "12 V (because the boat is)"]) expect(text).toContain(s)
  })

  it("a checker: written from the brief and what was made, and no word of the lead's", () => {
    const plan = planOf([step("a", { goal: "g", prompt: "THE LEAD'S WORDS", status: STEP.done, version: 1, result: "I sized it" })])
    const check = checkStep(plan, brief.goals[0], { after: ["a"] })
    plan.steps.push(check)
    const text = stepPrompt(plan, check, { brief, produced: [{ stepId: "a", title: "a", documents: [{ url: "automerge:doc1", name: "Sizing" }], result: "I sized it" }] })
    expect(text).not.toContain("THE LEAD'S WORDS")
    expect(text).not.toContain(plan.goal)
    for (const s of ["g.1: Capacity within 10% of the load", "g.2: A view shows it", "LFP only", "Sizing: automerge:doc1", "> I sized it", "not evidence", "goal_verdict"]) expect(text).toContain(s)
  })
})

describe("goal states", () => {
  const brief = () => briefWith([GOAL])
  const evaluate = (b, stepId, over = {}) =>
    recordEvaluation(b, evaluationKey(PLAN_URL, stepId), { goal: "g", goalVersion: 1, frame: 0, inputs: { a: 1 }, verdicts: [{ criterion: "g.1", met: "yes", evidence: "e" }, { criterion: "g.2", met: "yes", evidence: "e" }], ...over })
  const stateOf = (b, steps) => goalStates(b, [{ url: PLAN_URL, plan: planOf(steps) }]).get("g").state
  const done = step("a", { goal: "g", status: STEP.done, version: 1 })
  const checked = (status = STEP.done) => step("check-g-1", { kind: "check", goal: "g", after: ["a"], status, inputs: { a: 1 } })

  it.each([
    ["nothing pursues it", [], GOAL_STATE.open],
    ["a step pursues it", [step("a", { goal: "g", status: STEP.running })], GOAL_STATE.pursuing],
    ["a pursuing step failed", [step("a", { goal: "g", status: STEP.failed })], GOAL_STATE.failed],
    ["done, not checked", [done], GOAL_STATE.unchecked],
    ["being checked", [done, checked(STEP.running)], GOAL_STATE.checking],
    ["the check failed", [done, checked(STEP.failed)], GOAL_STATE.unchecked],
    ["checked, its verdict not yet recorded", [done, checked()], GOAL_STATE.checking],
  ])("%s → %s", (_, steps, state) => {
    expect(stateOf(brief(), steps)).toBe(state)
  })

  it("met when every criterion is, unmet when one is not or is unclear", () => {
    const b = brief()
    evaluate(b, "check-g-1")
    expect(stateOf(b, [done, checked()])).toBe(GOAL_STATE.met)
    const c = brief()
    evaluate(c, "check-g-1", { verdicts: [{ criterion: "g.1", met: "yes", evidence: "" }, { criterion: "g.2", met: "unclear", evidence: "" }] })
    expect(stateOf(c, [done, checked()])).toBe(GOAL_STATE.unmet)
  })

  it.each([
    ["the goal revised", (b) => applyEdits(b, [{ op: "revise-goal", id: "g", criteria: ["Something else"] }]), [done, checked()]],
    ["a constraint added", (b) => applyEdits(b, [{ op: "add", kind: "constraint", id: "c", text: "LFP" }]), [done, checked()]],
    ["the work redone", () => {}, [step("a", { goal: "g", status: STEP.done, version: 2 }), checked()]],
    ["more work added and done", () => {}, [done, step("b", { goal: "g", status: STEP.done, version: 1 }), checked()]],
  ])("stale once %s", (_, change, steps) => {
    const b = brief()
    evaluate(b, "check-g-1")
    change(b)
    expect(stateOf(b, steps)).toBe(GOAL_STATE.stale)
  })

  it("a dropped goal is dropped, whatever its plans say", () => {
    const b = brief()
    applyEdits(b, [{ op: "drop-goal", id: "g" }])
    expect(stateOf(b, [step("a", { goal: "g", status: STEP.running })])).toBe(GOAL_STATE.dropped)
  })

  it("the brief as the lead reads it names each goal's state and verdicts", () => {
    const b = brief()
    evaluate(b, "check-g-1")
    const text = describeBrief(b, "automerge:brief", [{ url: PLAN_URL, plan: planOf([done, checked()]) }])
    expect(text).toContain("[met] g (v1): The bank is sized")
    expect(text).toContain("g.1: Capacity within 10% of the load → yes")
  })
})

describe("verdicts made whole", () => {
  it("one per criterion asked, in order; unknown ones left out, missing ones unclear", () => {
    const criteria = [{ id: "g.1" }, { id: "g.2" }]
    expect(wholeVerdicts(criteria, { verdicts: [{ criterion: "g.9", met: "yes", evidence: "x" }, { criterion: "g.2", met: "no", evidence: "short" }] })).toEqual([
      { criterion: "g.1", met: "unclear", evidence: "No verdict was given on this criterion." },
      { criterion: "g.2", met: "no", evidence: "short" },
    ])
    expect(wholeVerdicts(criteria, null).every((v) => v.met === "unclear")).toBe(true)
  })

  it("recorded once", () => {
    const b = briefWith([GOAL])
    expect(recordEvaluation(b, "k", { verdicts: [] })).toBe(true)
    expect(recordEvaluation(b, "k", { verdicts: [{}] })).toBe(false)
    expect(b.evaluations.k.verdicts).toEqual([])
  })
})

describe("decide, working a brief's plan", () => {
  const sessionOf = (over = {}) => ({ status: "idle", usage: null, requests: [], outcome: { state: "running" }, ...over })

  it("a pursuit finishing adds a check on that tick and starts it on the next; its verdict is recorded; then nothing more", () => {
    const brief = briefWith([GOAL])
    let plan = planOf([step("a", { goal: "g", status: STEP.running, sessionUrl: "automerge:sa" })], { status: "running" })
    const obs = (sessions) => ({ sessions, brief, planUrl: PLAN_URL })

    // Tick 1: a finishes; a check is added, not started.
    let actions = decide(plan, obs({ "automerge:sa": sessionOf({ outcome: { state: "done", result: "sized" } }) }), 10)
    expect(actions.map((x) => x.type)).toEqual(["finish", "waiting", "shareGrants", "fileSources", "check", "report"])
    const added = actions.find((x) => x.type === "check").step
    expect(added).toMatchObject({ id: "check-g-1", kind: "check", goal: "g", after: ["a"], tier: "deep", where: "worker" })
    finishStep(plan, "a", { result: "sized", now: 10 })
    plan.steps.push(added)

    // Tick 2: it starts.
    actions = decide(plan, obs({ "automerge:sa": sessionOf({ status: "idle" }) }), 11)
    expect(actions.filter((x) => x.type === "start")).toEqual([{ type: "start", stepId: "check-g-1" }])
    beginStep(plan, "check-g-1", { session: { url: "automerge:sc" }, now: 11 })
    plan.steps[1].check = { goalVersion: 1, frame: 0 }

    // Tick 3: it finishes with a verdict; recorded against what it began on.
    const verdict = { verdicts: [{ criterion: "g.1", met: "yes", evidence: "e1" }, { criterion: "g.2", met: "no", evidence: "e2" }], summary: "half" }
    actions = decide(plan, obs({ "automerge:sa": sessionOf(), "automerge:sc": sessionOf({ outcome: { state: "done", result: "done" }, verdict, check: { goal: "g", criteria: brief.goals[0].criteria } }) }), 12)
    const evaluation = actions.find((x) => x.type === "evaluation")
    expect(evaluation.key).toBe(evaluationKey(PLAN_URL, "check-g-1"))
    expect(evaluation.evaluation).toMatchObject({ goal: "g", goalVersion: 1, frame: 0, inputs: { a: 1 }, summary: "half", sessionUrl: "automerge:sc" })
    expect(evaluation.evaluation.verdicts.map((v) => v.met)).toEqual(["yes", "no"])
    expect(actions.some((x) => x.type === "check")).toBe(false)
    expect(actions.some((x) => x.type === "settle")).toBe(true)
    finishStep(plan, "check-g-1", { result: "done", now: 12 })
    recordEvaluation(brief, evaluation.key, evaluation.evaluation)
    expect(goalStates(brief, [{ url: PLAN_URL, plan }]).get("g").state).toBe(GOAL_STATE.unmet)

    // A fixed point: nothing has changed, so nothing is added.
    plan.status = "running"
    expect(decide(plan, obs({}), 13).some((x) => x.type === "check")).toBe(false)

    // The goal revised: one fresh check, once.
    applyEdits(brief, [{ op: "revise-goal", id: "g", criteria: ["Capacity within 10% of the load"] }])
    actions = decide(plan, obs({}), 14)
    expect(actions.filter((x) => x.type === "check").map((x) => x.step.id)).toEqual(["check-g-2"])
  })

  it("a check that ends without a verdict is recorded unclear", () => {
    const brief = briefWith([GOAL])
    const plan = planOf([step("a", { goal: "g", status: STEP.done, version: 1 }), step("check-g-1", { kind: "check", goal: "g", after: ["a"], status: STEP.running, sessionUrl: "automerge:sc", inputs: { a: 1 }, check: { goalVersion: 1, frame: 0 } })], { status: "running" })
    const actions = decide(plan, { brief, planUrl: PLAN_URL, sessions: { "automerge:sc": sessionOf({ outcome: { state: "done", result: "" }, verdict: null, check: { criteria: brief.goals[0].criteria } }) } }, 5)
    const { evaluation } = actions.find((x) => x.type === "evaluation")
    expect(evaluation.verdicts.map((v) => v.met)).toEqual(["unclear", "unclear"])
    expect(evaluation.summary).toContain("without giving a verdict")
  })

  it("a plan with no brief adds no checks, whatever its steps say", () => {
    const plan = planOf([step("a", { goal: "g", status: STEP.done, version: 1 })], { status: "running", briefUrl: null })
    expect(decide(plan, { brief: briefWith([GOAL]), planUrl: PLAN_URL, sessions: {} }, 1).some((x) => x.type === "check")).toBe(false)
  })

  it("two steps of one id are put right first", () => {
    const plan = planOf([step("a"), step("a")], { status: "running" })
    expect(decide(plan, {}, 1)[0]).toEqual({ type: "dedupe" })
  })
})
