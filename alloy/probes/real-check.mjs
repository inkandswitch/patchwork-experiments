// The PUBLISHED package in the REAL Patchwork, in a fresh throwaway profile
// (cdp.mjs): install it and the Tasks package through that profile's own
// module settings, make an Alloy document there, and check that the view
// mounts, solves a command in its worker, and that Run all is done by the
// task system (this browser's pool) with every verdict landing in the
// document. Nothing is written anywhere a person would see: the account,
// its module settings, its queue and the document all belong to the
// throwaway profile.
//
//   node probes/real-check.mjs <automerge:alloy package> <automerge:tasks package> [--shots dir] [--shell https://…/]

import {join, resolve, dirname} from "node:path"
import {fileURLToPath} from "node:url"
import {mkdirSync} from "node:fs"
import {browser, checklist, sleep} from "./cdp.mjs"
import {EXAMPLE_SOURCE} from "./example-source.mjs"

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const [alloyPkg, tasksPkg] = process.argv.slice(2)
if (!/^automerge:\w+$/.test(alloyPkg ?? "") || !/^automerge:\w+$/.test(tasksPkg ?? "")) {
	console.error("usage: node probes/real-check.mjs <automerge:alloy package> <automerge:tasks package> [--shots dir]")
	process.exit(2)
}
const arg = (n, d = null) => {
	const i = process.argv.indexOf(n)
	return i > 0 ? process.argv[i + 1] : d
}
const SHOTS = resolve(arg("--shots") ?? join(PKG, "probes/shots/real"))
const SHELL = arg("--shell", "https://patchwork.inkandswitch.com/")
mkdirSync(SHOTS, {recursive: true})
const J = JSON.stringify

const b = await browser({root: PKG, port: 4796, cdp: 9796, page: "/README.md", width: 1400, height: 900, timeout: 300_000})
const {check, failed} = checklist()
const js = b.js
const DEEP = `(sel) => { const out = []; const walk = (root) => { out.push(...root.querySelectorAll(sel)); for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot); }; walk(document); return out; }`
const deep = (sel, map = "(x) => x.textContent") => js(`(${DEEP})(${J(sel)}).map(${map})`)
const clickDeep = (sel, needle) => js(`(() => { const el = (${DEEP})(${J(sel)}).find((e) => e.textContent.includes(${J(needle)})); if (!el) return false; el.click(); return true })()`)
const REGISTRY = `(await import("@inkandswitch/patchwork-plugins"))`
const report = {}

try {
	await b.send("Page.navigate", {url: SHELL})
	const booted = await b.waitFor("!!window.repo && !!window.accountDocHandle", 90_000, 500)
	check("the shell booted with an account", booted)

	report.install = await js(`(async () => {
		const ms = await window.repo.find(window.accountDocHandle.doc().moduleSettingsUrl);
		ms.change((d) => { d.modules ??= []; for (const u of ${J([tasksPkg, alloyPkg])}) if (!d.modules.includes(u)) d.modules.push(u); });
		return ms.doc().modules.length;
	})()`)
	const t0 = Date.now()
	const registered = await b.waitFor(
		`(async () => { const P = ${REGISTRY}; return P.getRegistry("patchwork:tool").all().some((p) => p.id === "alloy") && P.getRegistry("patchwork:library").all().some((p) => p.id === "tasks-next") && P.getRegistry("patchwork:skill").all().some((p) => p.id === "alloy" && p.methods?.run); })()`,
		120_000,
		500,
	)
	check("both packages install from their urls: the Alloy tool, its agent tool and the task library are registered", registered, {modules: report.install, ms: Date.now() - t0})

	const docUrl = await js(`window.repo.create({"@patchwork": {type: "alloy"}, title: "Alloy real check", source: ${J(EXAMPLE_SOURCE)}, results: {}}).url`)
	await js(`location.hash = "doc=" + ${J(docUrl)}`)
	const mounted = await b.waitFor(`(${DEEP})(".alloy-cmd").length >= 5`, 90_000, 500)
	check("the Alloy view mounts on the document and lists its commands", mounted, await deep(".alloy-cmd-title"))
	await sleep(1500)
	await b.shot(join(SHOTS, "1-mounted.png"))

	await clickDeep(".alloy-cmd-title", "upvote can happen")
	const solved = await b.waitFor(`(${DEEP})(".alloy-verdict.good").length > 0 && (${DEEP})(".alloy-node").length > 0`, 60_000, 250)
	check("a command is solved in the view's worker and its instance drawn", solved, await deep(".alloy-verdict"))
	await clickDeep(".alloy-stepper .alloy-btn", "▶")
	await clickDeep(".alloy-stepper .alloy-btn", "▶")
	await sleep(500)
	await b.shot(join(SHOTS, "2-instance.png"))

	// Run all, as work for the task system
	await clickDeep(".alloy-btn", "Run all")
	const lines = new Set()
	let done = false
	for (let i = 0; i < 240 && !done; i++) {
		await sleep(500)
		for (const l of await deep(".alloy-all-line")) lines.add(l)
		done = await js(`(async () => { const h = await window.repo.find(${J(docUrl)}); return Object.keys(h.doc().results ?? {}).length === 6 && !(${DEEP})(".alloy-btn").some((x) => x.textContent.trim() === "Stop"); })()`)
	}
	report.lines = [...lines]
	check("Run all is done by your machines through the task system, not in the page", [...lines].some((l) => /your machines/.test(l)) && ![...lines].some((l) => /in this page/.test(l)), report.lines)
	const results = await js(`(async () => (await window.repo.find(${J(docUrl)})).doc().results)()`)
	report.results = results
	check("every verdict lands in the document, for this text", done && Object.values(results ?? {}).every((r) => r.hash === Object.values(results)[0].hash), results)
	const marks = await deep(".alloy-cmd", "(c) => c.querySelector('.alloy-cmd-title').textContent + ': ' + c.querySelector('.alloy-mark').textContent")
	check("the marks show every run found and every check holding", marks.length === 6 && marks.every((m) => /(found|holds)$/.test(m)), marks)
	report.tasks = await js(`(async () => { const P = ${REGISTRY}; return Object.keys(window.patchworkTasks?.poolHosts ?? {}).length })()`)
	await b.shot(join(SHOTS, "3-run-all.png"))

	// the agent's tool, loaded as the agent loads it, run against the document
	const agentText = await js(`(async () => {
		const P = ${REGISTRY};
		const plugin = P.getRegistry("patchwork:skill").all().find((p) => p.id === "alloy");
		const impl = await plugin.load();
		const handle = await window.repo.find(${J(docUrl)});
		const out = await impl.methods.run(handle, {command: "check Upvote_principle_1"}, {repo: window.repo, actor: {kind: "person"}});
		return out.text;
	})()`)
	check("the run method runs a command of the document", /no counterexample within scope/.test(agentText ?? ""), agentText?.slice(0, 200))
} catch (err) {
	check("probe ran", false, String(err?.stack ?? err))
}
console.log(JSON.stringify({checks: report, logs: b.logs?.slice(-20)}, null, 2).slice(0, 4000))
b.stop(failed ? 1 : 0)
