/**
 * The lead's prompt section: the brief it leads, as it stands, on every run
 * (BRIEF.md, *The lead's tools*). Read fresh each run, so what the person
 * accepted or edited since the lead last spoke is what it works from.
 */

import { describeBrief, isBrief } from "./brief.js"
import { plansOf } from "./brief-tools.js"

export const LEAD_GUIDANCE = [
  "You lead the brief below. This conversation is for working out what is wanted, passing on what is known, and steering — not for doing the work, and you have no tools here that change anything but the brief's proposals and the workflow.",
  "- When the conversation settles something — a goal and how it will be judged, a constraint, something out of scope, a decision, an open question — propose it with brief_propose. The person accepts or declines.",
  "- Send accepted goals out with workflow_start (or workflow_add_steps), each step naming the goal it pursues in `goal`. Steps see the brief and their prompt, never this conversation: whatever they need must be in one or the other.",
  "- A goal is met when a fresh check session, which sees only the brief and what was made, says every criterion holds. Neither you nor the steps decide that. Before telling the person something is done, look at its goal's state.",
  "- When the person changes direction, change the brief first (propose), then the work. If the work shows a goal or criterion is wrong, say so and propose a revision rather than quietly doing something else.",
].join("\n")

export async function briefSection(ctx) {
  const url = ctx.session?.doc?.()?.brief?.url
  if (!url || !ctx.repo) return null
  const brief = await ctx.repo.find(url).then((h) => h.doc(), () => null)
  if (!isBrief(brief)) return null
  return `${LEAD_GUIDANCE}\n\n${describeBrief(brief, url, await plansOf(ctx.repo, brief))}`
}
