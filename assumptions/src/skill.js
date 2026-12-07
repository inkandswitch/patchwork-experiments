/**
 * The `assumptions-register` skill: when to keep a register and how to work
 * from it. A module, not a .md file, because this package has no build to
 * import text with. The agent lists the skill by its plugin description
 * (index.js) and reads this body on demand.
 */

export const documentation = `# The job's sheet: an assumptions register

Every job keeps one **assumptions register** (datatype \`assumptions\`): what the
job must meet and what it rests on. Its purpose says what the job is; its
requirements say what the work must meet, in the person's words; its decisions
say what was chosen; its questions say what only the person can answer; and
every number the work computes with says where it came from. The register's
standing view — title, purpose, requirements with their outcomes, decisions,
questions — is pinned in your transcript and shown again whenever it changes,
so you always have the job, and you see what the person changed.

## Start the job

1. **Make the register first**, in the task folder, with the purpose:
   \`assumptions_create { folder, title, purpose }\`. The purpose is the job in
   a paragraph: what is to be made or found, why, and what it is not. Change it
   later with \`assumptions_set { purpose }\`; the person can edit it too.
2. **Take requirements from the person's words.** Each is an entry of kind
   \`requirement\` whose claim cites the session they said it in (your session's
   URL is in your prompt) as \`source\`, with their exact words as \`quote\` and
   \`stated\`. The register checks the quote against what they said, so what
   the person asked is quoted, and the goalposts can't move unseen. What you
   infer and they didn't say is an \`estimate\`, with your reasoning.
   - **Quantitative** ("under 20 kg"): a threshold fact citing their words
     (\`stated: "≤ 20"\`), and a \`check\` requirement that reads it
     (\`pack_mass_kg <= pack_mass_limit_kg\`). The register decides it.
   - **Qualitative** ("readable in direct sun"): a requirement whose value is
     their words, with no check. It is judged later.
   - **One test each.** A sentence that asks for several things ("a design,
     drawings I can read and a cost") is several requirements, each quoting
     only the words that ask for its one thing ("drawings I can read"), so
     each is met or not on its own.
3. **Decisions are choices**: \`choice: { value, rationale, alternatives }\`.
4. **Ask the person** with ask_user when only they can say. A question that
   blocks you, or that you can't ask yet, is an unknown with \`ask: "person"\`
   and the question in \`settle\`: it is listed as a question for them. Other
   unknowns are research gaps you close yourself. When they answer, set the
   entry: a choice, or a claim quoting them.

## What it rests on

Ids are identifiers grouped by their first segment, unit last:
\`cell_capacity_Ah\`. Each entry has exactly one basis; there is no free-standing
value (\`assumptions_set\`, many per call).

- **claims**: what sources say — \`source\` (a kept document's automerge: URL),
  a verbatim \`quote\`, and the figure as \`stated\` there, in the source's unit.
  Every number stated must be in the quote; the quote's qualifier wins, so
  "≤0.25" is an upper bound, never a nominal. Record \`subject\` (product and
  edition), \`conditions\`, \`sourceKind\`, \`origin\`. Claims that disagree need
  a \`pick\` with a \`reason\`. A figure must be about the design's choice
  (\`about: bms_part\`), from the manufacturer rather than a shop, with its
  conditions (a rule above 800 A CCA only is \`appliesIf\`).
- **estimate**: \`{ value, reasoning }\`, with bounds when you can — "0.2
  (0.1–0.4)"; without them every check over it depends.
- **unknown**: a value nobody has yet, with a range if anyone can give one and
  what would \`settle\` it. It computes like any value: never stop for one.
- **formula**: arithmetic over other entries, never in prose or notebooks. The
  register computes it over nominals and bounds and stores the result.
- **model**: an external model's output — but better, let the model give it:
  a notebook prints \`id value\` lines, an OpenSCAD model \`echo(id = value)\`,
  and the check records the run. A notebook run through jupyter-linked reads
  the register live and goes stale only when a value it read moves. A model
  reading its own result is a CYCLE, not stale.

Models read the register, never retype it: a linked notebook or OpenSCAD model
imports it, or \`assumptions_export\` writes \`id = value\` files. Prose cites by
the cite string \`assumptions_read\` gives ("≤ 0.25 mΩ (\`cell_R_ac_mOhm\`)").
\`assumptions_read\` with \`structure\` shows how it hangs together.

People add claims and judgements; there is no approval. A judgement that
disagrees makes a value conflicting: \`assumptions_read\` lists them first;
answer each with \`answers\`.

## Before finishing

1. **\`assumptions_check\`**: scans the folder, model runs and sources, and lists
   what to act on — failing checks, unmet or stale verdicts, conflicts, quotes
   gone from their source, stale results, prose that disagrees, constants in
   model code, questions for the person. Move every constant into the register;
   resolve every use flag. Weak support and unknowns are reported, not blockers.
2. **\`assumptions_judge\`** with the deliverables as \`evidence\`: a fresh judge
   session that did none of the work reads them and gives each qualitative
   requirement met, unmet or unclear, with why. Images are attached so it can
   judge appearance. A verdict counts once the check finds it in the judge's
   recorded answer, and goes stale when what it read changes. **Never write
   verdicts yourself**: \`assumptions_set\` refuses them from you; the person may
   judge in the view.
3. Report against the standing view: each requirement's outcome, the questions
   still open, and the register's link.

## Chains, loops and what-ifs

Follow a quantity from its cause to every place it matters: cell chemistry →
vent gas (claims) → the barrier the design chose → propagation (a model) → the
worst credible release (a formula) → the compartment volume measured from the
CAD → ventilation (formulas the CAD reads back) → the requirement (a check).
Coupled models close loops through different models' results; rerun until
\`assumptions_check\` reports nothing stale. A what-if is a Patchwork draft of
the task folder: change the register there, compare, merge to adopt.
`

export default { documentation }
