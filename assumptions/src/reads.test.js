/**
 * A model result is judged by what its run read and what it writes, never by
 * the register's version as a whole. Each rule is pinned over a finite space
 * of cases, every combination checked:
 *
 *   1. A run is never made stale by a write outside its read set. It is stale
 *      exactly when a value it read is now different beyond its tolerance;
 *      and whenever it is, Automerge's diffPath over that value is non-empty,
 *      so the value comparison alone gives "diffPath non-empty AND value
 *      differs". With the heads it read at gone from the history (a shallow
 *      copy), diffPath says "maybe changed" and the value still decides.
 *   2. A run whose read set meets its write set is reported as a cycle, and
 *      what it reads of its own writes never makes it stale. The write set is
 *      what an export for that document leaves out.
 *   3. A check writes only what changes a value or a verdict: a run read
 *      again with the same result, values read and code records nothing, and
 *      a scan whose documents moved only in heads, times or fingerprints is
 *      not saved. So a model that re-renders on every change to the register,
 *      and writes each time, and the register's check on every change to the
 *      model, go quiet.
 */

import { describe, expect, it } from "vitest"
import * as A from "@automerge/automerge"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { checkFolder, runsToRead, worthSaving, writeModel } from "./check.js"
import { AssumptionsDatatype } from "./datatype.js"
import { evaluate, materialize, writeSet } from "./register.js"
import { plainValue } from "./values.js"
import { runKeyOf } from "./where.js"

await initSubduction()

const subsets = (items) => Array.from({ length: 1 << items.length }, (_, mask) => items.filter((_, i) => mask & (1 << i)))
const estimate = (nominal) => ({ basis: "estimate", estimate: { value: { nominal }, reasoning: "r" } })
const settled = (entries) => {
  const d = { entries }
  materialize(d, evaluate(d))
  return d
}

describe("1. a run is stale only when a value it read moved beyond its tolerance", () => {
  const MODEL = "automerge:2ModelDocumentMadeUpForTests"
  // What happens to an entry after the run read the register: a value written
  // again unchanged, moved within the model's 5% tolerance, moved beyond it,
  // or moved away and back.
  const KINDS = { same: [100], within: [102], beyond: [110], away_and_back: [110, 100] }
  const base = () =>
    settled({
      in_a: { ...estimate(100), note: "first" },
      in_b: estimate(100),
      in_c: estimate(100),
      out_m: { basis: "model", model: { url: MODEL, name: "M", tolerance: 0.05, inputs: {}, value: { nominal: 100 } } },
      out_f: { basis: "formula", formula: "out_m * 2" },
    })

  // Which of in_a, in_b the run read × which of in_a, in_b, in_c and its own
  // result were written after × how × the note of in_a edited or not × the
  // heads it read at kept in the history or not × the read set recorded by a
  // run record or declared as inputs.
  const cases = []
  for (const mode of ["run record", "declared"])
    for (const read of subsets(["in_a", "in_b"]))
      for (const touched of subsets(["in_a", "in_b", "in_c", "out_m"]))
        for (const kind of Object.keys(KINDS)) for (const note of [false, true]) for (const history of ["kept", "gone"]) cases.push({ mode, read, touched, kind, note, history })

  it(`holds for all ${cases.length} cases, and agrees with diffPath`, () => {
    const saved = A.save(A.from(base()))
    for (const c of cases) {
      const name = JSON.stringify(c)
      let doc = A.load(saved)
      const heads = A.getHeads(doc)
      const values = Object.fromEntries(c.read.map((id) => [id, plainValue(doc.entries[id].value)]))
      // The run's record: a run record keeps what it read, with the heads; a
      // declared run's inputs are its read set. A run record that read less
      // than was declared read only what it read (in_c is declared, unread).
      doc = A.change(doc, (d) => {
        const m = d.entries.out_m.model
        if (c.mode === "run record") {
          m.reads = [{ heads, whole: null, values }]
          m.inputs = { ...values, in_c: { nominal: 100 } }
        } else m.inputs = values
        m.value = { nominal: 101 }
      })
      // Each write as the register makes it: the entry and the value it
      // stores (and for the run's own result, the formula computed from it).
      for (const id of c.touched) {
        for (const v of KINDS[c.kind]) {
          doc = A.change(doc, (d) => {
            if (id === "out_m") {
              d.entries.out_m.model.value.nominal = v
              d.entries.out_f.value.nominal = 2 * v
            } else d.entries[id].estimate.value.nominal = v
            d.entries[id].value.nominal = v
          })
        }
      }
      if (c.note) doc = A.change(doc, (d) => (d.entries.in_a.note = "second"))
      if (c.history === "gone") doc = A.from(A.toJS(doc))

      const ev = evaluate(doc).byId.get("out_m")
      const expected = c.read.filter((id) => c.touched.includes(id) && c.kind === "beyond").sort()
      const movedReads = (ev.stale ?? []).filter((s) => s.reason === "moved").map((s) => s.input).sort()
      expect(movedReads, name).toEqual(expected)
      expect(Boolean(ev.stale), name).toBe(expected.length > 0)
      expect(ev.cycle, name).toBeUndefined()

      // diffPath over each value read: non-empty whenever it moved; empty for
      // one nothing wrote (writes elsewhere don't reach it); non-empty ("maybe
      // changed") when the heads it was read at aren't in the history, where
      // the value comparison above still decided.
      for (const id of c.read) {
        const patches = A.diffPath(doc, ["entries", id, "value"], heads, A.getHeads(doc))
        if (movedReads.includes(id)) expect(patches.length, name).toBeGreaterThan(0)
        if (c.history === "gone") expect(patches.length, name).toBeGreaterThan(0)
        else if (!c.touched.includes(id)) expect(patches, name).toEqual([])
      }
    }
  }, 60_000)
})

