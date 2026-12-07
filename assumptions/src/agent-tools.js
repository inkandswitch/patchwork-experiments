/**
 * The register's methods (the datatype interface, INTERFACES.md): each is
 * `(handle, args, ctx)` on a register, or `(args, ctx)` for `create`.
 *
 * Their descriptions and schemas live in ../index.js as plain JSON (the agent
 * reads them before it loads anything); index.test.js keeps the two in step.
 *
 * What the tools decide rather than trust:
 *
 *   claims     a quote from a kept document is looked up there; every number
 *              in the stated value must be in the quote, and the quote's
 *              qualifier (≤, ±, typ) wins over a bare stated number.
 *   values     a claims entry's value comes from its pick; a formula's from
 *              the register's own arithmetic; nobody types them in.
 *   inputs     a model result names its inputs; the tool records their values,
 *              and the heads and code fingerprint of every document the run
 *              read (check.js), so a changed model makes the result stale.
 *   support    computed from the evidence. There is no accept: people add
 *              claims and judgements, and the agent answers judgements.
 *   verdicts   on a judged requirement, only a person (assumptions_set with
 *              a person as the actor, or the view) or a fresh judge session
 *              (assumptions_judge, through ctx.delegate) gives one; set
 *              refuses the agent's. An agent verdict counts once the check
 *              finds it in the judge session's recorded answer (judged.js).
 *
 * Every write is one Automerge change whose message names the agent session
 * and the why, and the register writes its results back in the same change.
 */

import { checkFolder, headsOf, plain, readSource, recordInputs, runRecord, settle } from "./check.js"
import { AssumptionsDatatype } from "./datatype.js"
import { EXPORT_FORMATS, renderExport } from "./export.js"
import { parse } from "./formula.js"
import { checkClaim } from "./quote.js"
import {
  ASSUMPTIONS,
  BASES,
  KINDS,
  PICK_RULES,
  USES,
  claimValue,
  defaultKind,
  evaluate,
  formulaCycles,
  idProblem,
  materialize,
  nameClashes,
  peoplesMarks,
  pickValue,
} from "./register.js"
import { JUDGE_ANSWER, JUDGE_TOOLS, VERDICTS, entryReads, isImageDoc, isJudgedRequirement, judgeAnswered, judgeTask, judgedWords } from "./judged.js"
import { SOURCE_KINDS } from "./support.js"
import { adoptRegistry } from "./registry.js"
import { checkText, detailText, readText, allProblems, structureText, standingText, judgedToDo, requirementSource, PAGE } from "./text.js"
import { observedUse, scanProblems } from "./uses.js"
import { codeFingerprint, constantsIn, driftIn, exportsIn, usesOf } from "./where.js"
import { isText, parseValue, sameValue } from "./values.js"

// ---------------------------------------------------------------- helpers

async function newDoc(ctx) {
  return typeof ctx.repo.create2 === "function" ? await ctx.repo.create2() : ctx.repo.create()
}

async function openFolder(ctx, folderUrl) {
  const folder = await ctx.repo.find(String(folderUrl).trim())
  if (!Array.isArray(folder.doc()?.docs)) throw new Error(`${folderUrl} is not a folder.`)
  return folder
}

function fileInFolder(folder, { name, type, url }) {
  folder.change((d) => {
    d.docs.push({ name, type, url })
  })
}

function pinnedUrl(handle) {
  try {
    const heads = handle.heads?.()
    if (heads && typeof handle.view === "function") return handle.view(heads).url
  } catch {}
  return handle.url
}

/** The session a call is made in, as the agent's tool context gives it (`ctx.session`); none in a research step. */
const sessionOf = (ctx) => ctx?.session?.url ?? ctx?.actor?.session ?? null

const agentBy = (ctx) => ({ kind: "agent", session: sessionOf(ctx) })

/** The change message: who (the agent, which session) and why. */
function message(ctx, why) {
  if (ctx?.actor?.kind === "person") return `person: ${why}`
  return `agent${sessionOf(ctx) ? ` ${sessionOf(ctx)}` : ""}: ${why}`
}

/** Write `want`'s fields onto an Automerge object, touching only what differs. */
function assignFields(target, want) {
  for (const key of Object.keys(target)) if (!(key in want)) delete target[key]
  for (const [key, value] of Object.entries(want)) {
    if (value === undefined) continue
    if (JSON.stringify(target[key] ?? null) === JSON.stringify(value ?? null)) continue
    target[key] = value === null ? null : plain(value)
  }
}


/** A kept source's text and version, once per call; "" for one that can't be opened, null for a web source. */
async function sourceOnce(ctx, source, cache) {
  if (!/^automerge:/.test(String(source ?? ""))) return null
  if (!cache.has(source)) cache.set(source, (await readSource(ctx.repo, source)) ?? { text: "", seen: null })
  return cache.get(source)
}

// ---------------------------------------------------------------- create

export async function create(input, ctx) {
  if (!input.folder) throw new Error("Pass `folder`: the task folder this register serves. Where-used and the checks look there.")
  const folder = await openFolder(ctx, input.folder)
  const title = String(input.title ?? "").trim() || "Assumptions"
  const purpose = String(input.purpose ?? "").trim()
  const handle = await newDoc(ctx)
  handle.change(
    (d) => {
      AssumptionsDatatype.init(d)
      d.title = title
      d.scope = folder.url
      if (purpose) d.purpose = purpose
    },
    { message: message(ctx, `make the register '${title}'`) },
  )
  fileInFolder(folder, { name: title, type: ASSUMPTIONS, url: handle.url })
  return {
    text: `Created the assumptions register '${title}': ${handle.url}, filed in ${folder.url}.${purpose ? "" : " It has no purpose yet: give the job in a paragraph with assumptions_set (`purpose`)."} Add entries with assumptions_set; check it with assumptions_check and judge it with assumptions_judge before you finish.`,
    doc: { url: handle.url, name: title, kind: ASSUMPTIONS },
  }
}

