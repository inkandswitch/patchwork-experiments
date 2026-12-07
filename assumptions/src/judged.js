/**
 * Judged requirements: requirements no check can decide ("the display is
 * readable in sun"), settled by a verdict instead.
 *
 * A requirement is judged when it has no check and its value is not a number
 * (a numeric requirement is a limit a check reads). Its verdicts are
 * judgements with `on: null` and `verdict` met | unmet | unclear:
 *
 *   { key, by, at, time, on: null, verdict, says,
 *     reads: { entries: { [id]: value as read }, docs: { [url]: { heads, code } } },
 *     verified }
 *
 * `by` is { kind: "person", who? } or { kind: "agent", session }: the judge
 * session that gave it. `verified` is written by the check (and by
 * assumptions_judge) after opening that session; nobody else writes it.
 *
 * The outcome is the latest verdict that counts. A person's counts as given.
 * An agent's counts only when verified: its session is a judge session
 * (`delegation.role === "judge"`, written by the agent runtime, which no tool
 * can write) whose recorded answer holds the same verdict for the same id. So
 * no session can mark its own work met, as no claim counts until its quote is
 * found in its source.
 *
 * A verdict is stale exactly when something it read moved: an entry whose
 * value now differs from the value read (the comparison model read sets use),
 * an entry that is gone, or a document whose code fingerprint (codeOf) the
 * last scan found different, once the scan is newer than the verdict. That is
 * the register's one staleness rule; pinned over a finite space of cases in
 * judged.test.js. A write to anything it didn't read can't make it stale.
 *
 * Pure apart from nothing: the check opens sessions and scans documents, and
 * writes back what it found; this module reads what was written.
 */

import { isNumeric, moved, plainValue } from "./values.js"

export const VERDICTS = ["met", "unmet", "unclear"]
/** Every outcome a judged requirement can have. */
export const JUDGED_OUTCOMES = ["met", "unmet", "unclear", "unjudged", "stale", "unverified"]

/** A string as Automerge may hold it: plain, or an ImmutableString. */
const str = (v) => (v == null ? "" : typeof v === "string" ? v : typeof v.val === "string" ? v.val : String(v))

/** Is this judgement a verdict on the requirement as a whole? */
export const isVerdict = (j) => !!j && j.on == null && VERDICTS.includes(j.verdict)

/** Is this a requirement settled by judgement: no check, and words rather than a number? */
export function isJudgedRequirement(entry, value) {
  return entry?.kind === "requirement" && entry.basis !== "check" && !isNumeric(value)
}

/** Does a verdict count: a person's always, an agent's once verified. */
export const counts = (j) => j?.by?.kind === "person" || (j?.by?.kind === "agent" && j.verified === true)

const sorted = (object) => Object.entries(object ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))

/**
 * Why a verdict is stale, or []: [{ input, reason: "moved" | "gone", was, now }]
 * for entries, [{ doc, path, reason: "changed" | "unavailable" }] for
 * documents. `byId` is the evaluation's; `scan` the register's last scan.
 */
export function verdictStale(j, byId, scan, entry = null) {
  const reasons = []
  if (entry && j?.words != null && str(j.words) !== judgedWords(entry)) reasons.push({ reason: "reworded" })
  for (const [id, recorded] of sorted(j?.reads?.entries)) {
    const now = byId.get(id)
    if (!now || now.missing) reasons.push({ input: id, reason: "gone" })
    else if (moved(recorded ?? null, now.value ?? null, 0)) reasons.push({ input: id, reason: "moved", was: recorded ?? null, now: now.value ?? null })
  }
  // A scan older than the verdict saw the documents before the judge read them.
  if (scan?.time && j?.time && scan.time >= j.time) {
    for (const [url, read] of sorted(j?.reads?.docs)) {
      const now = scan.docs?.[url]
      if (!now) continue
      if (now.missing) reasons.push({ doc: url, path: now.path || null, reason: "unavailable" })
      else if (now.code !== undefined && now.code !== read?.code) reasons.push({ doc: url, path: now.path || null, reason: "changed" })
    }
  }
  return reasons
}

/**
 * A judged requirement's outcome: { result, judged: true, verdict, key, by,
 * says } from the latest verdict that counts, and `stale`, its reasons, when
 * that verdict is stale. With none that counts: "unverified" when an agent's
 * verdict waits for verification, else "unjudged".
 */
export function judgedOutcome(entry, byId, scan) {
  const verdicts = (entry?.judgements ?? []).filter(isVerdict)
  const latest = verdicts.filter(counts).at(-1)
  if (!latest) {
    const pending = verdicts.filter((j) => j.by?.kind === "agent").at(-1)
    return pending ? { result: "unverified", judged: true, verdict: pending.verdict, key: pending.key, by: plainBy(pending.by), says: pending.says ?? null } : { result: "unjudged", judged: true }
  }
  const stale = verdictStale(latest, byId, scan, entry)
  return { result: stale.length ? "stale" : latest.verdict, judged: true, verdict: latest.verdict, key: latest.key, by: plainBy(latest.by), says: latest.says ?? null, ...(stale.length ? { stale } : {}) }
}

