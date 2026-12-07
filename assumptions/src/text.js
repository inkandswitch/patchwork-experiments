/**
 * The register in words: one content model, rendered as text for the agent
 * and (by view.js, from the same parts) as HTML for people.
 *
 * Every entry becomes an ordered list of parts once — id, value, bounds,
 * status, evidence, judgements, uses, flags, cite — and the figure line is
 * those parts joined. A figure line is complete on its own: it can be read
 * aloud, pasted or quoted without losing what the number means, because the
 * qualifier (≤, ≥, typical) is part of the value and absence is written out.
 *
 * Output for the agent is bounded: a read with no filter is the summary,
 * the judgements and problems, and one line per group.
 */

import { render } from "./formula.js"
import { JUDGED_OUTCOMES, isVerdict, verdictBy } from "./judged.js"
import { groupOf, intendedUse, sortProblems, staleReason } from "./register.js"
import { entryIO, groupGraph, groupMap, inputsOf } from "./structure.js"
import { RANK } from "./support.js"
import { observedUse } from "./uses.js"
import { useCounts, usesOf } from "./where.js"
import { citeString, formatBounds, formatNumber, formatValue, isNumeric } from "./values.js"

const LEVEL_ORDER = ["none", "weak", "supported", "corroborated", "chosen"]
const KIND_RANK = { fact: 0, decision: 0, result: 1, requirement: 2 }

// ---------------------------------------------------------------- parts

/** Words for what a result rests on: "rests on 1 weak, 2 supported". */
export function restsOnText(restsOn = {}) {
  const parts = LEVEL_ORDER.filter((l) => restsOn[l]).map((l) => `${restsOn[l]} ${l}`)
  return parts.length ? `rests on ${parts.join(", ")}` : "rests on nothing"
}

function statusOf(entry, ev) {
  const kind = entry.kind ?? "fact"
  if (ev.outcome?.judged) return `${kind}, ${judgedWords(ev.outcome)}`
  switch (entry.basis) {
    case "claims":
      return `${kind}, ${ev.support?.level ?? "none"}${ev.support?.conflicting ? ", conflicting" : ""}`
    case "estimate":
      return `${kind}, ${ev.support?.level ?? "weak"}: estimate${ev.support?.conflicting ? ", conflicting" : ""}`
    case "unknown":
      return `${kind}, none: unknown`
    case "choice":
      return `${kind}, chosen`
    case "formula":
      return ev.broken ? `${kind}, formula, broken` : `${kind}, formula, ${ev.support?.level ?? "weak"}`
    case "model":
      return `${kind}, model, ${ev.support?.level ?? "weak"}${ev.stale ? ", stale" : ""}`
    case "check":
      return `${kind}, ${ev.outcome?.result ?? "unchecked"}`
  }
  return kind
}

function evidenceOf(id, entry, ev) {
  switch (entry.basis) {
    case "claims": {
      const used = (entry.claims ?? []).filter((c) => (ev.used ?? []).includes(c.key))
      if (!used.length) return (entry.claims ?? []).length ? "every claim set aside" : "no claims"
      const c = used[0]
      const name = [c.subject, c.sourceKind].filter(Boolean).join(" ") || String(c.source ?? "a source")
      return `${name}${used.length > 1 ? ` + ${used.length - 1} more` : ""}${c.verified ? "" : " (quote not verified)"}`
    }
    case "estimate":
      return entry.estimate?.reasoning ? `"${entry.estimate.reasoning}"` : "no reasoning given"
    case "unknown":
      return entry.unknown?.settle ? `settle by: ${entry.unknown.settle}` : "nobody knows yet"
    case "choice":
      return (entry.choice?.alternatives ?? []).length ? `over ${(entry.choice.alternatives).map((a) => (typeof a.value === "string" ? a.value : JSON.stringify(a.value))).join(", ")}` : entry.choice?.rationale ? `"${entry.choice.rationale}"` : "no rationale given"
    case "formula":
      return ev.broken ? ev.broken : restsOnText(ev.confidence?.restsOn)
    case "model":
      return `${entry.model?.name ?? "a model"}; ${restsOnText(ev.confidence?.restsOn ?? {})}`
    case "check":
      return entry.check ?? ""
  }
  return ""
}

/** A judged requirement's outcome in words: "met (Ana)", "unverified (a judge)", "unjudged". */
export function judgedWords(outcome) {
  if (!outcome?.judged) return ""
  return outcome.by ? `${outcome.result} (${verdictBy(outcome.by)}${outcome.result === "stale" || outcome.result === "unverified" ? ` said ${outcome.verdict}` : ""})` : outcome.result
}

function judgementsOf(entry, ev) {
  const people = (entry.judgements ?? []).filter((j) => j.by?.kind === "person")
  if (!people.length) return ""
  const disagreeing = ev.support?.conflicts?.some((c) => people.some((j) => j.key === c.from))
  return `${people.length} judgement${people.length === 1 ? "" : "s"}${disagreeing ? ", CONFLICT" : ""}`
}

function usesTextOf(id, entry, evaluation, scan, counts) {
  const observed = observedUse(id, entry, evaluation.readers, scan)
  if (observed == null) return "not yet scanned"
  const c = counts.get(id) ?? { model: 0, prose: 0 }
  const inRegister = [...(evaluation.readers.get(id) ?? [])].filter((r) => r !== id).length
  if (observed === "nowhere") return intendedUse(entry) === "unused" ? "deliberately unused" : "not used"
  const bits = []
  if (inRegister) bits.push(`${inRegister} in register`)
  if (c.model) bits.push(`${c.model} model`)
  if (c.prose) bits.push(`${c.prose} prose`)
  return bits.join(", ") || (entry.basis === "check" ? "checked" : "used")
}

