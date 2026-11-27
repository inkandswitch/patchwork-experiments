// The Alloy view in a real browser: the harness page (probes/harness, built
// with `npx vite build -c probes/harness/vite.config.ts`) on the example
// document. Runs every command, opens an instance and a counterexample,
// steps a trace, evaluates, breaks the source and mends it. Screenshots go
// to <shots>.
//
//   node probes/view.mjs [shots dir]

import {mkdirSync} from "node:fs"
import {fileURLToPath} from "node:url"
import {browser, checklist, sleep} from "./cdp.mjs"

const shots = process.argv[2] ?? fileURLToPath(new URL("./shots/", import.meta.url))
mkdirSync(shots, {recursive: true})
const root = fileURLToPath(new URL("./harness/dist/", import.meta.url))
const {check, failed} = checklist()

async function session(page) {
	return browser({root, port: 4995, cdp: 9345, page, width: 1280, height: 820})
}

const b = await session("/index.html")
const js = b.js
const text = sel => js(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`)
const clickText = async (sel, needle) => {
	const ok = await js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.includes(${JSON.stringify(needle)})); if (!el) return false; el.click(); return true })()`)
	if (!ok) throw new Error(`no ${sel} with ${needle}`)
}
const verdict = () => text(".alloy-verdict")
const settled = `!document.querySelector(".alloy-mark.running") && !document.querySelector(".alloy-verdict.running")`

await b.waitFor(`document.querySelectorAll(".alloy-cmd").length >= 5`)
const titles = await js(`[...document.querySelectorAll(".alloy-cmd-title")].map(e => e.textContent)`)
check("the concept's commands read as its actions, principle and invariant", ["upvote can happen", "no upvotes & downvotes"].every(t => titles.includes(t)) && titles.some(t => t.startsWith("after upvote(i, u)")), titles)
check("the purpose shows under the concept", (await text(".alloy-purpose"))?.includes("rank items by popularity"))
check("the editor highlights keywords", await js(`document.querySelectorAll(".cm-content span").length > 20`))

await clickText(".alloy-btn", "Run all")
await b.waitFor(`[...document.querySelectorAll(".alloy-mark")].every(m => !m.classList.contains("idle")) && ${settled}`, 60_000)
const marks = await js(`[...document.querySelectorAll(".alloy-cmd")].map(c => c.querySelector(".alloy-cmd-title").textContent + ": " + c.querySelector(".alloy-mark").textContent)`)
check("every run finds an instance and every check holds", marks.every(m => m.endsWith("found") || m.endsWith("holds")), marks)
const kept = await js(`Object.values(window.__harness.doc().results ?? {}).map(r => r.status + ":" + r.hash)`)
check("each verdict is kept in the document, for this text", kept.length === 6 && new Set(kept.map(k => k.split(":")[1])).size === 1, kept)
await b.shot(`${shots}/run-all.png`)

// an instance of a concept: the graph, projected over its states
await clickText(".alloy-cmd-title", "upvote can happen")
await b.waitFor(`document.querySelector(".alloy-verdict.good") && ${settled}`, 30_000)
check("a run says it found an instance", (await verdict())?.includes("instance found"), await verdict())
check("the graph draws atoms", await js(`document.querySelectorAll(".alloy-node").length > 0`))
check("the graph steps through the concept's states", (await text(".alloy-stepper"))?.includes("UpvoteState 0 of"), await text(".alloy-stepper"))
// step to where upvote fires
let found = false
for (let i = 0; i < 4 && !found; i++) {
	found = (await text(".alloy-stepper"))?.includes("upvote(")
	if (!found) await clickText(".alloy-stepper .alloy-btn", "▶")
}
check("the stepper names the action taken from a state", found, await text(".alloy-stepper"))
await clickText(".alloy-stepper .alloy-btn", "▶")
await sleep(100)
check("after the upvote, an upvotes edge is drawn", await js(`[...document.querySelectorAll(".alloy-edge-label")].some(e => e.textContent.includes("upvotes"))`))
await b.shot(`${shots}/instance-graph.png`)

await clickText(".alloy-tabs button", "Trace")
check("the trace lists each state and the action between", await js(`document.querySelectorAll(".alloy-trace li").length >= 2 && !!document.querySelector(".alloy-trace-event")`))
await b.shot(`${shots}/instance-trace.png`)

