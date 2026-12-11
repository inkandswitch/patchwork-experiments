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
 * findings and questions apply and everything else waits as proposals, one
 * per item, for a person to accept (brief.js agentEdits). Only a person
 * accepts or declines.
 */

import { initBrief, describeBrief, propose, applyEdits, decideProposal, changeBrief, writableBrief, agentEdits, describeEdit, BRIEF_TYPE } from "./brief.js"
import { meta } from "./brief-meta.js"

export { meta }
import { askCheck, plansOf } from "./brief-tools.js"
import { drive } from "./tools.js"
import { sessionDoc } from "../tools/sources.js"
import { interfaceTools } from "../interfaces/tools.js"

/** The repo a call writes briefs through: an agent's privileged one, else the caller's own. */
const repoOf = (ctx) => ctx.briefs?.repo ?? ctx.repo
const isAgent = (ctx) => ctx.actor?.kind === "agent"

/** The id the next proposal in `brief` takes. */
function nextProposalId(brief) {
  const taken = new Set((brief.proposals ?? []).map((p) => p.id))
  let n = taken.size + 1
  while (taken.has(`p${n}`)) n++
  return `p${n}`
}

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
        ? `Started the brief "${title}" (${handle.url}); it is beside this conversation, which leads it. It is empty: give it the problem, goals with their criteria, and what is decided or constrained with brief_change (proposed, one per item), and record what you find out as findings. Workflows are on.`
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
    const was = before && before !== ctx.actor.session ? ` It was led by ${before}; its proposals stay as they are.` : ""
    return { text: `${describeBrief(handle.doc(), handle.url, await plansOf(repoOf(ctx), handle.doc()))}\n\nThis conversation leads it now.${was}`, facts: { brief: handle.url } }
  },

  async read(handle, _args, ctx) {
    return describeBrief(handle.doc(), handle.url, await plansOf(repoOf(ctx), handle.doc()))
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
    const { errors, direct, proposals } = agentEdits(handle.doc(), edits)
    if (errors.length) throw new Error(`That cannot be written:\n- ${errors.join("\n- ")}`)
    const turns = sessionDoc(ctx)?.turns ?? []
    const turnId = [...turns].reverse().find((t) => t.role === "user" && (t.blocks ?? []).some((b) => b.type === "text"))?.id ?? null
    const proposed = []
    let failed = []
    changeBrief(handle, (d) => {
      if (direct.length) failed = applyEdits(d, direct, { by: ctx.actor.session ?? "lead" })
      if (failed.length) return
      for (const group of proposals) {
        const id = nextProposalId(d)
        const errs = propose(d, { id, edits: group, why: args.why, by: ctx.actor.session ?? null, turnId })
        if (errs.length) {
          failed = errs
          return
        }
        proposed.push({ id, group })
      }
    })
    if (failed.length) throw new Error(`That cannot be written:\n- ${failed.join("\n- ")}`)
    const lines = []
    if (direct.length) lines.push(`Written: ${direct.map(describeEdit).join("; ")}.`)
    for (const { id, group } of proposed) lines.push(`Proposed ${id}: ${group.map(describeEdit).join("; ")}.`)
    if (proposed.length) lines.push(`${proposed.length === 1 ? "It waits" : "They wait"} on the person beside this conversation; you are woken when they decide.`)
    return { text: lines.join("\n"), facts: { brief: handle.url, proposals: proposed.map((p) => p.id) } }
  },

  async accept(handle, args, ctx) {
    return decide(handle, args, ctx, true)
  },

  async decline(handle, args, ctx) {
    return decide(handle, args, ctx, false)
  },

  async check(handle, args, ctx) {
    const { planUrl, stepId } = await askCheck(repoOf(ctx), handle.url, args.goal)
    if (ctx.workflows) (await drive(planUrl, ctx))?.kick()
    return `Asked for a check of ${args.goal}: step ${stepId} of ${planUrl}. Its verdicts land in the brief when it finishes.`
  },
}

function decide(handle, args, ctx, accept) {
  if (isAgent(ctx)) throw new Error("Only a person accepts or declines a proposal.")
  let errors = []
  changeBrief(handle, (d) => {
    errors = decideProposal(d, args.proposal, { accept, note: args.note ?? null })
  })
  if (errors.length) throw new Error(errors.join("\n"))
  return `${accept ? "Accepted" : "Declined"} ${args.proposal}.`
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