/**
 * The parts of one entry, in reading order: [{ part, text }]. view.js
 * renders these same parts as cells; the text figure line joins them.
 */
export function entryParts(id, entry, evaluation, { scan = null, counts = useCounts(scan), problems = [] } = {}) {
  const ev = evaluation.byId.get(id) ?? {}
  const value = entry.basis === "check" ? null : ev.value ?? null
  const flags = [...new Set(problems.filter((p) => p.id === id).map((p) => p.kind))]
  return [
    { part: "id", text: id },
    { part: "value", text: entry.basis === "check" ? "" : formatValue(value, entry.unit) },
    { part: "bounds", text: entry.basis === "check" ? "" : formatBounds(value) },
    { part: "status", text: statusOf(entry, ev) },
    { part: "evidence", text: evidenceOf(id, entry, ev) },
    { part: "judgements", text: judgementsOf(entry, ev) },
    { part: "uses", text: usesTextOf(id, entry, evaluation, scan, counts) },
    { part: "flags", text: flags.join(" ") },
    { part: "cite", text: entry.basis === "check" || value == null ? "" : `cite: ${citeString(id, value, entry.unit)}` },
  ]
}

/** The figure line: "cell_cap_Ah = 280 Ah · fact, supported · EVE LF280K datasheet · 3 model · cite: 280 Ah (`cell_cap_Ah`)". */
export function figureLine(parts) {
  const get = (name) => parts.find((p) => p.part === name)?.text ?? ""
  const value = get("value")
  const bounds = get("bounds")
  let head = get("id")
  if (value) head += /^[≤≥]/.test(value) ? ` ${value}` : ` = ${value}`
  if (bounds) head += bounds.startsWith("(") ? ` ${bounds}` : `, ${bounds}`
  const rest = ["status", "evidence", "judgements", "uses", "flags", "cite"].map(get).filter(Boolean)
  return [head, ...rest].join(" · ")
}

// ---------------------------------------------------------------- summary

function ago(time) {
  if (!time) return null
  const minutes = Math.round((Date.now() - Date.parse(time)) / 60000)
  if (!Number.isFinite(minutes)) return null
  if (minutes < 2) return "just now"
  if (minutes < 120) return `${minutes} minutes ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} hours ago` : `${Math.round(hours / 24)} days ago`
}

/** All problems: the register's own and the scan's. */
export function allProblems(evaluation, extra = []) {
  return sortProblems([...evaluation.problems, ...extra])
}

/** The one sentence that states the whole register. */
export function summaryLine(doc, evaluation, problems, { title = true } = {}) {
  const entries = doc?.entries ?? {}
  const ids = Object.keys(entries)
  const outcomes = {}
  for (const id of ids) {
    const r = evaluation.byId.get(id)?.outcome?.result
    if (r) outcomes[r] = (outcomes[r] ?? 0) + 1
  }
  const attention = new Set(problems.map((p) => p.id)).size
  const unknowns = ids.filter((id) => entries[id].basis === "unknown").length
  const unused = ids.filter((id) => intendedUse(entries[id]) === "unused").length
  const req = ["holds", "fails", "depends", "n/a", "broken", ...JUDGED_OUTCOMES].filter((k) => outcomes[k]).map((k) => `${outcomes[k]} ${k === "holds" ? "hold" : k === "fails" ? "fail" : k === "depends" ? "depend" : k}`)
  const bits = [
    ...(title ? [doc?.title || "Assumptions"] : []),
    `${ids.length} entr${ids.length === 1 ? "y" : "ies"}`,
    attention ? `${attention} need${attention === 1 ? "s" : ""} attention` : "nothing needs attention",
  ]
  if (req.length) bits.push(`requirements: ${req.join(", ")}`)
  if (unknowns) bits.push(`${unknowns} unknown${unknowns === 1 ? "" : "s"}`)
  if (unused) bits.push(`${unused} deliberately unused`)
  bits.push(doc?.scan ? `scanned ${ago(doc.scan.time) ?? "earlier"}` : "not yet scanned")
  return bits.join(" · ")
}

/** Ids in a group, in the order a calculation sheet reads: facts and decisions, then results by derivation, then requirements. */
export function sheetOrder(evaluation, entries, ids) {
  const position = new Map(evaluation.order.map((id, i) => [id, i]))
  return [...ids].sort((a, b) => KIND_RANK[entries[a].kind ?? "fact"] - KIND_RANK[entries[b].kind ?? "fact"] || (entries[a].kind === "result" ? position.get(a) - position.get(b) : 0) || (a < b ? -1 : 1))
}

/** A group's header: "cell: 9 entries · 7 supported, 2 weak · 1 needs attention". */
export function groupLine(group, ids, entries, evaluation, problems) {
  const counts = {}
  for (const id of ids) {
    if (entries[id].kind === "result" || entries[id].basis === "check") continue
    const level = evaluation.byId.get(id)?.support?.level
    if (level) counts[level] = (counts[level] ?? 0) + 1
  }
  const mix = [...LEVEL_ORDER].reverse().filter((l) => counts[l]).map((l) => `${counts[l]} ${l}`).join(", ")
  const attention = new Set(problems.filter((p) => ids.includes(p.id)).map((p) => p.id)).size
  return [`${group}: ${ids.length} entr${ids.length === 1 ? "y" : "ies"}`, mix, attention ? `${attention} need${attention === 1 ? "s" : ""} attention` : "nothing needs attention"].filter(Boolean).join(" · ")
}