// ---------------------------------------------------------------- read

export async function read(handle, input, ctx) {
  const doc = handle.doc()
  const evaluation = evaluate(doc)
  // The standing view (the interface's pin): pure and stable, so no URL or time is added.
  if (input.view === "standing") return standingText(doc, evaluation)
  if (input.view != null && input.view !== "") return `view is "standing", or left out.`
  const extra = scanProblems(doc, evaluation)
  if (input.structure != null && input.structure !== false && input.structure !== "") return `${structureText(doc, evaluation, input.structure === true ? "all" : String(input.structure))}\n\n(${handle.url})`
  const ids = Array.isArray(input.ids) && input.ids.length ? input.ids.map(String) : null
  return `${readText(doc, evaluation, extra, { ids, prefix: input.prefix || null, detail: Boolean(input.detail), page: Number(input.page ?? 1) || 1 })}\n\n(${handle.url})`
}

// ---------------------------------------------------------------- set

const BASIS_FIELDS = { claims: ["claims", "pick"], estimate: ["estimate"], unknown: ["unknown"], choice: ["choice"], formula: ["formula"], model: ["model"], check: ["check"] }

function nextKey(prefix, used) {
  let n = 1
  while (used.has(`${prefix}${n}`)) n++
  used.add(`${prefix}${n}`)
  return `${prefix}${n}`
}

