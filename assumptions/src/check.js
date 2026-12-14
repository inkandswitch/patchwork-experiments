/**
 * The folder check and model runs, shared by the view and the agent tools so
 * a person and the agent do exactly the same thing.
 *
 * checkFolder   scan the task folder and every document a model run read,
 *               save the scan, write every result back. The view's "Check
 *               the folder" button and its rescan on open call it, and so
 *               does assumptions_check.
 * runsToRead    model results to read from their documents. A notebook that
 *               prints "id value" lines gives its results; when its outputs
 *               change (it was run), the check records the run itself: the
 *               printed value, the document's heads and code, and as inputs
 *               the values its own code assigns (what it ran with). Nobody
 *               copies a result by hand. A linked notebook's run record
 *               (metadata.patchwork.run, from jupyter-linked) says more: only
 *               a run that finished well counts, and its read set is what
 *               it read of the register, per entry, with the value there at
 *               the heads it read it (`model.reads`).
 * runRecord     what a model run records about the documents it read: each
 *               one's heads and code fingerprint, and when. For a model that
 *               prints nothing, a person records a run from the panel, the
 *               agent with assumptions_set.
 *
 * A run is stale when a value it read is now different beyond its tolerance,
 * or when the code of a document it read no longer has the fingerprint it
 * ran with; a read of what the run itself writes is a cycle (see evaluate in
 * register.js). Re-running is manual for now, by a person or the agent; the
 * register only says what is out of date.
 *
 * A check writes only what changes a value or a verdict. Heads, times and
 * run fingerprints say when, not what: a run that gives the same result from
 * the same values and code is the same run, and a document whose version
 * moved with nothing else new is the same document, so neither writes. That
 * is what keeps the register and a model that re-renders on every change to
 * it from answering each other.
 *
 * Verdicts the same way (judged.js): the documents a verdict read are
 * scanned with the run documents, so a changed code fingerprint makes the
 * verdict stale, and each agent verdict's session is opened to verify it
 * (`verified`), written only when that changes.
 *
 * Sources the same way: every claim records the version of its kept source
 * its quote was found in (`seen`). When the source's fingerprint moves, the
 * check looks for the quote again, since that needs no judgement: found, the
 * claim is checked against the new version; gone, the claim is no longer
 * verified and says so (`lost`), until the quote is back or the claim changes.
 */

import { isVerdict, judgeAnswered } from "./judged.js"
import { locate, quoteIn } from "./quote.js"
import { evaluate, materialize, writeSet } from "./register.js"
import { datatypeText } from "./registry.js"
import { observedUse } from "./uses.js"
import { plainValue } from "./values.js"
import { codeOf, limiter, nameIndex, openWithin, scanFolder, sourceFingerprint, sourceText, stopped } from "./where.js"

const CONCURRENCY = 8

export const headsOf = (handle) => (typeof handle?.heads === "function" ? [...(handle.heads() ?? [])] : [])
export const plain = (value) => (value == null ? value : JSON.parse(JSON.stringify(value)))

/** JSON with keys in order, so a record read back from Automerge (keys sorted) equals the one it was written from. */
export function canonical(value) {
  return JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v))
}
const strip = (url) => String(url).split("#")[0]

/** Save a scan, rewriting only the documents whose record changed. Inside a change. */
export function writeScan(d, scan) {
  if (!d.scan) {
    d.scan = plain(scan)
    return
  }
  for (const key of ["at", "time", "idsKey", "unopened", "read", "reused", "truncated", "folder"]) {
    if (canonical(d.scan[key] ?? null) !== canonical(scan[key] ?? null)) d.scan[key] = plain(scan[key] ?? null)
  }
  for (const part of ["docs", "sources"]) {
    const want = scan[part] ?? {}
    if (!d.scan[part]) d.scan[part] = {}
    for (const url of Object.keys(d.scan[part])) if (!(url in want)) delete d.scan[part][url]
    for (const [url, record] of Object.entries(want)) {
      if (canonical(d.scan[part][url] ?? null) !== canonical(record)) d.scan[part][url] = plain(record)
    }
  }
}