// ---------------------------------------------------------------- blocks

function judgementLines(doc, evaluation) {
  if (!evaluation.judgements.length) return []
  const lines = ["JUDGEMENTS TO ANSWER"]
  for (const { id, judgement: j } of evaluation.judgements) {
    const entry = doc.entries[id]
    const ev = evaluation.byId.get(id)
    const conflict = ev.support?.conflicts?.some((c) => c.from === j.key)
    const on = j.on ? ` on claim ${j.on}` : ""
    const what = j.verdict === "value" && j.value != null ? ` gives ${formatValue(j.value, entry.unit)}` : j.verdict && j.verdict !== "disagrees" ? ` (${j.verdict})` : ""
    lines.push(`  ${id} = ${formatValue(ev.value, entry.unit)} · ${conflict ? "CONFLICT, " : ""}judgement by ${j.by?.who ?? "a person"}${on}${what}: "${j.says ?? ""}"`)
    if (j.path) lines.push(`    path: ${j.path}`)
    lines.push(`    answer: assumptions_set with \`answers\`: [{ id: "${id}", judgement: "${j.key}", says }], after changing the value or with why it stands`)
  }
  return [...lines, ""]
}

function problemLines(problems, limit) {
  if (!problems.length) return []
  const lines = ["NEEDS ATTENTION"]
  for (const p of problems.slice(0, limit)) {
    lines.push(`  ${p.kind.padEnd(8)} ${p.text}`)
    if (p.fix) lines.push(`           fix: ${p.fix}`)
  }
  if (problems.length > limit) lines.push(`  …and ${problems.length - limit} more; assumptions_check lists them all`)
  return [...lines, ""]
}

/** Words for a result's confidence: "at least 7.1–12.8 kA; 71% of width from busbar_R_contact_mOhm (estimate); rests on 1 unstated spread". */
export function confidenceText(entry, ev, evaluation) {
  const c = ev.confidence
  if (!c) return ""
  const bits = []
  if (c.stated && isNumeric(c.stated) && c.atLeast) bits.push(`at least ${formatValue(c.stated, entry.unit)}`)
  if (c.unboundedBy?.length) bits.push(`unbounded because of ${c.unboundedBy.join(", ")}`)
  for (const s of c.shares?.slice(0, 2) ?? []) {
    const leaf = evaluation?.byId.get(s.id)
    bits.push(`${Math.round(s.share * 100)}% of width from ${s.id}${leaf?.support?.level ? ` (${leaf.support.level})` : ""}`)
  }
  if (c.unstated?.length) bits.push(`${c.unstated.length} unstated spread${c.unstated.length === 1 ? "" : "s"} (${c.unstated.join(", ")})`)
  if (c.unknowns?.length) bits.push(`${c.unknowns.length} unknown${c.unknowns.length === 1 ? "" : "s"} (${c.unknowns.join(", ")})`)
  bits.push(restsOnText(c.restsOn))
  return bits.join("; ")
}

/** The formula with values in, as a hand calculation: "a / b = 58.4 V / 6.09 mΩ = 9.59 kA". */
export function traceText(id, entry, evaluation) {
  const p = evaluation.parsed.get(id)
  const ev = evaluation.byId.get(id)
  if (!p?.formula) return entry.formula ?? ""
  const entries = new Proxy({}, { get: (_, key) => evaluation.byId.get(key) })
  const symbols = render(p.formula.ast)
  const values = render(p.formula.ast, (input) => {
    const v = entries[input]?.value
    return v == null ? `${input}?` : formatValue(v, evaluation.units?.get(input) ?? "")
  })
  return `${id} = ${symbols} = ${values} = ${ev.broken ? `(${ev.broken})` : `${formatValue(ev.value, entry.unit)}${formatBounds(ev.value) ? ` ${formatBounds(ev.value)}` : ""}`}`
}