/** Build one entry from the agent's input and what's there. Returns { entry, overrides } or { problem }. */
async function buildEntry(id, raw, existing, ctx, { at, sources }) {
  const given = BASES.filter((b) => raw[b] !== undefined && raw[b] !== null && raw[b] !== false)
  if (given.length > 1) return { problem: `${id}: give one basis, not ${given.join(" and ")}. A value comes from exactly one place.` }
  let basis = given[0] ?? existing?.basis ?? null
  // Shorthand: a bare `value` is a decision's choice.
  if (!basis && raw.value !== undefined && (raw.kind ?? existing?.kind) === "decision") {
    raw = { ...raw, choice: { value: raw.value, rationale: raw.note ?? null } }
    basis = "choice"
  }
  if (!basis && raw.value !== undefined) return { problem: `${id}: there is no free-standing \`value\`. Give it as a claim's \`stated\` (from the quote), an \`estimate\` with reasoning, or a \`formula\`; a decision's value is a \`choice\`.` }
  if (!basis) return { problem: `${id}: say where its value comes from: \`claims\` (with a quote), \`estimate\` (with reasoning), \`unknown\`, \`choice\`, \`formula\`, \`model\` or \`check\`.` }
  if (raw.value !== undefined && basis !== "choice" && basis !== "model") {
    return { problem: `${id}: there is no free-standing \`value\`. Give it as a claim's \`stated\` (from the quote), an \`estimate\` with reasoning, or a \`formula\`.` }
  }

  const entry = existing ? plain(existing) : {}
  if (existing && existing.basis !== basis) for (const field of BASIS_FIELDS[existing.basis] ?? []) delete entry[field]
  entry.basis = basis
  entry.kind = raw.kind ?? existing?.kind ?? defaultKind(basis)
  if (!KINDS.includes(entry.kind)) return { problem: `${id}: kind is one of ${KINDS.join(", ")}.` }
  for (const field of ["label", "unit", "note"]) if (raw[field] !== undefined) entry[field] = raw[field] === "" ? null : String(raw[field])
  const dropped = []
  // The rest of the entry's fields, after its basis. `run`: it records a new model run.
  const finish = (run) => {
    if (raw.appliesIf !== undefined) {
      if (raw.appliesIf === null || raw.appliesIf === "") entry.appliesIf = null
      else {
        try {
          if (parse(raw.appliesIf).kind !== "boolean") throw new SyntaxError("`appliesIf` is a condition, such as boat_len_m >= 8")
        } catch (error) {
          return { problem: `${id}: appliesIf: ${error.message}.` }
        }
        entry.appliesIf = String(raw.appliesIf)
      }
    }
    if (raw.about !== undefined) entry.about = raw.about ? String(raw.about) : null
    if (raw.use !== undefined || raw.useNote !== undefined) {
      const intent = typeof raw.use === "object" && raw.use ? raw.use.intent : raw.use ?? entry.use?.intent ?? "model"
      const note = (typeof raw.use === "object" && raw.use ? raw.use.note : null) ?? raw.useNote ?? entry.use?.note ?? null
      if (!USES.includes(intent)) return { problem: `${id}: use is one of ${USES.join(", ")}.` }
      if (intent === "unused" && !note) return { problem: `${id}: an entry kept unused on purpose says why (\`useNote\`): an alternative, a cross-check…` }
      entry.use = { intent, note }
    }
    return { entry, dropped, run }
  }

  switch (basis) {
    case "claims": {
      if (raw.claims === undefined && !(existing?.claims ?? []).length) return { problem: `${id}: give its \`claims\`: what each source says, with \`source\`, \`quote\` and \`stated\`.` }
      if (raw.claims !== undefined) {
        if (!Array.isArray(raw.claims) || !raw.claims.length) return { problem: `${id}: \`claims\` is a list of what sources say, each with \`source\`, \`quote\` and \`stated\`.` }
        const before = new Map((existing?.claims ?? []).map((c) => [c.key, c]))
        const keys = new Set(before.keys())
        const claims = []
        for (const [i, c] of raw.claims.entries()) {
          if (c?.key && before.has(c.key) && c.stated === undefined && c.quote === undefined) {
            claims.push(before.get(c.key))
            continue
          }
          if (c?.stated === undefined) return { problem: `${id}: claim ${i + 1} has no \`stated\`: the figure as the quote gives it, in the source's unit.` }
          if (c.sourceKind && !SOURCE_KINDS.includes(c.sourceKind)) return { problem: `${id}: claim ${i + 1}'s sourceKind is one of ${SOURCE_KINDS.join(", ")}.` }
          const read = await sourceOnce(ctx, c.source, sources)
          const text = read?.text ?? null
          const checked = checkClaim(c, { sourceText: text === "" ? null : text, unit: entry.unit ?? "" })
          if (checked.problem) return { problem: `${id}: claim ${i + 1}: ${checked.problem}` }
          const factor = c.factor == null ? 1 : Number(c.factor)
          if (!Number.isFinite(factor) || factor === 0) return { problem: `${id}: claim ${i + 1}'s factor is a non-zero number.` }
          claims.push({
            key: c.key && !before.has(c.key) ? (keys.add(c.key), String(c.key)) : nextKey("c", keys),
            source: c.source ?? null,
            quote: c.quote ?? null,
            stated: checked.claim.stated,
            statedUnit: c.statedUnit ?? null,
            factor,
            subject: c.subject ?? null,
            conditions: c.conditions ?? null,
            sourceKind: c.sourceKind ?? null,
            sourceType: read?.type ?? null,
            origin: c.origin ?? null,
            verified: checked.claim.verified,
            reading: checked.claim.reading,
            section: checked.claim.section,
            context: checked.claim.context,
            seen: checked.claim.verified ? read.seen : null,
            lost: null,
            by: agentBy(ctx),
            at: [...at],
          })
        }
        for (const old of before.values()) if (old.by?.kind === "person" && !claims.some((c) => c.key === old.key)) dropped.push(old.key)
        entry.claims = claims
        if (raw.pick === undefined && entry.pick?.claim && !claims.some((c) => c.key === entry.pick.claim)) entry.pick = null
      }
      if (raw.pick !== undefined) {
        if (raw.pick === null) entry.pick = null
        else {
          const rule = raw.pick.rule ?? (raw.pick.claim !== undefined ? "one" : null)
          if (!PICK_RULES.includes(rule)) return { problem: `${id}: pick.rule is one of ${PICK_RULES.join(", ")}.` }
          let claim = null
          if (rule === "one") {
            const ref = raw.pick.claim
            const found = typeof ref === "number" ? entry.claims?.[ref] : (entry.claims ?? []).find((c) => c.key === ref)
            if (!found) return { problem: `${id}: pick.claim names a claim by its key (${(entry.claims ?? []).map((c) => c.key).join(", ") || "none"}) or its place in \`claims\`, counting from 0.` }
            claim = found.key
          }
          entry.pick = { rule, claim, reason: raw.pick.reason ?? null, considered: (entry.claims ?? []).map((c) => c.key), by: agentBy(ctx) }
        }
      }
      const picked = pickValue(entry)
      if (picked.problem && !entry.pick) return { problem: `${id}: ${picked.problem}. Choose with \`pick\` (one, lowest, highest or envelope) and a \`reason\`.` }
      const disagree = (entry.claims ?? []).some((c) => !sameValue(claimValue(c), claimValue(entry.claims[0])))
      if (disagree && entry.pick && !entry.pick.reason) return { problem: `${id}: its claims disagree, so the pick needs a \`reason\`.` }
      break
    }
    case "estimate": {
      const e = raw.estimate ?? existing?.estimate
      const parsed = parseValue(e?.value)
      if (parsed.problem) return { problem: `${id}: estimate.value: ${parsed.problem}` }
      if (!e?.reasoning) return { problem: `${id}: an estimate carries its reasoning (\`estimate.reasoning\`): how the number was arrived at.` }
      entry.estimate = { value: parsed.value, reasoning: String(e.reasoning) }
      break
    }
    case "unknown": {
      const u = raw.unknown === true ? {} : raw.unknown ?? existing?.unknown ?? {}
      let range = null
      if (u.range != null) {
        const parsed = parseValue(u.range)
        if (parsed.problem) return { problem: `${id}: unknown.range: ${parsed.problem}` }
        range = parsed.value
      }
      if (u.ask != null && u.ask !== "person") return { problem: `${id}: unknown.ask is "person" (only the person can settle it, and \`settle\` is the question for them), or left out for a research gap.` }
      entry.unknown = { range, settle: u.settle ?? null, ...(u.ask === "person" ? { ask: "person" } : {}) }
      break
    }
    case "choice": {
      const c = raw.choice ?? existing?.choice
      const parsed = parseValue(c?.value)
      if (parsed.problem) return { problem: `${id}: choice.value: ${parsed.problem}` }
      const alternatives = []
      for (const a of c.alternatives ?? []) {
        const v = parseValue(a?.value ?? a)
        if (v.problem) return { problem: `${id}: an alternative: ${v.problem}` }
        alternatives.push({ value: v.value, note: a?.note ?? null })
      }
      entry.choice = { value: parsed.value, rationale: c.rationale ?? null, alternatives }
      break
    }
    case "formula": {
      const text = String(raw.formula ?? existing?.formula ?? "").trim()
      try {
        if (parse(text).kind !== "number") throw new SyntaxError("a formula is arithmetic, not a comparison")
      } catch (error) {
        return { problem: `${id}: formula: ${error.message}.` }
      }
      entry.formula = text
      break
    }
    case "model": {
      // Only a new run (a `model` or an output `value`) re-records the run: a
      // label or a note leaves what it ran with, and so its staleness, alone.
      if (raw.model === undefined && raw.value === undefined && existing?.model) break
      const m = raw.model ?? existing?.model
      const inputs = Array.isArray(m?.inputs) ? m.inputs.map(String) : Object.keys(m?.inputs ?? {})
      if (!inputs.length) return { problem: `${id}: a model result names the entries it was computed from in \`model.inputs\`, so the register can tell when it goes stale.` }
      const parsed = parseValue(raw.value ?? m?.value)
      if (parsed.problem) return { problem: `${id}: the model's output (\`value\`): ${parsed.problem}` }
      const url = m.url ? String(m.url).split("#")[0] : null
      const tolerance = m.tolerance == null ? 0 : Number(m.tolerance)
      if (!Number.isFinite(tolerance) || tolerance < 0) return { problem: `${id}: model.tolerance is a relative tolerance, 0 or more (0.02 = 2%).` }
      // The documents the run read: as given, or the ones the last run read, or the model's own.
      const read = Array.isArray(m.ran) ? m.ran.map(String) : m.ran && typeof m.ran === "object" ? Object.keys(m.ran) : m.url ? [String(m.url)] : []
      const notDocs = read.filter((u) => !/^automerge:/.test(u))
      if (notDocs.length) return { problem: `${id}: model.ran lists the Patchwork documents the run read (automerge: URLs); ${notDocs.join(", ")} isn't one.` }
      let run
      try {
        run = await runRecord(ctx.repo, read)
      } catch (error) {
        return { problem: `${id}: ${error.message}.` }
      }
      entry.model = { url, name: m.name ?? null, tolerance, inputs: Object.fromEntries(inputs.map((i) => [i, null])), value: parsed.value, at: [...at], ...run, by: agentBy(ctx) }
      return finish(true)
    }
    case "check": {
      const text = String(raw.check ?? existing?.check ?? "").trim()
      try {
        if (parse(text).kind !== "boolean") throw new SyntaxError("a check is a comparison, such as a <= b")
      } catch (error) {
        return { problem: `${id}: check: ${error.message}.` }
      }
      entry.check = text
      break
    }
  }
  return finish(false)
}