const plainBy = (by) => (by ? JSON.parse(JSON.stringify(by)) : null)

/** Who gave a verdict, in words: "Ana", "a person", "a judge". */
export const verdictBy = (by) => (by?.kind === "person" ? by.who || "a person" : "a judge")

/**
 * Whether a session document records a judge's answer giving `verdict` for
 * `id`: `delegation.role === "judge"` and `delegation.answer.verdicts` holds
 * { id, verdict }. The agent runtime writes `delegation`; tools can't.
 */
export function judgeAnswered(session, id, verdict, { register = null, words = null } = {}) {
  // An agent session, which only the agent runtime writes: any other
  // document could be made to hold this shape by any tool.
  if (str(session?.["@patchwork"]?.type) !== "agent-session") return false
  const delegation = session?.delegation
  if (str(delegation?.role) !== "judge") return false
  // Asked about this register, and about these words of this requirement: a
  // judge's "met" for another register, or for what the requirement used to
  // say, verifies nothing here.
  if (register != null && bareUrl(delegation?.about?.register) !== bareUrl(register)) return false
  if (words != null && str(delegation?.about?.words?.[id]) !== words) return false
  const list = delegation?.answer?.verdicts
  return Array.isArray(list) && list.some((v) => str(v?.id) === id && str(v?.verdict) === verdict)
}

const bareUrl = (url) => str(url).split("#")[0]

/**
 * The words a requirement is judged by, as the judge is shown them: its
 * label, its text value, and the quotes it rests on. A verdict records them;
 * when they change the verdict is stale — it judged something else.
 */
export function judgedWords(entry) {
  const value = typeof entry?.value === "string" ? entry.value : null
  return [str(entry?.label), value, ...(entry?.claims ?? []).map((c) => str(c?.quote))].filter(Boolean).join("\n")
}

/** What a verdict read of the register: each id's value now. */
export function entryReads(ids, byId) {
  return Object.fromEntries([...new Set(ids)].filter((id) => byId.has(id) && !byId.get(id).missing).sort().map((id) => [id, plainValue(byId.get(id).value ?? null)]))
}

// ---------------------------------------------------------------- the judge

export const JUDGE_TOOLS = ["doc_read", "doc_tree", "doc_search", "source_read", "source_list", "assumptions_read"]

export const JUDGE_ANSWER = {
  type: "object",
  required: ["verdicts"],
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "verdict", "says"],
        properties: {
          id: { type: "string" },
          verdict: { enum: VERDICTS },
          says: { type: "string", description: "why, citing what was read" },
          entries: { type: "array", items: { type: "string" } },
          docs: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
}

/** Is a document an image, by its type or a file's mime type? Images are attached to the judge so appearance can be judged. */
export function isImageDoc(doc) {
  const type = str(doc?.["@patchwork"]?.type)
  const mime = str(doc?.mimeType ?? doc?.mime ?? "")
  return type === "image" || /^image\//i.test(mime)
}

/**
 * The judge's task, from the register alone, never from the conversation
 * that asked: the purpose, each requirement with its words and where they
 * come from, and the evidence by name. `items`: [{ id, text, source }];
 * `evidence`: [{ url, title, image }].
 */
export function judgeTask({ title, purpose, items, evidence, registerUrl }) {
  const lines = [
    `You are judging whether work meets its requirements, for the job "${title || "untitled"}". You did not do the work; judge it strictly from what you can read.`,
    "",
    `THE JOB: ${purpose || "(no purpose written)"}`,
    "",
    "REQUIREMENTS TO JUDGE",
    ...items.map((r) => `- ${r.id}: ${r.text || "(no words)"}${r.source ? ` — ${r.source}` : ""}`),
    "",
    "EVIDENCE",
    ...(evidence.length ? evidence.map((e) => `- ${e.title || "untitled"}: ${e.url}${e.image ? " (an image: doc_read it to look at it)" : ""}`) : ["- none named: find the deliverables yourself from the register's folder"]),
    "",
    "HOW",
    "- Read the evidence with your tools (doc_read, doc_tree, doc_search, source_read, source_list). The register is at " + (registerUrl || "(unknown)") + "; assumptions_read shows its entries.",
    "- Judge each requirement strictly against the person's words. Answer `met` only when what you read shows it, `unmet` when it shows otherwise, and `unclear` when the evidence can't show it either way.",
    "- Hold each deliverable to what a competent professional would hand this person for it, not to whether something of that name exists: a drawing someone builds from is to scale and dimensioned (a sketch marked not to scale is not one); a figure that matters traces to a calculation or a source. When in doubt, it is not `met`.",
    "- A requirement that asks for several things is `met` only when every one of them is; say which fall short.",
    "- For each, say why in `says`, citing what you read; list the register entries you relied on in `entries` and the documents in `docs`.",
    "- Answer through your answer tool, once, with a verdict for every requirement above.",
  ]
  return lines.join("\n")
}