const kept = (url) => /^automerge:/.test(String(url ?? ""))

/**
 * A kept source's text: what its datatype gives as `asSource(doc, "txt")`
 * when the registry has one that does (an agent session gives the person's
 * words, one message a paragraph), else its readable fields (sourceText).
 */
export async function sourceTextOf(doc) {
  return (await datatypeText(doc)) ?? sourceText(doc)
}

/** A kept source as it is now: its text, datatype and the version it was read at, or null if it can't be opened. */
export async function readSource(repo, url) {
  if (!kept(url) || !repo) return null
  try {
    const handle = await repo.find(String(url))
    const doc = handle.doc()
    if (!doc) return null
    const heads = headsOf(handle)
    const text = await sourceTextOf(doc)
    return { text, seen: { heads, text: sourceFingerprint(doc, heads, text) }, title: doc.title || doc.name || null, type: typeof doc["@patchwork"]?.type === "string" ? doc["@patchwork"].type : null }
  } catch {
    return null
  }
}

/** Every kept source a claim with a quote cites. */
export function claimSources(entries) {
  const out = new Set()
  for (const entry of Object.values(entries ?? {})) for (const c of entry?.claims ?? []) if (c.quote && kept(c.source)) out.add(String(c.source))
  return [...out].sort()
}

/**
 * Read every cited source (reusing the fingerprint of any whose heads haven't
 * moved) and say which claims need their quote looked for again. Returns
 * { sources: { [url]: { heads, text, path } | { missing: true } }, rechecks: [{ id, key, set }] }.
 */
async function recheckSources(repo, entries, previous, { signal = null, onProgress = null, timeout } = {}) {
  const sources = {}
  const texts = new Map()
  const handles = new Map()
  const urls = claimSources(entries)
  const limit = limiter(CONCURRENCY)
  let done = 0
  onProgress?.({ phase: "sources", done, total: urls.length })
  await Promise.all(
    urls.map((url) =>
      limit(async () => {
        let handle
        try {
          handle = await openWithin((u) => repo.find(u), url, { ms: timeout, signal })
          if (!handle.doc()) throw new Error("empty")
        } catch (error) {
          if (error?.name === "AbortError") throw error
          sources[url] = { missing: true }
          return
        } finally {
          done++
          onProgress?.({ phase: "sources", done, total: urls.length })
        }
        handles.set(url, handle)
        const heads = headsOf(handle)
        const before = previous?.[url]
        const doc = handle.doc()
        if (before?.text && heads.length && JSON.stringify(before.heads) === JSON.stringify(heads)) sources[url] = before
        else {
          texts.set(url, await sourceTextOf(doc))
          sources[url] = { heads, text: sourceFingerprint(doc, heads, texts.get(url)), path: doc.title || doc.name || null }
        }
      }),
    ),
  )
  if (signal?.aborted) throw stopped()
  const textOf = async (url) => {
    if (!texts.has(url)) texts.set(url, await sourceTextOf(handles.get(url).doc()))
    return texts.get(url)
  }
  const rechecks = []
  for (const [id, entry] of Object.entries(entries ?? {})) {
    for (const c of entry?.claims ?? []) {
      if (!c.quote || !kept(c.source)) continue
      const now = sources[String(c.source)]
      if (now.missing) {
        if (c.lost !== "unavailable") rechecks.push({ id, key: c.key, set: { lost: "unavailable" } })
        continue
      }
      if (c.seen?.text === now.text && c.lost !== "unavailable") continue
      const seen = { heads: now.heads, text: now.text }
      const text = await textOf(String(c.source))
      const where = quoteIn(text, c.quote) ? locate(text, c.quote) : null
      const set = where ? { seen, lost: null, verified: true, section: where.section ?? null, context: where.context ?? null } : { seen, lost: "missing", verified: false }
      rechecks.push({ id, key: c.key, set })
    }
  }
  return { sources, rechecks }
}