export async function set(handle, input, ctx) {
  const doc = handle.doc()
  const at = headsOf(handle)
  const list = Array.isArray(input.entries) ? input.entries : []
  const remove = Array.isArray(input.remove) ? input.remove.map(String) : []
  const answers = Array.isArray(input.answers) ? input.answers : []
  const verdicts = Array.isArray(input.verdicts) ? input.verdicts : []
  const purpose = input.purpose === undefined || input.purpose === null ? null : String(input.purpose).trim()
  if (!list.length && !remove.length && !answers.length && !verdicts.length && purpose === null) return "Nothing to do: pass `entries`, `remove`, `answers`, `verdicts` or `purpose`."

  const original = plain(doc.entries ?? {})
  const draft = plain(doc.entries ?? {})
  const problems = []
  const written = new Set()
  const runs = new Set()
  const sources = new Map()
  for (const raw of list) {
    const id = String(raw?.id ?? "").trim()
    const idIssue = idProblem(id)
    if (idIssue) {
      problems.push(idIssue)
      continue
    }
    const built = await buildEntry(id, raw, draft[id] ?? null, ctx, { at, sources })
    if (built.problem) {
      problems.push(built.problem)
      continue
    }
    if (built.dropped?.length && !input.why) {
      problems.push(`${id}: this drops a person's claim (${built.dropped.join(", ")}). Say why in \`why\`, or keep it by listing { key } in \`claims\`.`)
      continue
    }
    draft[id] = built.entry
    written.add(id)
    if (built.run) runs.add(id)
  }
  const removed = []
  for (const id of remove) {
    if (!draft[id]) continue
    if (peoplesMarks(draft[id]).length && !input.why) {
      problems.push(`${id}: a person added evidence or judgement to it; removing it needs a \`why\`.`)
      continue
    }
    delete draft[id]
    removed.push(id)
  }

  // Whole-register rules, on the draft. Refusing one entry can break
  // another (a formula naming it), so repeat until nothing more is refused.
  const revert = (id, why) => {
    problems.push(why)
    written.delete(id)
    if (original[id]) draft[id] = plain(original[id])
    else delete draft[id]
  }
  for (let changed = true; changed; ) {
    changed = false
    for (const [name, owners] of nameClashes(draft)) {
      const mine = owners.find((o) => written.has(o))
      if (mine) {
        revert(mine, `${mine}: ${owners.filter((o) => o !== mine).join(", ")} would also export as ${name} (bounds export as id_min and id_max). Choose another id.`)
        changed = true
      }
    }
    const cycles = formulaCycles(draft)
    for (const id of [...written]) {
      const entry = draft[id]
      if (cycles.has(id)) {
        revert(id, `${id}: its formula would make a cycle (${[...cycles].join(" → ")}). Only model results may close a loop.`)
        changed = true
        continue
      }
      const names = entry.basis === "formula" ? parse(entry.formula).ids : entry.basis === "check" ? parse(entry.check).ids : entry.basis === "model" ? Object.keys(entry.model.inputs) : []
      const appliesNames = entry.appliesIf ? parse(entry.appliesIf).ids : []
      const missing = [...names, ...appliesNames].filter((name) => !draft[name])
      if (missing.length) {
        revert(id, `${id}: names ${missing.join(", ")}, which ${missing.length === 1 ? "isn't" : "aren't"} in the register. Add ${missing.length === 1 ? "it" : "them"} first: every number a model uses belongs here.`)
        changed = true
        continue
      }
      const notValues = names.filter((name) => draft[name]?.basis === "check" || (draft[name]?.basis === "choice" && isText(draft[name]?.choice?.value)))
      if (entry.basis !== "model" && notValues.length) {
        revert(id, `${id}: ${notValues.join(", ")} ${notValues.length === 1 ? "is" : "are"} not a number it can compute with.`)
        changed = true
        continue
      }
      if (entry.about && draft[entry.about]?.basis !== "choice") {
        revert(id, `${id}: \`about\` names ${entry.about}, which ${draft[entry.about] ? "is not a decision" : "isn't in the register"}.`)
        changed = true
      }
    }
  }

  // A new model run records its inputs as they are now.
  const models = [...written].filter((id) => runs.has(id) && draft[id].basis === "model")
  if (models.length) {
    const evaluation = evaluate({ entries: draft })
    for (const id of models) recordInputs(draft[id], evaluation)
  }

  const answered = []
  for (const a of answers) {
    const entry = draft[a?.id]
    const j = entry?.judgements?.find((x) => x.key === a.judgement)
    if (!j) {
      problems.push(`answers: no judgement '${a?.judgement}' on ${a?.id}. assumptions_read lists them under JUDGEMENTS TO ANSWER.`)
      continue
    }
    if (!a.says) {
      problems.push(`answers: say what you did or why the value stands (\`says\`).`)
      continue
    }
    answered.push({ id: a.id, key: j.key, answer: { says: String(a.says), by: agentBy(ctx), at: [...at] } })
  }

  // Verdicts on judged requirements: a person's only. An agent that did the
  // work can't mark it met; a fresh judge session does, through assumptions_judge.
  const judged = []
  if (verdicts.length && ctx?.actor?.kind !== "person") {
    problems.push(`verdicts: only a person, or a fresh judge session (assumptions_judge), may judge a requirement; the session that does the work can't mark it met. Run assumptions_judge with the deliverables as \`evidence\`.`)
  } else if (verdicts.length) {
    const evaluation = evaluate({ entries: draft, scan: doc.scan })
    for (const v of verdicts) {
      const id = String(v?.id ?? "")
      const entry = draft[id]
      if (!entry || !isJudgedRequirement(entry, evaluation.byId.get(id)?.value)) {
        problems.push(`verdicts: ${id || "(no id)"} is not a requirement judged by people: ${entry ? "a check decides it, or its value is a number a check reads" : "no such entry"}.`)
        continue
      }
      if (!VERDICTS.includes(v.verdict)) {
        problems.push(`verdicts: ${id}: verdict is one of ${VERDICTS.join(", ")}.`)
        continue
      }
      if (v.verdict !== "met" && !String(v.says ?? "").trim()) {
        problems.push(`verdicts: ${id}: say why (\`says\`): an ${v.verdict} verdict without a reason gives nobody anything to act on.`)
        continue
      }
      judged.push({ id, verdict: v.verdict, says: String(v.says ?? "").trim() || null, reads: { entries: entryReads([id], evaluation.byId), docs: {} } })
    }
  }

  const purposeChanged = purpose !== null && purpose !== (doc.purpose ?? "")
  if (!written.size && !removed.length && !answered.length && !judged.length && !purposeChanged) return `Nothing written.\n${problems.map((p) => `  ${p}`).join("\n")}`

  const why = input.why ? String(input.why) : [purposeChanged ? "set the purpose" : null, written.size ? `set ${[...written].join(", ")}` : null, removed.length ? `remove ${removed.join(", ")}` : null, answered.length ? `answer ${answered.length} judgement${answered.length === 1 ? "" : "s"}` : null, judged.length ? `judge ${judged.map((j) => `${j.id} ${j.verdict}`).join(", ")}` : null].filter(Boolean).join("; ")
  handle.change(
    (d) => {
      if (purposeChanged) d.purpose = purpose || null
      if (!d.entries) d.entries = {}
      for (const id of written) {
        if (!d.entries[id]) d.entries[id] = {}
        assignFields(d.entries[id], { ...draft[id], value: d.entries[id].value ?? null })
      }
      for (const id of removed) delete d.entries[id]
      for (const { id, key, answer } of answered) {
        const j = d.entries[id]?.judgements?.find((x) => x.key === key)
        if (j) j.answer = answer
      }
      for (const v of judged) {
        const e = d.entries[v.id]
        if (!e.judgements) e.judgements = []
        const keys = new Set(e.judgements.map((j) => j.key))
        e.judgements.push(plain({ key: nextKey("j", keys), by: { kind: "person", ...(ctx?.actor?.who ? { who: String(ctx.actor.who) } : {}) }, at: [...at], time: new Date().toISOString(), on: null, verdict: v.verdict, says: v.says, reads: v.reads }))
      }
      settle(d)
    },
    { message: message(ctx, why) },
  )

  const after = handle.doc()
  const evaluation = evaluate(after)
  const extra = scanProblems(after, evaluation)
  const all = allProblems(evaluation, extra)
  const out = [`${purposeChanged ? "Set the purpose. " : ""}Wrote ${written.size} entr${written.size === 1 ? "y" : "ies"}${removed.length ? `, removed ${removed.length}` : ""}${answered.length ? `, answered ${answered.length} judgement${answered.length === 1 ? "" : "s"}` : ""}${judged.length ? `, recorded ${judged.length} verdict${judged.length === 1 ? "" : "s"}` : ""}.`]
  out.push(`Read values with assumptions_read on ${handle.url}.`)
  if (problems.length) out.push("", "Not written:", ...problems.map((p) => `  ${p}`))
  const touched = all.filter((p) => written.has(p.id) || [...written].some((id) => evaluation.byId.get(p.id)?.leaves?.has(id)))
  if (touched.length) out.push("", "Now:", ...touched.slice(0, 10).map((p) => `  ${p.kind.padEnd(8)} ${p.text}`))
  if (touched.length > 10) out.push(`  ${touched.length - 10} more issues. Use assumptions_check for the full report.`)
  return out.join("\n")
}

