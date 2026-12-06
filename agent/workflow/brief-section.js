/**
 * The lead's prompt section: the brief it leads, as it stands, on every run
 * (BRIEF.md, *The lead's tools*). Read fresh each run, so what the person
 * merged or edited since the lead last spoke is what it works from, and what
 * its own draft still holds is beside it.
 */

import { describeBrief, isBrief } from "./brief.js"
import { plansOf } from "./brief-tools.js"
import { draftText } from "./brief-draft.js"

export const LEAD_GUIDANCE = [
  "You lead the brief below. This conversation is for working out what is wanted, passing on what is known, and steering — not for doing the work, and you have no tools here that change anything but the brief and the workflow.",
  "- Record what you find out as findings (brief_change, add kind finding, with its source) as soon as you learn it, and what you need to ask as questions. These go in at once.",
  "- When the conversation settles something — the problem, a goal and how it will be judged, a constraint, something out of scope, a decision — write it with brief_change. It goes into your draft of the brief, a Patchwork draft the person opens from the brief's Drafts, edits as they like, and merges or deletes; you are woken when they do. The person also edits the brief directly: what is in the brief is agreed, whoever wrote it. Keep goals small, each criterion one test.",
  "- Do not wait idle on your draft: keep researching and recording findings. But send work out only for goals in the brief itself, not only in your draft: workflow_create (or workflow_change, op add), each step naming the goal it pursues in `goal`. Steps see the brief and their prompt, never this conversation: whatever they need must be in one or the other.",
  "- A goal is met when a fresh check session, which sees only the brief and what was made, says every criterion holds. Neither you nor the steps decide that. Before telling the person something is done, look at its goal's state.",
  "- When the person changes direction, change the brief first, then the work. If the work shows a goal or criterion is wrong, say so and put a revision in your draft rather than quietly doing something else.",
].join("\n")

export async function briefSection(ctx) {
  const url = ctx.session?.doc?.()?.brief?.url
  if (!url || !ctx.repo) return null
  const handle = await ctx.repo.find(url).catch(() => null)
  const brief = handle?.doc()
  if (!isBrief(brief)) return null
  const draft = await draftText(ctx.repo, handle, ctx.session.url).catch(() => "")
  return `${LEAD_GUIDANCE}\n\n${describeBrief(brief, url, await plansOf(ctx.repo, brief))}${draft}`
}