/** The panel's five sections, as text. */
export function detailText(id, doc, evaluation, problems) {
  const entry = doc.entries[id]
  if (!entry) return `No entry '${id}'.`
  const ev = evaluation.byId.get(id)
  evaluation.units ??= new Map(Object.entries(doc.entries).map(([k, e]) => [k, e.unit ?? ""]))
  const lines = [figureLine(entryParts(id, entry, evaluation, { scan: doc.scan, problems }))]
  if (entry.label) lines.push(`  label: ${entry.label}`)
  if (entry.note) lines.push(`  note: ${entry.note}`)

  lines.push("  BASIS")
  switch (entry.basis) {
    case "claims": {
      const aside = new Map((entry.judgements ?? []).filter((j) => j.on).map((j) => [j.on, j]))
      for (const c of entry.claims ?? []) {
        const picked = (ev.used ?? []).includes(c.key)
        const set = aside.get(c.key)
        lines.push(`    ${c.key}${picked ? " (used)" : ""}${set && set.verdict !== "agrees" ? ` (${set.verdict}: ${set.says ?? ""})` : ""}: ${[c.sourceKind, c.subject].filter(Boolean).join(", ") || "source"} — ${c.source ?? "no source"}`)
        if (c.quote) lines.push(`      "${c.quote}" · read as ${c.reading ?? "?"}${c.factor && c.factor !== 1 ? ` · × ${c.factor}` : ""} · ${c.lost === "missing" ? "QUOTE NO LONGER IN THE SOURCE" : c.lost === "unavailable" ? "source can't be opened to check" : c.verified ? "found in the kept source" : "not verified"}${c.section ? ` · under "${c.section}"` : ""}`)
        if (c.conditions) lines.push(`      conditions: ${c.conditions}`)
      }
      if (entry.pick) lines.push(`    pick: ${entry.pick.rule}${entry.pick.claim ? ` ${entry.pick.claim}` : ""}${entry.pick.reason ? ` — ${entry.pick.reason}` : ""}`)
      break
    }
    case "estimate":
      lines.push(`    estimate: ${formatValue(entry.estimate?.value, entry.unit)} — ${entry.estimate?.reasoning ?? "no reasoning"}`)
      break
    case "unknown":
      lines.push(`    unknown${entry.unknown?.range ? `, range ${formatValue(entry.unknown.range, entry.unit)}` : ""}${entry.unknown?.settle ? `; settle by ${entry.unknown.settle}` : ""}`)
      break
    case "choice":
      lines.push(`    chosen: ${formatValue(entry.choice?.value, entry.unit)}${entry.choice?.rationale ? ` — ${entry.choice.rationale}` : ""}`)
      for (const a of entry.choice?.alternatives ?? []) lines.push(`    over ${formatValue(a.value, entry.unit)}${a.note ? ` — ${a.note}` : ""}`)
      break
    case "formula":
      lines.push(`    ${traceText(id, entry, evaluation)}`)
      if (ev.confidence) lines.push(`    ${confidenceText(entry, ev, evaluation)}`)
      break
    case "model":
      lines.push(`    ${entry.model?.name ?? "model"} (${entry.model?.url ?? "no url"}), tolerance ${entry.model?.tolerance ?? 0}${entry.model?.ranAt ? `, ran ${entry.model.ranAt}` : ""}`)
      for (const [input, v] of Object.entries(entry.model?.inputs ?? {})) lines.push(`    ran with ${input} = ${formatValue(v, doc.entries[input]?.unit)}`)
      for (const url of Object.keys(entry.model?.ran ?? {})) {
        const s = (ev.stale ?? []).find((r) => r.doc === url)
        lines.push(`    read ${doc.scan?.docs?.[url]?.path || url}${s ? ` · ${s.reason === "changed" ? "CODE CHANGED since the run" : "CAN'T BE OPENED"}` : ""}`)
      }
      if (!Object.keys(entry.model?.ran ?? {}).length) lines.push("    no documents recorded for the run: a change to the model can't be detected")
      break
    case "check": {
      const o = ev.outcome ?? {}
      lines.push(`    ${entry.check}${entry.appliesIf ? ` · applies if ${entry.appliesIf} (${o.applies})` : ""}`)
      lines.push(`    over bounds: ${o.result} · over stated spreads: ${o.stated} · at nominal: ${o.nominal ?? "no nominal"}`)
      if (o.lhs || o.rhs) lines.push(`    ${o.lhs ? formatValue(o.lhs) : "unbounded"} ${o.op} ${o.rhs ? formatValue(o.rhs) : "unbounded"}`)
      for (const s of o.settle ?? []) lines.push(`    ${s.id} ${s.why}${s.settles ? `; pinning it settles this (${s.settles})` : ""}`)
      break
    }
  }
  if (ev.outcome?.judged) {
    lines.push(`    judged: ${judgedWords(ev.outcome)}${ev.outcome.says ? ` — "${ev.outcome.says}"` : ""}`)
    if (ev.stale?.length) lines.push(`    stale: ${ev.stale.map(staleReason).join(", ")} since it was judged`)
  }

  lines.push("  INPUTS AND OUTPUTS")
  lines.push(...ioLines(id, doc, evaluation).map((l) => `    ${l}`))

  lines.push("  USED IN")
  const uses = usesOf(doc.scan, id)
  if (!doc.scan) lines.push("    not yet scanned")
  else if (!uses.length) lines.push("    no document")
  for (const u of uses.slice(0, 12)) lines.push(`    ${u.use} · ${u.doc}${u.part ? ` ${u.part}` : ""}:${u.line}  ${u.text}`)
  if (uses.length > 12) lines.push(`    …and ${uses.length - 12} more; assumptions_where with \`id\` lists them all`)

  lines.push("  JUDGEMENTS")
  const judgements = entry.judgements ?? []
  if (!judgements.length) lines.push("    no judgements")
  for (const j of judgements) {
    if (isVerdict(j)) {
      lines.push(`    ${j.key} · ${j.by?.kind === "person" ? j.by.who ?? "a person" : `the judge ${j.by?.session ?? "(no session)"}${j.verified ? ", verified" : ", unverified"}`}: ${j.verdict}${j.says ? ` — "${j.says}"` : ""}`)
      const read = [...Object.keys(j.reads?.entries ?? {}), ...Object.keys(j.reads?.docs ?? {})]
      if (read.length) lines.push(`      read: ${read.join(", ")}`)
      continue
    }
    lines.push(`    ${j.key} · ${j.by?.kind === "person" ? j.by.who ?? "a person" : "the agent"}${j.on ? ` on ${j.on}` : ""}: ${j.verdict}${j.value != null ? ` ${formatValue(j.value, entry.unit)}` : ""}${j.says ? ` — "${j.says}"` : ""}`)
    if (j.answer) lines.push(`      answered: "${j.answer.says}"`)
  }
  lines.push("    history: the register's document history (who changed it, when, and why)")
  return lines.join("\n")
}

// ---------------------------------------------------------------- structure

const BASIS_WORDS = { claims: "sourced", estimate: "estimated", choice: "decided", unknown: "unknown", formula: "calculated", model: "computed by a model", check: "requirements" }
const BASIS_ORDER = ["claims", "estimate", "choice", "unknown", "formula", "model", "check"]