// ---------------------------------------------------------------- check

function scanAndSave(handle, ctx, folderUrl) {
  return checkFolder(handle, ctx.repo, { folderUrl, signal: ctx?.signal ?? null, message: (scan) => message(ctx, scan ? `check: scanned ${scan.read} document${scan.read === 1 ? "" : "s"}, reused ${scan.reused}` : "check") })
}

/** The action a person runs on a register. A worker calls the same function with its session attribution. */
export async function checkRegister(handle, repo, options = {}) {
  const folderUrl = options.folderUrl || handle.doc().scope
  const { scan, stopped, runs } = await checkFolder(handle, repo, { ...options, folderUrl })
  if (stopped) return "The check was stopped before it finished; nothing was saved, and the last check stands."
  if (!scan) handle.change((d) => void settle(d), { message: options.message ?? "check" })
  const doc = handle.doc()
  const evaluation = evaluate(doc)
  const extra = scanProblems(doc, evaluation)
  const text = checkText(doc, evaluation, extra, {
    constants: constantsIn(doc.scan, doc.entries),
    drift: driftIn(doc.scan, doc.entries),
    exports: exportsIn(doc.scan),
    pinned: pinnedUrl(handle),
    heads: headsOf(handle),
    runs,
  })
  return folderUrl ? text : `${text}\n\nThis register has no scope folder, so nothing was scanned; pass \`folder\`.`
}