/** Every agent verdict, to verify: [{ id, key, session, verdict, verified }]. */
export function agentVerdicts(entries) {
  const out = []
  for (const [id, entry] of Object.entries(entries ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
    for (const j of entry?.judgements ?? []) if (isVerdict(j) && j.by?.kind === "agent") out.push({ id, key: j.key, session: j.by.session ?? null, verdict: j.verdict, words: j.words ?? null, verified: j.verified === true })
  }
  return out
}

/** Every document a verdict read, for the scan to fingerprint: its code moving makes the verdict stale. */
export function verdictDocuments(entries) {
  const out = new Set()
  for (const entry of Object.values(entries ?? {})) for (const j of entry?.judgements ?? []) if (isVerdict(j)) for (const url of Object.keys(j.reads?.docs ?? {})) if (kept(url)) out.add(strip(url))
  return [...out].sort()
}

/**
 * Verify agent verdicts against their sessions (judged.js judgeAnswered):
 * [{ id, key, verified }] for each whose `verified` should change. A verdict
 * with no session is never verified. A session that can't be opened now
 * leaves the verdict as it was: being unreachable disproves nothing, and a
 * verdict is never verified without its session having been read.
 */
export async function verifyVerdicts(repo, entries, { signal = null, timeout, register = null } = {}) {
  const sessions = new Map()
  const open = (url) => {
    if (!sessions.has(url)) {
      sessions.set(
        url,
        openWithin((u) => repo.find(u), url, { ...(timeout ? { ms: timeout } : {}), signal })
          .then((handle) => handle?.doc?.() ?? null)
          .catch((error) => {
            if (error?.name === "AbortError") throw error
            return null
          }),
      )
    }
    return sessions.get(url)
  }
  const out = []
  for (const v of agentVerdicts(entries)) {
    let verified = false
    if (kept(v.session) && repo) {
      const session = await open(String(v.session))
      if (!session) continue
      // A verdict that records no words was given before they were recorded: it verifies nothing.
      verified = v.words != null && judgeAnswered(session, v.id, v.verdict, { register, words: v.words })
    }
    if (verified !== v.verified) out.push({ id: v.id, key: v.key, verified })
  }
  return out
}

/** Write verification results onto their verdicts. Inside a change. */
export function writeVerified(d, verifications) {
  for (const { id, key, verified } of verifications) {
    const j = (d.entries?.[id]?.judgements ?? []).find((x) => x.key === key)
    if (j && (j.verified === true) !== verified) j.verified = verified
  }
}

/** Re-evaluate and write every entry's results back. Inside a change. */
export function settle(d) {
  const evaluation = evaluate(d)
  materialize(d, evaluation)
  return evaluation
}

/** Every document a model result comes from or its run read. */
export function runDocuments(entries) {
  const out = new Set()
  for (const entry of Object.values(entries ?? {})) {
    if (entry?.basis !== "model") continue
    for (const url of Object.keys(entry.model?.ran ?? {})) out.add(url)
    if (kept(entry.model?.url)) out.add(strip(entry.model.url))
  }
  return [...out].sort()
}

/** What a run read for an input: the values the document's own code assigns it, over the register's now. */
function ranWith(input, record, now) {
  const assigned = {}
  for (const a of record.assigns ?? []) {
    if (a.name === input) assigned.nominal = a.value
    else if (a.name === `${input}_min`) assigned.min = a.value
    else if (a.name === `${input}_max`) assigned.max = a.value
  }
  const base = plainValue(now ?? null)
  if (!Object.keys(assigned).length) return base
  return { ...(base && typeof base === "object" ? base : {}), ...assigned }
}

/**
 * What a linked notebook's run record says it read of this register, per
 * version read: [{ heads, whole, names, ids }], in the order first read.
 * `whole` is "export" when it read the export whole (an import of the
 * register, or the json view's root), "document" when it read the raw
 * document whole (path [] or ["entries"]), else null. `names` are names it
 * read from the json view (`[name, …]`, an id or id_min / id_max); `ids` are
 * entries it read from the raw document (`["entries", id, …]`). A read with no
 * paths reads the whole. Raw paths outside `entries` (title, scan) are not
 * values and aren't counted.
 */
export function registerReads(run, registerUrl) {
  const groups = new Map()
  if (!run || !registerUrl) return []
  const mine = (url) => strip(url) === strip(registerUrl)
  const group = (heads) => {
    if (!heads?.length) return null
    const key = [...heads].sort().join(",")
    if (!groups.has(key)) groups.set(key, { heads: [...heads], whole: null, names: [], ids: [] })
    return groups.get(key)
  }
  const widen = (g, whole) => (g.whole = g.whole === "document" || whole === "document" ? "document" : whole)
  for (const i of run.imports ?? []) {
    const g = mine(i.docUrl) && i.as !== "missing" ? group(i.heads) : null
    if (g) widen(g, "export")
  }
  for (const r of run.reads ?? []) {
    const g = mine(r.docUrl) ? group(r.heads) : null
    if (!g) continue
    const json = r.as === "json"
    if (!r.paths || r.paths.some((p) => p.length === 0 || (!json && p.length === 1 && p[0] === "entries"))) widen(g, json ? "export" : "document")
    for (const p of r.paths ?? []) {
      if (json && p.length) g.names.push(String(p[0]))
      else if (!json && p.length > 1 && p[0] === "entries") g.ids.push(String(p[1]))
    }
  }
  return [...groups.values()]
}

/**
 * The values a run read, for `model.reads`: for each version of the register
 * it read (registerReads), every entry it read and its value there. What the
 * export gave it leaves out what the run's document writes (asSource's
 * `for`), so an export or json read can't include its own writes; a raw read
 * can. `registerAt(heads)` gives the register's entries at those heads, or
 * null when they aren't in its history: then the values are null, and the
 * run's result is stale until it runs again.
 */
export function readValues(groups, registerAt, url) {
  return groups.map(({ heads, whole, names, ids }) => {
    const then = registerAt?.(heads) ?? null
    if (!then) return { heads, whole, values: null }
    const writes = writeSet(then, [url])
    const exported = (id) => id in then && then[id]?.basis !== "check" && !writes.has(id)
    const index = nameIndex(then)
    const read = new Set()
    if (whole === "document") for (const id of Object.keys(then)) read.add(id)
    if (whole === "export") for (const id of Object.keys(then)) if (exported(id)) read.add(id)
    for (const name of names) if (exported(index.get(name))) read.add(index.get(name))
    for (const id of ids) read.add(id)
    return { heads, whole, values: Object.fromEntries([...read].sort().map((id) => [id, plainValue(then[id]?.value ?? null)])) }
  })
}

/** What a model record says, without when: its value, the values it read, and the code of each document. Equal for the same run read again. */
function substance(model) {
  return canonical({
    value: plainValue(model?.value ?? null),
    inputs: Object.fromEntries(Object.entries(model?.inputs ?? {}).map(([id, v]) => [id, plainValue(v ?? null)])),
    reads: Array.isArray(model?.reads) ? model.reads.map((g) => ({ whole: g.whole ?? null, values: g.values ?? null })) : null,
    code: Object.fromEntries(Object.entries(model?.ran ?? {}).map(([url, r]) => [url, r?.code ?? null])),
  })
}

/**
 * Write a model record over the one an entry has, field by field, so a run
 * that changes one value read rewrites that value and not the whole record.
 * Inside a change.
 */
export function writeModel(entry, model) {
  if (!entry.model) {
    entry.model = plain(model)
    return
  }
  const m = entry.model
  for (const key of Object.keys(m)) if (!(key in model)) delete m[key]
  for (const [key, want] of Object.entries(model)) {
    if (canonical(m[key] ?? null) === canonical(want ?? null)) continue
    const sameShape = key === "reads" && Array.isArray(m.reads) && Array.isArray(want) && m.reads.length === want.length && want.every((g, i) => g.values && m.reads[i]?.values && (g.whole ?? null) === (m.reads[i].whole ?? null))
    if (!sameShape) {
      m[key] = plain(want)
      continue
    }
    want.forEach((g, i) => {
      const have = m.reads[i]
      if (canonical(have.heads) !== canonical(g.heads)) have.heads = plain(g.heads)
      for (const id of Object.keys(have.values)) if (!(id in g.values)) delete have.values[id]
      for (const [id, v] of Object.entries(g.values)) if (canonical(have.values[id] ?? null) !== canonical(v ?? null)) have.values[id] = plain(v)
    })
  }
}

/**
 * Model results whose document has new outputs giving them: [{ id, url,
 * value, was, model }] where `model` is the entry's new model record. Pure:
 * reads the register and a scan, changes nothing. `registerAt(heads)` gives
 * the register's entries at earlier heads, for a run record that says which
 * version of the register the run read.
 */
export function runsToRead(doc, scan, evaluation = evaluate(doc), { registerUrl = null, registerAt = null } = {}) {
  const out = []
  // What each document's new outputs give: a result the same run gave is what
  // another result of that run read, whatever the register held before. Only
  // that document's own results count: a run that prints an input for show
  // (pack_parallel = 4) hasn't computed it.
  const resultOf = (url, id) => {
    const e = doc?.entries?.[id]
    return e?.basis === "model" && ((kept(e.model?.url) && strip(e.model.url) === url) || url in (e.model?.ran ?? {}))
  }
  const given = new Map()
  for (const [url, record] of Object.entries(scan?.docs ?? {})) for (const o of record.outputs ?? []) if (resultOf(url, o.id)) given.set(`${url}|${o.id}`, o.value)
  for (const [id, entry] of Object.entries(doc?.entries ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (entry.basis !== "model") continue
    const urls = [...new Set([kept(entry.model?.url) ? strip(entry.model.url) : null, ...Object.keys(entry.model?.ran ?? {})].filter(Boolean))]
    for (const url of urls) {
      const record = scan?.docs?.[url]
      const mine = record?.outputs?.find((o) => o.id === id)
      if (!mine || record.missing) continue
      if (entry.model?.ran?.[url]?.runKey === record.runKey) break
      // A notebook still running is writing its outputs: read nothing yet. A run
      // record that describes these outputs is trusted only when the run
      // finished well; one about other outputs (run since by other means) is
      // set aside, and the outputs are read as any notebook's are.
      if (record.run?.status === "running") break
      const run = record.run && record.run.outputs === record.runKey ? record.run : null
      if (run && (run.status !== "ok" || !run.finished)) break
      // Its read set: what the run record says it read of the register, with
      // the values there. A run that says nothing about reading the register
      // read its declared inputs.
      const groups = registerReads(run, registerUrl)
      const reads = groups.length ? readValues(groups, registerAt, url) : null
      const ran = {}
      for (const other of Object.keys(entry.model?.ran ?? {})) {
        const r = scan.docs?.[other]
        ran[other] = r && !r.missing ? { heads: r.heads, code: r.code, runKey: r.runKey ?? null } : entry.model.ran[other]
      }
      // The code the run had: for a document that keeps its run, as of that run's heads.
      ran[url] = { heads: record.heads, code: record.runCode ?? record.code, runKey: record.runKey }
      // What the run read for each input: the same run's own result; else the
      // register as the run record says it read it; else what the code assigns,
      // over the register now.
      const atHeads = (input) => {
        const group = reads?.find((g) => g.values && input in g.values)
        return group ? group.values[input] : undefined
      }
      const inputs = Object.fromEntries(
        Object.keys(entry.model?.inputs ?? {}).map((input) => {
          if (given.has(`${url}|${input}`)) return [input, plainValue(given.get(`${url}|${input}`))]
          const then = atHeads(input)
          return [input, then !== undefined ? then : ranWith(input, record, evaluation.byId.get(input)?.value)]
        }),
      )
      const by = { kind: "document", url, line: `${mine.part}:${mine.line}`, ...(run?.by ? { runBy: run.by } : {}) }
      const model = { ...plain(entry.model), value: mine.value, ran, ranAt: scan.time, at: [...(scan.at ?? [])], inputs, by, reads }
      if (!reads) delete model.reads
      // The same result from the same values and code is the run already
      // recorded, whatever its heads, time or fingerprint: nothing to write.
      if (substance(entry.model) !== substance(model)) out.push({ id, url, path: record.path, value: mine.value, was: entry.model?.value ?? null, model })
      break
    }
  }
  return out
}

/**
 * What a scanned document says: its uses, code, outputs and run, without its
 * heads, its run's fingerprint or the heads and times in its run record,
 * which say when, not what.
 */
export function said(record) {
  if (!record) return "null"
  const { heads, runKey, run, ...rest } = record
  const what = run ? { status: run.status ?? null, by: run.by ?? null, imports: (run.imports ?? []).map((i) => ({ docUrl: i.docUrl, as: i.as })), reads: (run.reads ?? []).map((r) => ({ docUrl: r.docUrl, as: r.as, paths: r.paths ?? null })) } : null
  return canonical({ ...rest, run: what })
}

/** Whether a rescan says anything the saved one doesn't: a document changed, or a run is newer than the saved scan. */
export function worthSaving(previous, scan, entries) {
  if (!previous) return true
  if (Boolean(previous.truncated) !== Boolean(scan.truncated)) return true
  if (canonical(previous.unopened ?? []) !== canonical(scan.unopened ?? [])) return true
  const before = Object.keys(previous.docs ?? {})
  if (before.length !== Object.keys(scan.docs).length) return true
  for (const [url, record] of Object.entries(scan.docs)) if (said(previous.docs?.[url]) !== said(record)) return true
  if (Object.values(entries ?? {}).some((e) => e?.basis === "model" && e.model?.ranAt && !(previous.time >= e.model.ranAt))) return true
  // A verdict that read documents is judged against a scan newer than it, as a run is.
  return Object.values(entries ?? {}).some((e) => (e?.judgements ?? []).some((j) => isVerdict(j) && j.time && Object.keys(j.reads?.docs ?? {}).length && !(previous.time >= j.time)))
}

/**
 * Scan and save. `quiet` (the view's rescan on open) writes nothing when the
 * rescan found nothing new, so opening a register doesn't add a change.
 * `onProgress` hears each document and source as it opens; `signal` stops
 * the check, and a stopped check writes nothing. Returns { scan, saved,
 * stopped }; scan is null when there is nothing to scan.
 */
export async function checkFolder(handle, repo, { folderUrl = null, message = "check", quiet = false, signal = null, onProgress = null, timeout } = {}) {
  const doc = handle.doc() ?? {}
  const folder = folderUrl || doc.scope || null
  const also = [...new Set([...runDocuments(doc.entries), ...verdictDocuments(doc.entries)])].sort()
  const verdicts = agentVerdicts(doc.entries)
  if (!folder && !also.length && !claimSources(doc.entries).length && !verdicts.length) return { scan: null, saved: false, stopped: false, runs: [] }
  let scan, sources, rechecks, verifications
  try {
    scan = await scanFolder(repo, { entries: doc.entries ?? {}, registerUrl: handle.url, folderUrl: folder, also, previous: doc.scan ?? null, at: headsOf(handle), signal, onProgress, ...(timeout ? { timeout } : {}) })
    ;({ sources, rechecks } = await recheckSources(repo, doc.entries, doc.scan?.sources, { signal, onProgress, ...(timeout ? { timeout } : {}) }))
    verifications = await verifyVerdicts(repo, doc.entries, { signal, register: handle.url, ...(timeout ? { timeout } : {}) })
  } catch (error) {
    if (error?.name === "AbortError") return { scan: null, saved: false, stopped: true, runs: [] }
    throw error
  }
  if (signal?.aborted) return { scan: null, saved: false, stopped: true, runs: [] }
  scan.sources = sources
  const sourcesMoved = canonical(sources) !== canonical(doc.scan?.sources ?? {})
  // The register at the heads a run record says the run read it at (cached
  // per heads); null when they aren't in its history (a register replaced by a
  // shallow copy, say), where a view would be the empty document.
  const views = new Map()
  const registerAt = (heads) => {
    const key = [...heads].sort().join(",")
    if (!views.has(key)) {
      try {
        const known = typeof handle.containsHeads === "function" ? handle.containsHeads([...heads]) : true
        views.set(key, known && typeof handle.view === "function" ? plain(handle.view([...heads]).doc()?.entries ?? null) : null)
      } catch {
        views.set(key, null)
      }
    }
    return views.get(key)
  }
  const runs = runsToRead(doc, scan, evaluate(doc), { registerUrl: handle.url, registerAt })
  if (quiet && !runs.length && !rechecks.length && !verifications.length && !sourcesMoved && !worthSaving(doc.scan, scan, doc.entries)) return { scan, saved: false, stopped: false, runs }
  handle.change(
    (d) => {
      writeScan(d, scan)
      writeVerified(d, verifications)
      for (const run of runs) if (d.entries?.[run.id]?.basis === "model") writeModel(d.entries[run.id], run.model)
      for (const { id, key, set } of rechecks) {
        const claim = (d.entries?.[id]?.claims ?? []).find((c) => c.key === key)
        if (claim) for (const [field, value] of Object.entries(set)) claim[field] = plain(value)
      }
      const evaluation = settle(d)
      // A reference entry a model now reads: the mark is outdated, so correct it quietly.
      for (const [id, entry] of Object.entries(d.entries ?? {})) {
        if (entry.use?.intent === "reference" && observedUse(id, entry, evaluation.readers, d.scan) === "model") entry.use.intent = "model"
      }
    },
    { message: `${typeof message === "function" ? message(scan) : message}${runs.length ? `; read ${runs.length} model result${runs.length === 1 ? "" : "s"} from ${[...new Set(runs.map((r) => r.path || "a model"))].join(", ")}` : ""}` },
  )
  return { scan, saved: true, stopped: false, runs }
}

/**
 * What a run records about the documents it read: { ran: { [url]: { heads,
 * code } }, ranAt }. A URL pinned to heads (automerge:…#heads) is the version
 * the run used; an unpinned one is the document as it is now. Throws, naming
 * the document, when one can't be opened.
 */
export async function runRecord(repo, urls) {
  const ran = {}
  for (const url of urls) {
    let handle
    try {
      handle = await openWithin((u) => repo.find(u), String(url))
    } catch (error) {
      throw new Error(`couldn't open ${url}, which the run read (${error.message})`)
    }
    const heads = headsOf(handle)
    ran[strip(url)] = { heads, code: codeOf(handle.doc(), heads) }
  }
  return { ran, ranAt: new Date().toISOString() }
}

/** Record a model entry's inputs as they are now. On a plain entry or inside a change. */
export function recordInputs(entry, evaluation) {
  for (const input of Object.keys(entry.model?.inputs ?? {})) entry.model.inputs[input] = plainValue(evaluation.byId.get(input)?.value ?? null)
}