/** An entry's value in words: a requirement's outcome, else its value and unit. */
export function valueText(id, doc, evaluation) {
  const entry = doc.entries?.[id]
  const ev = evaluation.byId.get(id)
  if (!entry || !ev) return "?"
  if (entry.basis === "check") return { fails: "FAILS", depends: "DEPENDS", holds: "holds", broken: "BROKEN" }[ev.outcome?.result] ?? ev.outcome?.result ?? "?"
  return formatValue(ev.value, entry.unit)
}

/** Why a result is stale, in words: "cable_ampacity_A moved, pack_I_cont_A stale". */
export function staleText(stale) {
  return (stale ?? []).map(staleReason).join(", ")
}

/** What a model result's run read of the register, which is all that can make it stale from here. */
export function readSetText(entry) {
  const reads = entry?.model?.reads
  if (!Array.isArray(reads)) {
    const n = Object.keys(entry?.model?.inputs ?? {}).length
    return `Its run is taken to have read its ${n} declared input${n === 1 ? "" : "s"}: of the register's entries, only those can make it stale.`
  }
  const ids = new Set(reads.flatMap((g) => Object.keys(g?.values ?? {})))
  const whole = reads.some((g) => g?.whole === "document") ? "the whole register document" : reads.some((g) => g?.whole === "export") ? "the register's export whole" : null
  return `Its run read ${whole ? `${whole} (${ids.size} entr${ids.size === 1 ? "y" : "ies"})` : `${ids.size} entr${ids.size === 1 ? "y" : "ies"}: ${[...ids].sort().join(", ")}`}: of the register's entries, only those can make it stale.`
}

/** What an entry is when it reads nothing. */
export function readsNothingText(entry) {
  return `${{ claims: "a sourced value", estimate: "an estimate", choice: "a decision", unknown: "an unknown", model: "a model result with no recorded inputs" }[entry?.basis] ?? "it"} reads no other entry`
}

/** An entry's inputs and outputs, a line each, as the panel shows them. */
export function ioLines(id, doc, evaluation, inputs = inputsOf(doc, evaluation)) {
  const io = entryIO(doc, evaluation, id, inputs)
  if (!io) return [`no entry ${id}`]
  const entry = doc.entries[id]
  const ev = evaluation.byId.get(id)
  const lines = []
  if (!io.inputs.length) lines.push(`inputs: none: ${readsNothingText(entry)}`)
  else {
    lines.push(`inputs (${io.inputs.length}):`)
    for (const i of io.inputs) {
      const ran = i.ranWith ? ` · ran with ${formatValue(i.ranWith, doc.entries[i.id]?.unit)}` : ""
      lines.push(`  ${i.id} = ${valueText(i.id, doc, evaluation)}${ran}${i.stale ? ` · ${i.stale === "moved" ? "MOVED since the run" : i.stale.toUpperCase()}` : ""}`)
    }
  }
  const leaves = [...(ev.leaves ?? [])].filter((l) => l !== id).sort((a, b) => RANK[evaluation.byId.get(a)?.support?.level ?? "weak"] - RANK[evaluation.byId.get(b)?.support?.level ?? "weak"] || (a < b ? -1 : 1))
  if (leaves.length) lines.push(`rests on: ${leaves.map((l) => `${l} (${evaluation.byId.get(l)?.support?.level ?? "?"})`).join(", ")}`)
  if (!io.outputs.length) lines.push("outputs: nothing in the register reads it")
  else {
    lines.push(`outputs (${io.outputs.length} direct, ${io.further.length} further):`)
    for (const o of io.outputs) lines.push(`  ${o.id} = ${valueText(o.id, doc, evaluation)}${o.stale ? ` · STALE: ${staleText(o.stale)}` : ""}`)
    if (io.further.length) lines.push(`  further: ${io.further.slice(0, 20).join(", ")}${io.further.length > 20 ? ` …and ${io.further.length - 20} more` : ""}`)
  }
  return lines
}

/**
 * The register's structure in words, as the Structure lens draws it: with no
 * target the map of groups, in flow order; a group's name for its entries
 * between the groups they read and the groups that read them; an entry's id
 * for its inputs and outputs.
 */