export async function check(handle, input, ctx) {
  return checkRegister(handle, ctx.repo, { folderUrl: input.folder, signal: ctx.signal, message: message(ctx, "check") })
}

// ---------------------------------------------------------------- judge

const kept = (url) => /^automerge:/.test(String(url ?? ""))

/**
 * Judge the requirements no check decides, by a fresh session that did none
 * of the work. The judge's task is built from the register alone — purpose,
 * each requirement's words and where they come from, the evidence by name,
 * images attached — never from the conversation that asked. `ctx.delegate`
 * (the agent's) starts it with read tools and an answer schema; each verdict
 * it answers is recorded as a judgement by that session, with the entries'
 * values and the documents' code it read, and verified against the
 * session's recorded answer, as the check does again later.
 */
export async function judge(handle, input, ctx) {
  if (typeof ctx?.delegate !== "function") {
    return { text: "Judging needs an agent that can start a fresh session to judge (a host that gives tools ctx.delegate), and this caller can't. A person can judge each requirement in the register's view: Requirements, then Met, Unmet or Unclear with why.", isError: true }
  }
  const doc = handle.doc()
  const evaluation = evaluate(doc)
  const entries = doc.entries ?? {}
  const problems = []
  let ids
  if (Array.isArray(input.ids) && input.ids.length) {
    ids = []
    for (const raw of input.ids) {
      const id = String(raw)
      if (!entries[id]) problems.push(`${id}: no such entry`)
      else if (!evaluation.byId.get(id)?.outcome?.judged) problems.push(`${id}: not judged: ${entries[id].basis === "check" ? "its check decides it (assumptions_check)" : "only a requirement without a check, whose value is words, is judged"}`)
      else ids.push(id)
    }
    ids = [...new Set(ids)].sort()
  } else ids = judgedToDo(doc, evaluation)
  if (!ids.length) return problems.length ? `Nothing to judge.\n${problems.map((p) => `  ${p}`).join("\n")}` : "Nothing to judge: every requirement without a check has a verdict that counts and isn't stale."

  const evidence = []
  for (const raw of Array.isArray(input.evidence) ? input.evidence : []) {
    const url = String(raw ?? "").trim()
    if (!kept(url)) {
      problems.push(`evidence: ${url || "(empty)"} is not a Patchwork document (an automerge: URL)`)
      continue
    }
    let d = null
    try {
      d = (await ctx.repo.find(url)).doc()
    } catch {}
    if (!d) {
      problems.push(`evidence: couldn't open ${url}`)
      continue
    }
    evidence.push({ url, title: d.title || d.name || null, image: isImageDoc(d) })
  }
  const items = ids.map((id) => {
    const entry = entries[id]
    const ev = evaluation.byId.get(id)
    return { id, text: entry.label || (typeof ev.value === "string" ? ev.value : "") || entry.note || "", source: requirementSource(entry, ev) }
  })
  // The words each requirement is judged by, as the judge is shown them: kept
  // on the judge's own session (`about`) and on each verdict, so a verdict
  // verifies only against a judge asked about these words of this register.
  const words = Object.fromEntries(ids.map((id) => [id, judgedWords(entries[id])]))
  const spec = {
    title: `Judge: ${doc.title || "requirements"}`,
    about: { register: String(handle.url).split("#")[0], words },
    task: judgeTask({ title: doc.title, purpose: doc.purpose, items, evidence, registerUrl: handle.url }),
    role: "judge",
    tools: [...JUDGE_TOOLS],
    answer: JUDGE_ANSWER,
  }
  let result
  try {
    ;[result] = await ctx.delegate([spec])
  } catch (error) {
    return { text: `The judge couldn't be started: ${error?.message ?? error}. Nothing was recorded.`, isError: true }
  }
  const session = result?.session ?? null
  if (!result || result.error) return { text: `The judge ${result ? `stopped: ${result.error}` : "gave no result"}${session ? ` (session ${session})` : ""}. Nothing was recorded.`, isError: true }

  // The verdicts asked for, the last per id; anything else the judge said is ignored.
  const asked = new Set(ids)
  const given = new Map()
  for (const v of Array.isArray(result.answer?.verdicts) ? result.answer.verdicts : []) {
    const id = String(v?.id ?? "")
    if (asked.has(id) && VERDICTS.includes(v?.verdict)) given.set(id, v)
  }
  if (!given.size) return { text: `The judge answered no verdict for ${ids.join(", ")}${result.text ? `; it said: ${String(result.text).slice(0, 400)}` : ""}. Nothing was recorded. Judge session: ${session ?? "(none)"}.`, isError: true }

  // What each verdict read, as it is now: entries' values, documents' code.
  // Only documents with code are recorded, so a verdict goes stale when what
  // it judged changes, not on every write to a session or a register.
  const codes = new Map()
  const codeNow = async (url) => {
    if (!codes.has(url)) {
      let record = null
      try {
        const found = await ctx.repo.find(url)
        const code = found.doc() ? codeFingerprint(found.doc()) : null
        if (code) record = { heads: headsOf(found), code }
      } catch {}
      codes.set(url, record)
    }
    return codes.get(url)
  }
  let sessionDoc = null
  if (kept(session)) {
    try {
      sessionDoc = (await ctx.repo.find(session)).doc() ?? null
    } catch {}
  }
  const records = []
  for (const [id, v] of [...given].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const cited = (Array.isArray(v.entries) ? v.entries : []).map(String).filter((e) => entries[e])
    const docsRead = (Array.isArray(v.docs) && v.docs.length ? v.docs : evidence.map((e) => e.url)).map((u) => String(u).split("#")[0]).filter(kept)
    const docs = {}
    for (const url of [...new Set(docsRead)].sort()) {
      const record = await codeNow(url)
      if (record) docs[url] = record
    }
    records.push({ id, verdict: v.verdict, says: String(v.says ?? "").trim() || null, reads: { entries: entryReads([id, ...cited], evaluation.byId), docs }, words: words[id], verified: sessionDoc ? judgeAnswered(sessionDoc, id, v.verdict, { register: handle.url, words: words[id] }) : false })
  }
  const at = headsOf(handle)
  const time = new Date().toISOString()
  handle.change(
    (d) => {
      for (const r of records) {
        const e = d.entries?.[r.id]
        if (!e) continue
        if (!e.judgements) e.judgements = []
        const keys = new Set(e.judgements.map((j) => j.key))
        e.judgements.push(plain({ key: nextKey("j", keys), by: { kind: "agent", session }, at, time, on: null, verdict: r.verdict, says: r.says, reads: r.reads, words: r.words, ...(r.verified ? { verified: true } : {}) }))
      }
      settle(d)
    },
    { message: message(ctx, `judge ${records.map((r) => `${r.id} ${r.verdict}`).join(", ")} (judge session ${session ?? "unknown"})`) },
  )
  const out = [`Judged ${records.length} requirement${records.length === 1 ? "" : "s"}; judge session ${session ?? "(none)"}:`]
  for (const r of records) out.push(`  ${r.id}: ${r.verdict}${r.verified ? "" : " (not verified: the judge session's recorded answer doesn't show it yet; assumptions_check verifies again)"}${r.says ? ` — ${r.says}` : ""}`)
  const unanswered = ids.filter((id) => !given.has(id))
  if (unanswered.length) out.push(`No verdict for: ${unanswered.join(", ")}.`)
  if (problems.length) out.push("", "Not judged:", ...problems.map((p) => `  ${p}`))
  return out.join("\n")
}

