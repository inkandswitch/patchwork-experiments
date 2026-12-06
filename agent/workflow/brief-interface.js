/**
 * The brief's interface (INTERFACES.md, BRIEF.md): what anyone — a lead
 * session, a person in the Interface panel, code — does to a brief, declared
 * once. Its manual is the built-in skill `leading-a-brief`.
 *
 * A brief is a document only the runtime writes (kernel/kernel-repo.js): an
 * agent's calls work through `ctx.briefs`, the real repo, which only
 * built-ins that need `briefs` are handed (kernel/runner.js privileges). A
 * person's calls come with a repo of their own.
 *
 * Who calls decides what a change does: a person's edits apply; an agent's
 * findings and questions apply, and everything else goes into its draft of
 * the brief (brief.js agentEdits, brief-draft.js), a Patchwork draft the
 * person edits, merges or deletes as any other.
 */

import { initBrief, describeBrief, applyEdits, changeBrief, writableBrief, agentEdits, describeEdit, BRIEF_TYPE } from "./brief.js"
import { leadDraftOf, openLeadDraft, catchUpDraft, draftText } from "./brief-draft.js"
import { meta } from "./brief-meta.js"

export { meta }
import { askCheck, plansOf } from "./brief-tools.js"
import { drive } from "./tools.js"
import { sessionDoc } from "../tools/sources.js"
import { interfaceTools } from "../interfaces/tools.js"

/** The repo a call writes briefs through: an agent's privileged one, else the caller's own. */
const repoOf = (ctx) => ctx.briefs?.repo ?? ctx.repo
const isAgent = (ctx) => ctx.actor?.kind === "agent"