export function structureText(doc, evaluation, target = "") {
  const entries = doc.entries ?? {}
  const t = String(target ?? "").trim()
  const map = groupMap(doc, evaluation)
  if (t && t !== "all" && entries[t]) return [`STRUCTURE OF ${t} = ${valueText(t, doc, evaluation)} (group ${groupOf(t)})`, ...ioLines(t, doc, evaluation).map((l) => `  ${l}`)].join("\n")
  if (t && t !== "all" && !map.groups.has(t)) return `No group or entry "${t}". Groups: ${[...map.groups.keys()].join(", ")}.`
  const counted = (pairs) => pairs.map(([name, n]) => `${name} ${n}`).join(", ")
  if (t && t !== "all") {
    const g = groupGraph(doc, evaluation, t)
    const reads = map.links.filter((l) => l.to === t).sort((a, b) => b.n - a.n)
    const readBy = map.links.filter((l) => l.from === t).sort((a, b) => b.n - a.n)
    const inputs = inputsOf(doc, evaluation)
    const lines = [`STRUCTURE OF GROUP ${t}: ${g.ids.length} entries · reads ${reads.length ? counted(reads.map((l) => [l.from, l.n])) : "no other group"} · read by ${readBy.length ? counted(readBy.map((l) => [l.to, l.n])) : "no other group"}`]
    const outside = (id) => {
      const by = new Map()
      for (const r of evaluation.readers.get(id) ?? []) if (entries[r] && groupOf(r) !== t) by.set(groupOf(r), (by.get(groupOf(r)) ?? 0) + 1)
      return [...by].sort((a, b) => b[1] - a[1])
    }
    const line = (id) => {
      const ev = evaluation.byId.get(id)
      const ins = [...inputs.get(id)]
      const inside = [...(evaluation.readers.get(id) ?? [])].filter((r) => r !== id && entries[r] && groupOf(r) === t)
      const out = outside(id)
      const flags = [ev.stale ? `STALE: ${staleText(ev.stale)}` : null, g.moved.has(id) ? "MOVED since a result read it" : null].filter(Boolean)
      return `  ${id} = ${valueText(id, doc, evaluation)}${flags.length ? ` · ${flags.join(" · ")}` : ""}${ins.length ? ` · reads ${ins.sort().join(", ")}` : ""}${inside.length ? ` · read by ${inside.length} in ${t}` : ""}${out.length ? ` · and by ${counted(out)}` : ""}`
    }
    if (g.given.length) lines.push(`GIVEN (${g.given.length}): values that read no other entry`, ...g.given.map(line))
    if (g.computed.length) lines.push(`COMPUTED (${g.computed.length}): values a formula, check or model makes from others`, ...g.computed.map(line))
    if (g.unread.length) lines.push(`READ BY NOTHING AND READING NOTHING (${g.unread.length}): ${g.unread.join(", ")}`)
    lines.push("", "One entry's inputs and outputs: `structure` with its id. The whole map: `structure: \"all\"`.")
    return lines.join("\n")
  }
  const inside = [...map.groups.values()].reduce((s, g) => s + g.inside, 0)
  const lines = [`STRUCTURE: ${map.groups.size} groups (an id's first word), ${map.total} links between entries, ${inside} of them inside a group. Groups in flow order: each comes after the groups it reads.`]
  for (const name of map.order) {
    const g = map.groups.get(name)
    const kinds = BASIS_ORDER.filter((b) => g.basis[b]).map((b) => `${g.basis[b]} ${BASIS_WORDS[b]}`).join(", ")
    const reads = map.links.filter((l) => l.to === name).sort((a, b) => b.n - a.n)
    lines.push(`  ${name} ${g.ids.length} (${kinds})${g.stale ? ` · ${g.stale} STALE` : ""}${reads.length ? ` · reads ${counted(reads.map((l) => [l.from, l.n]))}` : " · reads no other group"}`)
  }
  const hot = map.links.filter((l) => l.stale)
  if (hot.length) {
    lines.push("STALE PATHS (a result went stale along each):")
    for (const l of hot) {
      const why = []
      for (const id of map.groups.get(l.to).ids) for (const s of evaluation.byId.get(id)?.stale ?? []) if (s.input && groupOf(s.input) === l.from) why.push(`${id} (${staleText([s])})`)
      lines.push(`  ${l.from} → ${l.to}: ${why.join(", ")}`)
    }
  }
  if (map.loose.length) lines.push(`NOT LINKED TO ANY OTHER GROUP: ${map.loose.map((n) => `${n} ${map.groups.get(n).ids.length}`).join(", ")}`)
  lines.push("", "One group's entries: `structure` with its name (\"pack\"). One entry's inputs and outputs: `structure` with its id.")
  return lines.join("\n")
}

// ---------------------------------------------------------------- reads

export const PAGE = 40

/** How many entries' detail one read gives: one can run to a few thousand characters. */
export const DETAIL_PAGE = 5

/**
 * What assumptions_read returns. With no filter: the summary, judgements,
 * problems, and one line per group. With `prefix` or `ids`: figure lines,
 * PAGE at a time; with `detail`, the five sections for each id, DETAIL_PAGE
 * ids at a time.
 */
export function readText(doc, evaluation, extraProblems = [], { ids = null, prefix = null, detail = false, page = 1 } = {}) {
  const entries = doc.entries ?? {}
  const problems = allProblems(evaluation, extraProblems)
  const lines = [...purposeLines(doc), summaryLine(doc, evaluation, problems), ""]
  lines.push(...judgementLines(doc, evaluation))
  lines.push(...problemLines(problems, ids || prefix ? 8 : 20))

  if (ids?.length && detail) {
    const start = (Math.max(1, page) - 1) * DETAIL_PAGE
    for (const id of ids.slice(start, start + DETAIL_PAGE)) lines.push(detailText(id, doc, evaluation, problems), "")
    const rest = ids.length - start - DETAIL_PAGE
    if (rest > 0) lines.push(`…${rest} more in detail, ${DETAIL_PAGE} at a time: ask for \`page\`: ${Math.max(1, page) + 1}`)
    return lines.join("\n").trimEnd()
  }
  let chosen = null
  if (ids?.length) chosen = ids.filter((id) => entries[id])
  else if (prefix) chosen = Object.keys(entries).filter((id) => id.startsWith(prefix))
  if (!chosen) {
    const groups = new Map()
    for (const id of Object.keys(entries).sort()) groups.set(groupOf(id), [...(groups.get(groupOf(id)) ?? []), id])
    for (const [group, members] of groups) lines.push(groupLine(group, members, entries, evaluation, problems))
    lines.push("", "Ask for a group with `prefix` (\"cell_\"), or entries with `ids` (and `detail: true` for their sources, trace and uses).")
    return lines.join("\n").trimEnd()
  }
  if (ids?.length) {
    const missing = ids.filter((id) => !entries[id])
    if (missing.length) lines.push(`No entries ${missing.join(", ")}.`)
  }
  const counts = useCounts(doc.scan)
  const ordered = []
  const byGroup = new Map()
  for (const id of chosen) byGroup.set(groupOf(id), [...(byGroup.get(groupOf(id)) ?? []), id])
  for (const [, members] of [...byGroup].sort(([a], [b]) => (a < b ? -1 : 1))) ordered.push(...sheetOrder(evaluation, entries, members))
  const start = (Math.max(1, page) - 1) * PAGE
  for (const id of ordered.slice(start, start + PAGE)) lines.push(`  ${figureLine(entryParts(id, entries[id], evaluation, { scan: doc.scan, counts, problems }))}`)
  if (ordered.length > start + PAGE) lines.push(`  …${ordered.length - start - PAGE} more: ask for \`page\`: ${Math.max(1, page) + 1}`)
  return lines.join("\n").trimEnd()
}