// ---------------------------------------------------------------- where

export async function where(handle, input, ctx) {
  const folderUrl = input.folder || handle.doc().scope
  if (!folderUrl) return "This register has no scope folder; pass `folder`."
  await scanAndSave(handle, ctx, folderUrl)
  const doc = handle.doc()
  const evaluation = evaluate(doc)
  const place = (u) => `${u.doc || "(doc)"}${u.part ? ` ${u.part}` : ""}:${u.line}`
  if (input.id) {
    const id = String(input.id)
    if (!doc.entries[id]) return `No entry '${id}'.`
    const lines = [`${id}: ${observedUse(id, doc.entries[id], evaluation.readers, doc.scan) ?? "not scanned"}`]
    const inRegister = [...(evaluation.readers.get(id) ?? [])].filter((r) => r !== id)
    lines.push(`  register: ${inRegister.length ? inRegister.join(", ") : "nothing reads it"}`)
    for (const use of ["model", "prose"]) {
      const hits = usesOf(doc.scan, id).filter((u) => u.use === use)
      lines.push(`  ${use}: ${hits.length || "none"}`)
      for (const u of hits.slice(0, 50)) lines.push(`    ${place(u)}  ${u.text}`)
    }
    return lines.join("\n")
  }
  return whereText(doc, evaluation, { page: Number(input.page ?? 1) || 1 })
}

