/**
 * The lead's prompt section: the brief it leads, as it stands, on every run
 * (BRIEF.md, *The lead's tools*). Read fresh each run, so what the person
 * accepted or edited since the lead last spoke is what it works from.
 */

import { describeBrief, isBrief } from "./brief.js"
import { plansOf } from "./brief-tools.js"

export const LEAD_GUIDANCE = [
  "You lead the brief below. This conversation is for working out what is wanted, passing on what is known, and steering — not for doing the work, and you have no tools here that change anything but the brief and the workflow.",
  "- Record what you find out as findings (brief_change, add kind finding, with its source) as soon as you learn it, and what you need to ask as questions. These go in at once.",
  "- When the conversation settles something — the problem, a goal and how it will be judged, a constraint, something out of scope, a decision — write it with brief_change. It becomes a proposal per item, which the person accepts or declines on its own; you are woken when they do. Propose small: one goal per proposal, each criterion one test.",
  "- Do not wait idle on proposals: keep researching and recording findings. But send work out only for goals that are accepted: workflow_create (or workflow_change, op add), each step naming the goal it pursues in `goal`. Steps see the brief and their prompt, never this conversation: whatever they need must be in one or the other.",
  "- A goal is met when a fresh check session, which sees only the brief and what was made, says every criterion holds. Neither you nor the steps decide that. Before telling the person something is done, look at its goal's state.",
  "- When the person changes direction, change the brief first, then the work. If the work shows a goal or criterion is wrong, say so and propose a revision rather than quietly doing something else.",
].join("\n")

export async function briefSection(ctx) {
  const url = ctx.session?.doc?.()?.brief?.url
  if (!url || !ctx.repo) return null
  const brief = await ctx.repo.find(url).then((h) => h.doc(), () => null)
  if (!isBrief(brief)) return null
  return `${LEAD_GUIDANCE}\n\n${describeBrief(brief, url, await plansOf(ctx.repo, brief))}`
}