// the evaluator
await js(`(() => { const i = document.querySelector(".alloy-eval input"); i.value = "#Item"; i.form.requestSubmit() })()`)
await b.waitFor(`document.querySelector(".alloy-eval-row")`)
check("the evaluator counts", /^#Item⟹\d+$/.test((await text(".alloy-eval-row"))?.replace(/\s/g, "")), await text(".alloy-eval-row"))
await js(`(() => { const i = document.querySelector(".alloy-eval input"); i.value = "all s: UpvoteState | no s.upvotes & s.downvotes"; i.form.requestSubmit() })()`)
await b.waitFor(`document.querySelectorAll(".alloy-eval-row").length >= 2`)
check("the evaluator decides formulas", (await text(".alloy-eval-row"))?.includes("true"), await text(".alloy-eval-row"))

await clickText(".alloy-btn", "Next")
await b.waitFor(settled, 30_000)
check("Next finds another instance", (await verdict())?.includes("(#2)"), await verdict())

// a principle that forgets an action: the view re-runs the check as the text changes
await clickText(".alloy-cmd-title", "after upvote")
await b.waitFor(`document.querySelector(".alloy-verdict.good") && ${settled}`, 30_000)
check("the principle holds", (await verdict())?.includes("no counterexample"), await verdict())
await js(`window.__harness.edit(" or unvote(i, u)", "")`)
await b.waitFor(`document.querySelector(".alloy-verdict.bad") && ${settled}`, 30_000)
check("forgetting unvote, the principle fails, live", (await verdict())?.includes("COUNTEREXAMPLE"), await verdict())
check("verdicts for the earlier text show as stale, the re-run one does not", await js(`document.querySelectorAll(".alloy-mark.stale").length === 5 && document.querySelector(".alloy-cmd.selected .alloy-mark.bad:not(.stale)") !== null`), await js(`[...document.querySelectorAll(".alloy-mark")].map(m => m.className + " " + m.textContent)`))
await clickText(".alloy-tabs button", "Trace")
const events = await js(`[...document.querySelectorAll(".alloy-trace-event")].map(e => e.textContent)`)
check("the counterexample upvotes and then unvotes", events.some(e => e.startsWith("upvote(")) && events.some(e => e.startsWith("unvote(")), events)
await b.shot(`${shots}/counterexample-trace.png`)
await clickText(".alloy-tabs button", "Graph")
await b.shot(`${shots}/counterexample-graph.png`)

await clickText(".alloy-tabs button", "Generated Alloy")
check("the generated Alloy is shown", (await text(".alloy-pre"))?.includes("sig UpvoteState"))
await b.shot(`${shots}/generated.png`)

// a syntax error shows where it is, and the commands stay
await js(`window.__harness.edit("state\\n", "state\\n  upvotes ->\\n")`)
await b.waitFor(`!!document.querySelector(".alloy-problem")`)
check("a parse error is reported", (await text(".alloy-problem"))?.length > 0, await text(".alloy-problem"))
check("the error is marked in the editor", await js(`!!document.querySelector(".cm-lint-marker-error, .cm-lintRange-error")`))
check("the commands stay listed", await js(`document.querySelectorAll(".alloy-cmd").length >= 5`))
await b.shot(`${shots}/parse-error.png`)

// in a narrow pane the editor and the results stack
await b.send("Emulation.setDeviceMetricsOverride", {width: 640, height: 820, deviceScaleFactor: 1, mobile: false})
await sleep(300)
const columns = await js(`getComputedStyle(document.querySelector(".alloy-root")).gridTemplateColumns.split(" ").length`)
check("a narrow view stacks the editor over the results", columns === 1, columns)
await b.shot(`${shots}/narrow.png`)
await b.send("Emulation.setDeviceMetricsOverride", {width: 1280, height: 820, deviceScaleFactor: 1, mobile: false})

// the same view under a dark Patchwork theme
await js(`location.search = "?dark"`)
await sleep(500)
const d = b
await d.waitFor(`document.querySelectorAll(".alloy-cmd").length >= 5`)
await d.js(`[...document.querySelectorAll(".alloy-cmd-title")].find(e => e.textContent.includes("upvote can happen")).click()`)
await d.waitFor(`document.querySelector(".alloy-node")`, 30_000)
await d.js(`[...document.querySelectorAll(".alloy-stepper .alloy-btn")].at(-1).click()`)
await d.js(`[...document.querySelectorAll(".alloy-stepper .alloy-btn")].at(-1).click()`)
await sleep(100)
await d.shot(`${shots}/dark.png`)
d.stop(failed ? 1 : 0)