describe("2. a run that reads what it writes is a cycle, and its own writes never make it stale", () => {
  const D = "automerge:3OneModelDocumentMadeUp"
  const E = "automerge:4AnotherModelDocumentMadeUp"
  const base = () =>
    settled({
      k_k: estimate(1),
      u_u: estimate(1),
      r_one: { basis: "model", model: { url: D, inputs: {}, value: { nominal: 10 } } },
      r_two: { basis: "model", model: { url: D, inputs: {}, value: { nominal: 20 } } },
      f_one: { basis: "formula", formula: "r_one + k_k" },
      f_two: { basis: "formula", formula: "f_one * 2" },
      c_ok: { basis: "check", check: "f_two < 1000" },
      o_m: { basis: "model", model: { url: E, inputs: { r_one: { nominal: 10 } }, value: { nominal: 5 } } },
    })
  const WRITES_D = ["c_ok", "f_one", "f_two", "r_one", "r_two"]

  it("the write set is a document's results and everything computed from them, and is what its export leaves out", () => {
    const d = base()
    expect([...writeSet(d.entries, [D])].sort()).toEqual(WRITES_D)
    expect([...writeSet(d.entries, [`${E}#somewhere`])].sort()).toEqual(["o_m"])
    const exported = (url) => Object.keys(JSON.parse(AssumptionsDatatype.asSource(d, "json", { for: url }))).filter((k) => !k.startsWith("_")).sort()
    expect(exported(D)).toEqual(["k_k", "o_m", "u_u"])
    expect(exported(E)).toEqual(["f_one", "f_two", "k_k", "r_one", "r_two", "u_u"])
  })

  it("over every formula graph on a model and three formulas, the write set is exactly what reaches the model", () => {
    const formulas = ["f_a", "f_b", "f_c"]
    const choices = formulas.map((f) => ["m_m", ...formulas].filter((x) => x !== f))
    // Each formula reads any subset of the model and the other formulas: 8 × 8 × 8 graphs.
    for (const a of subsets(choices[0]))
      for (const b of subsets(choices[1]))
        for (const c of subsets(choices[2])) {
          const reads = { f_a: a, f_b: b, f_c: c }
          const entries = { m_m: { basis: "model", model: { url: D, inputs: {}, value: { nominal: 1 } } } }
          for (const f of formulas) entries[f] = { basis: "formula", formula: ["1", ...reads[f]].join(" + ") }
          const reaches = new Set(["m_m"])
          for (let grew = true; grew; ) {
            grew = false
            for (const f of formulas) if (!reaches.has(f) && reads[f].some((x) => reaches.has(x))) grew = reaches.add(f)
          }
          const name = JSON.stringify(reads)
          expect([...writeSet(entries, [D])].sort(), name).toEqual([...reaches].sort())
          const exported = Object.keys(JSON.parse(AssumptionsDatatype.asSource({ entries }, "json", { for: D }))).filter((k) => !k.startsWith("_"))
          expect(exported.filter((id) => reaches.has(id)), name).toEqual([])
        }
  })

  // Which entries r_two's run read × whether it said so in a run record (a
  // raw read of the document) or declared them as inputs.
  const READABLE = ["r_one", "f_one", "f_two", "k_k", "u_u", "o_m"]
  const cases = []
  for (const read of subsets(READABLE)) for (const mode of ["run record", "declared"]) cases.push({ read, mode })

  it(`reports exactly the reads of its own writes, over all ${cases.length} cases, and its own next write never makes it stale`, () => {
    for (const c of cases) {
      const name = JSON.stringify(c)
      const d = base()
      const values = Object.fromEntries(c.read.map((id) => [id, plainValue(d.entries[id].value)]))
      if (c.mode === "run record") d.entries.r_two.model.reads = [{ heads: ["h"], whole: "document", values }]
      else d.entries.r_two.model.inputs = values
      materialize(d, evaluate(d))
      // A declared input that is a result of the same document was given by
      // the run, not read: it can't close a cycle. A raw read of it can.
      const loops = c.read.filter((id) => WRITES_D.includes(id) && (c.mode === "run record" || id !== "r_one")).sort()
      const reads = c.read.filter((id) => !loops.includes(id))
      let evaluation = evaluate(d)
      expect(evaluation.byId.get("r_two").cycle?.reads ?? [], name).toEqual(loops)
      expect(evaluation.problems.some((p) => p.kind === "CYCLE" && p.id === "r_two"), name).toBe(loops.length > 0)

      // The document runs again and gives a new r_one, which moves f_one and
      // f_two with it. None of that makes r_two stale through a read of its
      // own writes. What does: r_one as a given input (a result of its own
      // run it was computed from moved), and o_m, which another model
      // computed from r_one and is stale now, so it has to run first (a loop
      // across two documents, settled by re-running them in turn).
      d.entries.r_one.model.value = { nominal: 50 }
      materialize(d, evaluate(d))
      evaluation = evaluate(d)
      const stale = (evaluation.byId.get("r_two").stale ?? []).map((s) => `${s.input} ${s.reason}`).sort()
      // (A result is stale for its own reads first; only one that isn't takes the staleness of what it rests on.)
      const expected = reads.includes("r_one") ? ["r_one moved"] : reads.includes("o_m") ? ["o_m stale"] : []
      expect(stale, name).toEqual(expected)
    }
  })
})

