/**
 * The lead's draft of a brief (BRIEF.md, *Who writes what*): what an agent
 * wants changed in what is agreed goes into a Patchwork draft of the brief,
 * which a person opens, edits, merges or deletes in the Drafts sidebar, as
 * any draft. Nothing here decides anything: merging is the person's.
 *
 * The drafts convention, as the drafts package (patchwork-base drafts/,
 * draft-types.ts) writes it, written again here because a package may not
 * import another's code:
 *
 *   brief["@patchwork"].mainDraftUrl → the main draft: { isMain, parent: brief,
 *                                      drafts: [draft urls], clones: {} }
 *   a draft  { "@patchwork": {type: "draft"}, name, parent: main draft,
 *              drafts: [], clones: { [brief url]: { cloneUrl, clonedAt } },
 *              mergedAt?: ms when merged }
 *
 * Deleting a draft takes it out of its parent's `drafts`. This package adds
 * one field the drafts package ignores, `lead`: the session whose draft it is.
 * A session has at most one open draft of a brief, and its changes go on
 * collecting there until the person merges or deletes it.
 */

import { documentIdOf } from "../documents/doc-urls.js"
import { describeDiff } from "./brief.js"

/** A url without heads or path: how the drafts package keys its clones. */
const bare = (url) => `automerge:${documentIdOf(url)}`

export const DRAFT_TYPE = "draft"

const isDraft = (doc) => doc?.["@patchwork"]?.type === DRAFT_TYPE && !!doc.clones

/** The brief's main draft, made and pointed to the first time (drafts' ensureMainDraft). */
export async function mainDraftOf(repo, brief) {
  const existing = brief.doc()?.["@patchwork"]?.mainDraftUrl
  if (existing) return repo.find(existing)
  const main = await repo.create2({ "@patchwork": { type: DRAFT_TYPE }, isMain: true, parent: brief.url, drafts: [], clones: {} })
  brief.change((d) => {
    d["@patchwork"].mainDraftUrl = main.url
  })
  return main
}

/** Open drafts hanging off the main draft, as the sidebar lists them: each `{ handle, doc }`. */
async function openDrafts(repo, main) {
  const out = []
  for (const url of main.doc()?.drafts ?? []) {
    try {
      const handle = await repo.find(url)
      const doc = handle.doc()
      if (isDraft(doc) && doc.mergedAt == null) out.push({ handle, doc })
    } catch {
      // A draft that cannot be found is not one to write to.
    }
  }
  return out
}

/**
 * `session`'s open draft of `brief`, or null: `{ draft, clone, main }`
 * handles, `clone` the brief as the draft has it.
 */
export async function leadDraftOf(repo, brief, session) {
  const mainUrl = brief.doc()?.["@patchwork"]?.mainDraftUrl
  if (!mainUrl || !session) return null
  const main = await repo.find(mainUrl)
  const key = bare(brief.url)
  for (const { handle, doc } of await openDrafts(repo, main)) {
    const entry = doc.clones[key]
    if (doc.lead === session && entry?.cloneUrl) return { draft: handle, clone: await repo.find(entry.cloneUrl), main, key }
  }
  return null
}

/**
 * `session`'s open draft of `brief`, made when it has none: a clone of the
 * brief as it is now, listed with the brief's drafts under `name` (numbered
 * as the sidebar numbers its own). `made` says whether it is new.
 */
export async function openLeadDraft(repo, brief, session, { name = "The agent's draft" } = {}) {
  const found = await leadDraftOf(repo, brief, session)
  if (found) return { ...found, made: false }
  const main = await mainDraftOf(repo, brief)
  const clonedAt = brief.heads()
  const clone = repo.clone(brief)
  let n = 1
  main.change((d) => {
    d.draftCounter = (d.draftCounter ?? 0) + 1
    n = d.draftCounter
  })
  const draft = await repo.create2({
    "@patchwork": { type: DRAFT_TYPE },
    name: `${name} ${n}`,
    parent: main.url,
    drafts: [],
    clones: { [bare(brief.url)]: { cloneUrl: bare(clone.url), clonedAt: [...clonedAt] } },
    lead: session,
  })
  main.change((d) => {
    d.drafts.push(draft.url)
  })
  return { draft, clone, main, key: bare(brief.url), made: true }
}

/** `session`'s open draft of `brief`, in words for the lead: what it changes, or "" when it has none. */
export async function draftText(repo, brief, session) {
  const found = session ? await leadDraftOf(repo, brief, session) : null
  if (!found) return ""
  const lines = describeDiff(brief.doc(), found.clone.doc())
  return `\n\n## Your draft, not merged: "${found.draft.doc().name}" (${found.draft.url})\n${lines.length ? lines.join("\n") : "(no changes from the brief)"}`
}

/**
 * Bring a draft up to the brief as it is now, so it holds everything agreed
 * since it was made: the brief merged into the clone, and the fork point
 * moved to the brief's heads, so what the draft shows against its fork point
 * (the drafts sidebar's diff) is still only the draft's own changes.
 */
export function catchUpDraft({ draft, clone, key }, brief) {
  clone.merge(brief)
  const heads = [...brief.heads()]
  const was = draft.doc().clones[key]?.clonedAt ?? []
  if (was.length === heads.length && heads.every((h) => was.includes(h))) return
  draft.change((d) => {
    if (d.clones[key]) d.clones[key].clonedAt = heads
  })
}