/**
 * assumptions_where without an id: the counts, then the flags themselves —
 * drifted copies first (each is a wrong number in a model), then constants
 * in model code, prose disagreements and unused entries — PAGE at a time.
 */
export function whereText(doc, evaluation, { page = 1 } = {}) {
  const place = (u) => `${u.doc || "(doc)"}${u.part ? ` ${u.part}` : ""}:${u.line}`
  const extra = scanProblems(doc, evaluation)
  const drift = driftIn(doc.scan, doc.entries).map((d) => `  DRIFT    ${place(d)}  ${d.name} = ${d.value}, register says ${d.register}`)
  const constants = constantsIn(doc.scan, doc.entries).map((c) => `  CONSTANT ${place(c)}  ${c.name} = ${c.value}${c.comment ? `  # ${c.comment}` : ""}`)
  const prose = extra.filter((p) => p.kind === "PROSE").map((p) => `  PROSE    ${p.text}`)
  const unused = extra.filter((p) => p.kind === "UNUSED?").map((p) => `  UNUSED?  ${p.text}`)
  const rows = [...drift, ...constants, ...prose, ...unused]
  const counts = [[drift, "drifted copies"], [constants, "constants in model code"], [prose, "prose disagreements"], [unused, "possibly unused"]]
    .map(([list, what]) => `${list.length} ${what}`).join(", ")
  const start = (Math.max(1, page) - 1) * PAGE
  const lines = [detailHeader(doc), `${counts}.`, ...rows.slice(start, start + PAGE)]
  const rest = rows.length - start - PAGE
  if (rest > 0) lines.push(`  …${rest} more: ask for \`page\`: ${Math.max(1, page) + 1}, or an entry's own uses with \`id\``)
  return lines.join("\n")
}

function detailHeader(doc) {
  const s = doc.scan
  return `${Object.keys(s?.docs ?? {}).length} documents in the scan (${s?.read ?? 0} read now, ${s?.reused ?? 0} unchanged)${s?.truncated ? "; stopped early: too many documents" : ""}.`
}

// ---------------------------------------------------------------- export

export async function exportTool(handle, input, ctx) {
  const doc = handle.doc()
  const format = input.format ?? "json"
  const spec = EXPORT_FORMATS[format]
  if (!spec) return `format is one of ${Object.keys(EXPORT_FORMATS).join(", ")}.`
  const evaluation = evaluate(doc)
  const entries = Object.fromEntries(
    Object.entries(doc.entries ?? {}).map(([id, entry]) => {
      const ev = evaluation.byId.get(id)
      return [id, { ...plain(entry), value: ev?.value ?? null, support: ev?.support ?? null, confidence: ev?.confidence ?? null }]
    }),
  )
  const content = renderExport(entries, { format, title: doc.title, registerUrl: handle.url })
  const name = input.name || `${doc.title || "assumptions"}.${spec.extension}`

  let target = input.into ? await ctx.repo.find(String(input.into).trim()) : null
  const folderUrl = input.folder || doc.scope
  const folder = !target && folderUrl ? await openFolder(ctx, folderUrl) : null
  if (folder) {
    const same = folder.doc().docs.find((d) => d.name === name)
    if (same) target = await ctx.repo.find(same.url)
  }
  let made = false
  if (!target) {
    if (!folderUrl) return "Pass `folder` or `into`: there is nowhere to put the export."
    target = await newDoc(ctx)
    made = true
  }
  target.change(
    (d) => {
      if (made) d["@patchwork"] = { type: "file" }
      d.name = name
      d.extension = spec.extension
      d.mimeType = spec.mimeType
      d.content = content
      d.generatedFrom = { register: handle.url, heads: headsOf(handle) }
    },
    { message: message(ctx, `export the register as ${format}`) },
  )
  if (made) fileInFolder(folder, { name, type: "file", url: target.url })
  return {
    text: `${made ? "Exported" : "Updated"} '${name}' (${target.url}) from ${Object.keys(entries).length} entries. Models read their numbers from it by entry id; export again after the register changes.`,
    doc: { url: target.url, name, kind: "file" },
  }
}

export { detailText }

/** The interface's methods by name, as load() hands them to the agent, the panel and code. */
/** Each method, first taking the host's datatype registry from its context when it gives one (registry.js adoptRegistry). */
const adopting = (fn) => (...args) => {
  adoptRegistry(args.at(-1)?.datatypes)
  return fn(...args)
}

export const methods = Object.fromEntries(Object.entries({ create, read, set, check, judge, where, export: exportTool }).map(([name, fn]) => [name, adopting(fn)]))

