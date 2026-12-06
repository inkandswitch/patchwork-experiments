/**
 * What pursuers and checkers are handed of a brief, as text (BRIEF.md). Pure,
 * and importing nothing, so the plan's step prompts can use it.
 */

export const VERDICT_TOOL_ID = "goal_verdict"

export const goalOf = (brief, id) => (brief?.goals ?? []).find((g) => g.id === id) ?? null

/** The constraints, non-goals and decisions, as a pursuer and a checker are handed them. */
function frameLines(brief) {
  const lines = []
  const constraints = (brief.constraints ?? []).filter((c) => c.kind === "constraint")
  const nonGoals = (brief.constraints ?? []).filter((c) => c.kind === "non-goal")
  if (constraints.length) lines.push(``, `### Constraints`, ...constraints.map((c) => `- ${c.text}`))
  if (nonGoals.length) lines.push(``, `### Not part of this job`, ...nonGoals.map((c) => `- ${c.text}`))
  if (brief.decisions?.length) lines.push(``, `### Decided`, ...brief.decisions.map((d) => `- ${d.text}${d.why ? ` (because ${d.why})` : ""}`))
  return lines
}

/**
 * What a step pursuing `goal` is handed of the brief: the problem, its goal,
 * the criteria someone else will judge it by, and the frame. Nothing of the
 * conversation it came from.
 */
export function goalSlice(brief, goal) {
  return [
    `## What this work is for`,
    ``,
    brief.problem ? `Problem: ${brief.problem}` : null,
    ``,
    `Your goal (${goal.id}): ${goal.statement}`,
    goal.why ? `Why: ${goal.why}` : null,
    ``,
    `Someone who did not do the work will check it against these, using only the documents you make or change:`,
    ...goal.criteria.map((c) => `- ${c.id}: ${c.text}`),
    ...frameLines(brief),
    // What the lead found out, with where from: a pursuer starts from it. A check is not handed it (checkPrompt).
    ...((brief.findings ?? []).length ? [``, `### Found so far`, ...brief.findings.map((f) => `- ${f.text}${f.source ? ` (${f.source})` : ""}`)] : []),
    ``,
    `You are not the judge of whether the goal is met: do your step well, put what you make in documents, and name every document you made or changed in your result. If the goal or its criteria look wrong, say so in your result or ask with workflow_request — do not quietly do something else.`,
  ]
    .filter((l) => l !== null)
    .join("\n")
}

/**
 * The first message a check's session receives, written by code from the
 * brief and the plan: no word of the lead's or the pursuers' instructions.
 *
 * `produced` is `[{ stepId, title, documents: [{ url, name }], result }]`
 * for each step pursuing the goal.
 */
export function checkPrompt(brief, goal, produced) {
  const lines = [
    `You are checking whether a goal has been met. You did none of this work, and you are not its advocate: your job is to find out, from the work itself, whether each criterion holds. A goal reported met that is not is worse than one reported unmet.`,
    ``,
    brief.problem ? `Problem: ${brief.problem}` : null,
    ``,
    `## The goal (${goal.id})`,
    ``,
    goal.statement,
    goal.why ? `Why: ${goal.why}` : null,
    ``,
    `## The criteria`,
    ``,
    ...goal.criteria.map((c) => `- ${c.id}: ${c.text}`),
    ...frameLines(brief),
    ``,
    `## What was made`,
  ].filter((l) => l !== null)
  for (const p of produced) {
    lines.push(``, `### ${p.title} (${p.stepId})`)
    if (p.documents.length) lines.push(`Documents:`, ...p.documents.map((d) => `- ${d.name ? `${d.name}: ` : ""}${d.url}`))
    else lines.push(`It named no documents.`)
    lines.push(``, `What its session said it did — a claim to check against the documents, not evidence:`, ``, `> ${String(p.result ?? "(nothing)").slice(0, 3000).replace(/\n/g, "\n> ")}`)
  }
  lines.push(
    ``,
    `## How to check`,
    ``,
    `Read the documents. Where a criterion can be tested — a number computed, a view opened, a test run — test it rather than trusting a description. A criterion you cannot check from what is here is \`unclear\`, not \`yes\`. Change nothing: you only read and test.`,
    ``,
    `## When you finish`,
    ``,
    `Call ${VERDICT_TOOL_ID} once, with a verdict on every criterion above (yes, no or unclear) and the evidence for each: what you looked at and what it showed, with links. Then end with a short summary.`
  )
  return lines.join("\n")
}