describe("3. a check writes only what changes a value or a verdict", () => {
  const R = "automerge:5RegisterMadeUpForTests"
  const N = "automerge:6NotebookMadeUpForTests"
  const register = (inA) => ({
    in_a: { basis: "estimate", estimate: { value: { nominal: inA } }, value: { nominal: inA } },
    out_m: { basis: "model", model: { url: N, inputs: { in_a: null } } },
  })
  // The register at the heads a run read it at: h1 and h2 hold the same
  // in_a, h3 a different one.
  const registerAt = (heads) => register(heads[0] === "h3" ? 110 : 100)
  const recorded = {
    in_a: { basis: "estimate", estimate: { value: { nominal: 100 } }, value: { nominal: 100 } },
    out_m: {
      basis: "model",
      model: { url: N, name: "nb", tolerance: 0, value: { nominal: 60 }, inputs: { in_a: { nominal: 100 } }, ran: { [N]: { heads: ["n1"], code: "c1", runKey: "k1" } }, ranAt: "t1", reads: [{ heads: ["h1"], whole: null, values: { in_a: { nominal: 100 } } }] },
    },
  }
  const MOVES = ["runKey", "documentHeads", "scanTime", "readHeads", "result", "valueRead", "code"]
  const SUBSTANCE = ["result", "valueRead", "code"]

  it("reads a run again only when it is new, and records it only when its result, the values it read or its code moved", () => {
    for (const moved of subsets(MOVES)) {
      const has = (m) => moved.includes(m)
      const runKey = has("runKey") ? "k2" : "k1"
      const readAt = has("valueRead") ? "h3" : has("readHeads") ? "h2" : "h1"
      const scan = {
        time: has("scanTime") ? "t3" : "t2",
        at: ["r9"],
        docs: {
          [N]: {
            path: "nb.ipynb",
            heads: has("documentHeads") ? ["n2"] : ["n1"],
            code: has("code") ? "c2" : "c1",
            runKey,
            outputs: [{ id: "out_m", value: { nominal: has("result") ? 61 : 60 }, part: "cell 1", line: 1, text: "" }],
            run: { status: "ok", finished: "t", by: "agent", outputs: runKey, startHeads: ["n0"], imports: [], reads: [{ docUrl: R, heads: [readAt], as: "json", paths: [["in_a"]] }] },
            hits: [],
            assigns: [],
          },
        },
      }
      const runs = runsToRead({ entries: recorded }, scan, evaluate({ entries: recorded }), { registerUrl: R, registerAt })
      expect(runs.length, moved.join("+") || "nothing").toBe(has("runKey") && SUBSTANCE.some(has) ? 1 : 0)
    }
  })

  it("writes a record field by field: the same record again is no change, and a moved value read rewrites that value", () => {
    let doc = A.from({ entries: JSON.parse(JSON.stringify(recorded)) })
    const model = JSON.parse(JSON.stringify(recorded.out_m.model))
    const heads = A.getHeads(doc)
    doc = A.change(doc, (d) => writeModel(d.entries.out_m, model))
    expect(A.getHeads(doc)).toEqual(heads)
    model.reads[0] = { heads: ["h3"], whole: null, values: { in_a: { nominal: 110 } } }
    const before = A.getHeads(doc)
    doc = A.change(doc, (d) => writeModel(d.entries.out_m, model))
    expect(A.toJS(doc).entries.out_m.model).toEqual(model)
    const touched = A.diff(doc, before, A.getHeads(doc)).map((p) => p.path.join("."))
    expect(touched.every((p) => p.startsWith("entries.out_m.model.reads.0.")), touched.join(" ")).toBe(true)
    // A record without reads (recorded by hand) drops them.
    const { reads, ...byHand } = model
    doc = A.change(doc, (d) => writeModel(d.entries.out_m, byHand))
    expect("reads" in A.toJS(doc).entries.out_m.model).toBe(false)
  })

  const record = () => ({
    path: "nb.ipynb",
    heads: ["n1"],
    code: "c1",
    runKey: "k1",
    outputs: [{ id: "out_m", value: { nominal: 60 }, part: "cell 1", line: 1, text: "out_m 60" }],
    export: false,
    hits: [{ id: "in_a", use: "model", part: "cell 1", line: 1, text: "r.in_a" }],
    assigns: [],
    run: { status: "ok", finished: "t1", by: "agent", outputs: "k1", startHeads: ["n0"], imports: [{ docUrl: R, heads: ["h1"], as: "hook" }], reads: [{ docUrl: R, heads: ["h1"], as: "json", paths: [["in_a"]] }] },
  })
  const BOOKKEEPING = {
    heads: (r) => (r.heads = ["n2"]),
    runKey: (r) => (r.runKey = "k2"),
    finished: (r) => (r.run.finished = "t2"),
    fingerprint: (r) => (r.run.outputs = "k2"),
    startHeads: (r) => (r.run.startHeads = ["n1"]),
    importHeads: (r) => (r.run.imports[0].heads = ["h2"]),
    readHeads: (r) => (r.run.reads[0].heads = ["h2"]),
  }
  const MEANING = {
    code: (r) => (r.code = "c2"),
    output: (r) => (r.outputs[0].value = { nominal: 61 }),
    uses: (r) => r.hits.push({ id: "in_b", use: "model", part: "cell 1", line: 2, text: "r.in_b" }),
    status: (r) => (r.run.status = "error"),
    paths: (r) => r.run.reads[0].paths.push(["in_b"]),
  }

  it("saves a quiet rescan exactly when a document says something new, never for heads, times or fingerprints", () => {
    const all = { ...BOOKKEEPING, ...MEANING }
    const names = Object.keys(all)
    const previous = { time: "t", docs: { [N]: record() } }
    for (const chosen of subsets(names)) {
      const now = record()
      for (const n of chosen) all[n](now)
      expect(worthSaving(previous, { time: "t", docs: { [N]: now } }, {}), chosen.join("+") || "nothing").toBe(chosen.some((n) => n in MEANING))
    }
  })
})