export const methods = {
  async create(args, ctx) {
    const title = String(args.title ?? "").trim() || null
    const agent = isAgent(ctx)
    if (agent && sessionDoc(ctx)?.brief?.url) throw new Error(`This conversation already leads a brief: ${sessionDoc(ctx).brief.url}.`)
    const handle = await repoOf(ctx).create2()
    handle.change((d) => initBrief(d, { title, sessionUrl: agent ? ctx.actor.session : null }))
    if (agent) ctx.briefs?.lead(handle.url, { heads: handle.heads() })
    return {
      text: agent
        ? `Started the brief "${title}" (${handle.url}); it is beside this conversation, which leads it. It is empty: give it the problem, goals with their criteria, and what is decided or constrained with brief_change (they go into your draft of it, for the person to merge), and record what you find out as findings. Workflows are on.`
        : `Started the brief "${title}" (${handle.url}).`,
      doc: { url: handle.url, name: title, kind: BRIEF_TYPE },
      facts: { brief: handle.url },
    }
  },

  async lead(handle, _args, ctx) {
    const session = sessionDoc(ctx)
    if (session?.brief?.url && session.brief.url !== handle.url) throw new Error(`This conversation already leads another brief: ${session.brief.url}.`)
    const before = writableBrief(handle.doc()).sessionUrl ?? null
    // One lead at a time: the conversation the person is talking in takes it over (its Discuss opens this one now).
    changeBrief(handle, (d) => {
      if (d.sessionUrl !== ctx.actor.session) d.sessionUrl = ctx.actor.session
    })
    ctx.briefs.lead(handle.url, { heads: handle.heads() })
    const was = before && before !== ctx.actor.session ? ` It was led by ${before}; its draft, if it has one, stays the person's to merge or delete.` : ""
    return { text: `${describeBrief(handle.doc(), handle.url, await plansOf(repoOf(ctx), handle.doc()))}${await draftText(repoOf(ctx), handle, ctx.actor.session)}\n\nThis conversation leads it now.${was}`, facts: { brief: handle.url } }
  },

  async read(handle, _args, ctx) {
    const mine = isAgent(ctx) ? await draftText(repoOf(ctx), handle, ctx.actor.session) : ""
    return `${describeBrief(handle.doc(), handle.url, await plansOf(repoOf(ctx), handle.doc()))}${mine}`
  },

  async change(handle, args, ctx) {
    const edits = args.edits
    writableBrief(handle.doc())
    if (!isAgent(ctx)) {
      let errors = []
      changeBrief(handle, (d) => {
        errors = applyEdits(d, edits, { by: "person" })
      })
      if (errors.length) throw new Error(`That cannot be changed:\n- ${errors.join("\n- ")}`)
      return `Changed: ${edits.map(describeEdit).join("; ")}.`
    }
    const repo = repoOf(ctx)
    const session = ctx.actor.session ?? "lead"
    // Judged against the brief as the lead's draft has it: everything agreed, and what the draft adds.
    const existing = await leadDraftOf(repo, handle, ctx.actor.session)
    if (existing) catchUpDraft(existing, handle)
    const { errors, direct, drafted } = agentEdits((existing?.clone ?? handle).doc(), edits)
    if (errors.length) throw new Error(`That cannot be written:\n- ${errors.join("\n- ")}`)
    const lines = []
    if (direct.length) {
      let failed = []
      changeBrief(handle, (d) => {
        failed = applyEdits(d, direct, { by: session })
      })
      if (failed.length) throw new Error(`That cannot be written:\n- ${failed.join("\n- ")}`)
      lines.push(`Written: ${direct.map(describeEdit).join("; ")}.`)
    }
    if (!drafted.length) return { text: lines.join("\n"), facts: { brief: handle.url } }
    const found = existing ?? (await openLeadDraft(repo, handle, ctx.actor.session))
    if (existing) catchUpDraft(existing, handle)
    else ctx.briefs?.watchDraft?.({ draft: found.draft, main: found.main })
    let failed = []
    changeBrief(found.clone, (d) => {
      failed = applyEdits(d, drafted, { by: session })
    })
    if (failed.length) throw new Error(`${direct.length ? "The findings and questions were written, but the rest cannot go into your draft" : "That cannot go into your draft"}:\n- ${failed.join("\n- ")}`)
    const name = found.draft.doc().name
    lines.push(`Into your draft "${name}" (${found.draft.url}): ${drafted.map(describeEdit).join("; ")}.`)
    lines.push(
      existing
        ? "The person merges it, edits it or deletes it in the brief's Drafts; you are woken when they merge or delete it."
        : "It is a new draft of the brief: the person sees it among the brief's Drafts, and merges it, edits it or deletes it. You are woken when they merge or delete it, or change the brief themselves. Until then keep working on what is agreed — research, findings, questions — but send out no work that rests on the draft."
    )
    return { text: lines.join("\n"), facts: { brief: handle.url, draft: found.draft.url } }
  },

  async check(handle, args, ctx) {
    const { planUrl, stepId } = await askCheck(repoOf(ctx), handle.url, args.goal)
    if (ctx.workflows) (await drive(planUrl, ctx))?.kick()
    return `Asked for a check of ${args.goal}: step ${stepId} of ${planUrl}. Its verdicts land in the brief when it finishes.`
  },
}

/** What only this package's interface says in code (interfaces/tools.js `builtin`). */
export const builtin = {
  repo: repoOf,
  // The brief this conversation leads, before its subject.
  defaultDoc: (ctx) => sessionDoc(ctx)?.brief?.url ?? null,
  urlDescription: "The brief's automerge: URL. Defaults to the brief this conversation leads, else its document.",
  summarize: {
    create: (input) => `started brief ${input?.title ?? ""}`,
    lead: () => "leads the brief",
    read: () => "read brief",
    change: (input) => `${input?.edits?.length ?? 0} edit${input?.edits?.length === 1 ? "" : "s"} to the brief`,
    check: (input) => `check ${input?.goal ?? ""}`,
  },
}

export default { meta, methods, builtin }

/** Its methods as an agent's tools (assembly/interfaces.js builds the same). */
export const briefTools = () => interfaceTools(meta, async () => methods, { builtin })
export const briefTool = (id) => briefTools().find((t) => t.id === id) ?? null