/** A check in progress, in words: "checking… 12 documents (9 unchanged), now thermal.ipynb · sources 3 of 13". */
export function progressText({ documents = null, sources = null } = {}) {
  const bits = []
  if (documents) bits.push(`${documents.opened} document${documents.opened === 1 ? "" : "s"}${documents.reused ? ` (${documents.reused} unchanged)` : ""}${documents.current && !sources ? `, now ${documents.current}` : ""}`)
  if (sources?.total) bits.push(`sources ${sources.done} of ${sources.total}`)
  return `checking… ${bits.join(" · ")}`.trimEnd()
}

/** Documents the last check couldn't open, one line each. */
export function unopenedText(scan) {
  const list = scan?.unopened ?? []
  if (!list.length) return []
  return [`COULDN'T OPEN (${list.length}): documents in the folder the check couldn't look at; check again once they're available`, ...list.slice(0, 30).map((u) => `  ${u.path || u.url}: ${u.why}`), ""]
}

/** What assumptions_check returns: everything to act on, in queue order, and where effort pays. */
export function checkText(doc, evaluation, extraProblems, { constants = [], drift = [], exports = [], pinned = null, heads = [], runs = [] } = {}) {
  const entries = doc.entries ?? {}
  const problems = allProblems(evaluation, extraProblems)
  const lines = [summaryLine(doc, evaluation, problems), ""]
  if (runs.length) {
    lines.push(`READ FROM MODEL DOCUMENTS (${runs.length}): results their new outputs give, recorded as runs`)
    for (const r of runs.slice(0, 40)) lines.push(`  ${r.id} = ${formatValue(r.value, entries[r.id]?.unit)}${r.was ? ` (was ${formatValue(r.was, entries[r.id]?.unit)})` : ""} · "${r.path || "a model"}" ${r.model?.by?.line ?? ""}`.trimEnd())
    if (runs.length > 40) lines.push(`  …and ${runs.length - 40} more`)
    lines.push("")
  }
  lines.push(...judgementLines(doc, evaluation))
  lines.push(...problemLines(problems, 60))

  const pays = []
  for (const id of Object.keys(entries).sort()) {
    const o = evaluation.byId.get(id)?.outcome
    if (o?.result !== "depends") continue
    for (const s of o.settle ?? []) pays.push(`  ${id}: ${s.id} ${s.why}${s.settles ? `; narrowing it settles ${id} (${s.settles})` : ""}`)
  }
  if (pays.length) lines.push("WHERE EFFORT PAYS (the measurement or source that would settle each requirement that depends)", ...pays.slice(0, 20), "")

  const judge = judgedToDo(doc, evaluation)
  if (judge.length) lines.push(`TO JUDGE (${judge.length}): ${judge.map((id) => `${id} (${evaluation.byId.get(id).outcome.result})`).join(", ")}. Run assumptions_judge with the deliverables as \`evidence\`; never write a verdict yourself.`, "")
  const asks = questionsFor(doc)
  if (asks.length) lines.push(`QUESTIONS FOR THE PERSON (${asks.length}): only they can settle these. Ask with ask_user, then set the entry to their answer (a choice, or a claim quoting them).`, ...asks.map((q) => `  ${q.id}: ${q.question}`), "")
  const unknowns = Object.keys(entries).filter((id) => entries[id].basis === "unknown" && entries[id].unknown?.ask !== "person").sort()
  if (unknowns.length) lines.push(`UNKNOWNS (${unknowns.length}): ${unknowns.join(", ")}. They compute like any value; each is a to-do, not a stop.`, "")

  if (constants.length) {
    lines.push(`CONSTANTS IN MODEL CODE (${constants.length}): numbers the register should hold`)
    for (const c of constants.slice(0, 30)) lines.push(`  ${c.doc}${c.part ? ` ${c.part}` : ""}:${c.line}  ${c.name} = ${c.value}${c.comment ? `  # ${c.comment}` : ""}`)
    if (constants.length > 30) lines.push(`  …and ${constants.length - 30} more`)
    lines.push("")
  }
  if (drift.length) {
    lines.push("DRIFTED COPIES: register names assigned a different number")
    for (const d of drift.slice(0, 30)) lines.push(`  ${d.doc}${d.part ? ` ${d.part}` : ""}:${d.line}  ${d.name} = ${d.written ?? d.value}, register says ${formatNumber(d.register)}`)
    lines.push("")
  }
  lines.push(...unopenedText(doc.scan))
  if (exports.length) lines.push(`Exports of this register: ${exports.map((e) => `${e.doc} (${e.url})`).join(", ")}`, "")
  lines.push("Problems are things to fix or to explain. Weak support, estimates and unknowns are reported, never blockers.")
  if (pinned) lines.push(`Checked at ${heads.join(",")}. Link the register as it stood: ${pinned}`)
  return lines.join("\n").trimEnd()
}

// ---------------------------------------------------------------- the job

/** The purpose as the first lines of a read: what the job is, before what's in it. */
export function purposeLines(doc) {
  const purpose = String(doc?.purpose ?? "").trim()
  return purpose ? [`PURPOSE: ${purpose}`] : []
}

/** Judged requirements that want a judge: unjudged, stale or unverified. Ids, sorted. */
export function judgedToDo(doc, evaluation) {
  return Object.keys(doc?.entries ?? {})
    .filter((id) => ["unjudged", "stale", "unverified"].includes(evaluation.byId.get(id)?.outcome?.judged ? evaluation.byId.get(id).outcome.result : null))
    .sort()
}

/** The job's questions for the person: unknowns with `ask: "person"`, [{ id, question }], by id. */
export function questionsFor(doc) {
  const entries = doc?.entries ?? {}
  return Object.keys(entries)
    .filter((id) => entries[id]?.basis === "unknown" && entries[id].unknown?.ask === "person")
    .sort()
    .map((id) => ({ id, question: String(entries[id].unknown?.settle || entries[id].label || "(no question written)") }))
}

const clip = (text, n) => {
  const s = String(text ?? "").replace(/\s+/g, " ").trim()
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}
const squashed = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase()

/**
 * Where a requirement comes from, in words: the person's words for a claim
 * on a session, a source's for any other claim, `estimated` for the agent's
 * inference, the predicate for a check. Never a number of a fact or result:
 * a check names its inputs, not their values.
 */
export function requirementSource(entry, ev) {
  switch (entry.basis) {
    case "check":
      return `computed: ${entry.check}${entry.appliesIf ? ` if ${entry.appliesIf}` : ""}`
    case "claims": {
      const used = (entry.claims ?? []).filter((c) => (ev?.used ?? []).includes(c.key))
      const c = used[0] ?? entry.claims?.[0]
      if (!c) return "no source"
      const who = c.sourceType === "agent-session" ? "the person said" : `${c.subject || c.sourceKind || "a source"} says`
      return c.quote ? `${who}: "${clip(c.quote, 200)}"` : `${who} so`
    }
    case "estimate":
      return "estimated"
    case "unknown":
      return "unknown"
    case "choice":
      return "decided"
    case "formula":
    case "model":
      return "computed"
  }
  return "no source"
}

/** A requirement's words: its label, else its value when that is words the source doesn't already quote. */
function requirementWords(entry, ev, source) {
  if (entry.label) return clip(entry.label, 160)
  if (typeof ev?.value === "string" && !squashed(source).includes(squashed(ev.value))) return clip(ev.value, 160)
  return ""
}

/** The size the standing view keeps to: it is delivered to the agent whole the first time. */
export const STANDING_LIMIT = 4000

/**
 * The register's standing view (the interface's `pin`): the job as the agent
 * should always have it. Title and purpose; requirements, each with where it
 * comes from and one outcome word; decisions; questions for the person.
 *
 * It is shown to the agent whenever it changes, as a diff, so it holds
 * nothing that moves without the job moving: no times, no heads, no values of
 * facts or results (a check shows its predicate and its outcome), entries in
 * id order. A write to anything it doesn't show leaves it byte for byte the
 * same. Bounded: past STANDING_LIMIT, the rest of a section is counted, not
 * shown.
 */
export function standingText(doc, evaluation) {
  const entries = doc?.entries ?? {}
  const ids = Object.keys(entries).sort()
  const purpose = String(doc?.purpose ?? "").trim()
  const head = [`JOB: ${clip(doc?.title || "Assumptions", 120)}`, `PURPOSE: ${purpose ? clip(purpose, 900) : "not written yet (assumptions_set with `purpose`)"}`]

  const requirements = ids
    .filter((id) => entries[id].basis === "check" || evaluation.byId.get(id)?.outcome?.judged)
    .map((id) => {
      const entry = entries[id]
      const ev = evaluation.byId.get(id)
      const source = requirementSource(entry, ev)
      const words = requirementWords(entry, ev, source)
      return `  ${id}${words ? `: ${words}` : ""} · ${source} · ${ev?.outcome?.result ?? "unchecked"}`
    })
  const decisions = ids
    .filter((id) => entries[id].basis === "choice")
    .map((id) => {
      const c = entries[id].choice ?? {}
      return `  ${id}: ${formatValue(c.value ?? null, entries[id].unit)}${c.rationale ? ` — ${clip(c.rationale, 120)}` : ""}`
    })
  const questions = questionsFor(doc).map((q) => `  ${q.id}: ${clip(q.question, 200)}`)

  const sections = [
    ["REQUIREMENTS", requirements, "none yet"],
    ["DECISIONS", decisions, "none yet"],
    ["QUESTIONS FOR THE PERSON", questions, "none"],
  ]
  // Each section gets an equal share of what the head leaves, and a section
  // that needs less hands the rest on, so one long list can't hide the others.
  let left = STANDING_LIMIT - head.join("\n").length
  const out = [...head]
  sections.forEach(([title, lines, empty], i) => {
    const share = Math.floor(left / (sections.length - i))
    const block = [""]
    if (!lines.length) block.push(`${title}: ${empty}`)
    else {
      block.push(title)
      let used = block.join("\n").length
      for (const [n, line] of lines.entries()) {
        const rest = lines.length - n
        const more = `  …and ${rest} more (assumptions_read)`
        // Room for this line and, unless it is the last, for counting the rest after it.
        if (used + line.length + 1 + (rest > 1 ? more.length + 1 : 0) > share) {
          block.push(more)
          break
        }
        block.push(line)
        used += line.length + 1
      }
    }
    out.push(...block)
    left -= block.join("\n").length + 1
  })
  return out.join("\n")
}