describe("3, end to end: a model that writes on every change to the register, and the register's check on every change to the model, go quiet", () => {
  // Deterministic rounds of both sides reacting to each other: the model to
  // any change to the register (the worst reader, with no guard of its own),
  // the register's quiet check to any change to the model.
  async function settle(repo, register, model, rerun, rounds = 8) {
    let seenRegister = null
    let seenModel = null
    const writes = []
    for (let round = 0; round < rounds; round++) {
      if (register.heads().join() !== seenRegister) {
        seenRegister = register.heads().join()
        rerun()
      }
      if (model.heads().join() !== seenModel) {
        seenModel = model.heads().join()
        const before = register.heads().join()
        await checkFolder(register, repo, { quiet: true })
        if (register.heads().join() !== before) writes.push(round)
      }
    }
    return writes
  }
  const make = (repo, value) => {
    const handle = repo.create()
    handle.change((d) => Object.assign(d, value))
    return handle
  }
  const newRegister = (repo, modelUrl) =>
    make(repo, {
      "@patchwork": { type: "assumptions" },
      title: "R",
      scope: null,
      scan: null,
      entries: settled({
        in_a: estimate(100),
        out_m: { basis: "model", model: { url: modelUrl, name: "model", tolerance: 0, inputs: { in_a: null }, value: { nominal: 1 } } },
        out_f: { basis: "formula", formula: "out_m * 2" },
      }).entries,
    })
  const valueIn = (text, id) => Number(text.match(new RegExp(`^${id} = ([^;\\s]+)`, "m"))?.[1])

  it("an OpenSCAD-like model that keeps a new run (new time, new heads) on every render", async () => {
    const repo = new Repo({ network: [] })
    const model = make(repo, { "@patchwork": { type: "openscad" }, source: "include <register.scad>\nout_m = in_a / 2;\necho(out_m = out_m);" })
    const register = newRegister(repo, model.url)
    let n = 0
    const render = () => {
      const text = AssumptionsDatatype.asSource(register.doc(), "scad", { for: model.url })
      expect(text).not.toMatch(/^out_(m|f) =/m)
      const heads = [...model.heads()]
      n++
      model.change((d) => (d.lastRun = { at: `2026-11-30T10:00:0${n % 10}Z`, heads, ok: true, logs: [`ECHO: out_m = ${valueIn(text, "in_a") / 2}`], elapsedMillis: 100 + n, input: "s" }))
    }
    expect(await settle(repo, register, model, render)).toEqual([0])
    expect(register.doc().entries.out_m.value.nominal).toBe(50)
    expect(register.doc().entries.out_f.value.nominal).toBe(100)
    expect(register.doc().entries.out_m.stale ?? null).toBeNull()

    // A person moves in_a: the model renders it, the register reads it, and both go quiet again.
    register.change((d) => {
      d.entries.in_a.estimate.value.nominal = 120
      materialize(d, evaluate(d))
    })
    expect(register.doc().entries.out_m.stale).toEqual([{ input: "in_a", reason: "moved" }])
    expect(await settle(repo, register, model, render)).toEqual([0])
    expect(register.doc().entries.out_m.value.nominal).toBe(60)
    expect(register.doc().entries.out_m.stale ?? null).toBeNull()
  })

  it("a linked notebook that reruns on every change to the register, importing it whole, with a new run record each time", async () => {
    const repo = new Repo({ network: [] })
    const model = make(repo, {
      "@patchwork": { type: "jupyter-notebook" },
      cells: [{ cell_type: "code", source: "import register as r\nprint('out_m', r.in_a / 2)", execution_count: 0, outputs: [] }],
      metadata: { patchwork: {} },
    })
    const register = newRegister(repo, model.url)
    let count = 0
    const rerun = () => {
      const startHeads = [...model.heads()]
      const readAt = [...register.heads()]
      const text = AssumptionsDatatype.asSource(register.doc(), "py", { for: model.url })
      expect(text).not.toMatch(/^out_(m|f) =/m)
      model.change((d) => {
        d.cells[0].execution_count = ++count
        d.cells[0].outputs = [{ output_type: "stream", name: "stdout", text: `out_m ${valueIn(text, "in_a") / 2}\n` }]
      })
      const outputs = runKeyOf(model.doc())
      const finishHeads = [...model.heads()]
      model.change((d) => {
        d.metadata.patchwork.run = { at: `t${count}`, finished: `t${count}`, status: "ok", by: "agent", cells: ["c1"], kernel: "fresh", code: "x", outputs, startHeads, finishHeads, imports: [{ name: "r", docUrl: register.url, title: "R", heads: readAt, as: "hook", type: "assumptions", hash: "h" }], reads: [] }
      })
    }
    expect(await settle(repo, register, model, rerun)).toEqual([0])
    let entry = register.doc().entries.out_m
    expect(entry.value.nominal).toBe(50)
    // It read the export whole: every entry the export gave it, its own writes left out.
    expect(entry.model.reads).toEqual([{ heads: expect.any(Array), whole: "export", values: { in_a: { nominal: 100 } } }])
    expect(entry.stale ?? null).toBeNull()

    register.change((d) => {
      d.entries.in_a.estimate.value.nominal = 120
      materialize(d, evaluate(d))
    })
    expect(await settle(repo, register, model, rerun)).toEqual([0])
    entry = register.doc().entries.out_m
    expect(entry.value.nominal).toBe(60)
    expect(entry.model.reads[0].values).toEqual({ in_a: { nominal: 120 } })
    expect(entry.stale ?? null).toBeNull()

    // A run that read the register at heads it doesn't have (it was replaced
    // by a shallow copy since, say): what it read can't be told, so its result
    // is stale until it runs again, and the check doesn't stop on it.
    const elsewhere = make(repo, { other: true })
    const realHeads = register.heads
    register.heads = () => [...elsewhere.heads()]
    rerun()
    register.heads = realHeads
    model.change((d) => (d.cells[0].outputs[0].text = "out_m 61\n"))
    model.change((d) => (d.metadata.patchwork.run.outputs = runKeyOf(model.doc())))
    await checkFolder(register, repo, { quiet: true })
    entry = register.doc().entries.out_m
    expect(entry.value.nominal).toBe(61)
    expect(entry.model.reads).toEqual([{ heads: [...elsewhere.heads()], whole: "export", values: null }])
    expect(entry.stale).toEqual([{ reason: "unread" }])
    expect(evaluate(register.doc()).problems.find((p) => p.id === "out_m")?.text).toMatch(/isn't in the register's history/)
  })
})
