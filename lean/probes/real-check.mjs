// The PUBLISHED package in the REAL Patchwork, in a fresh throwaway profile
// (cdp.mjs): install it through that profile's own module settings, make a
// Lean file there that names a running daemon's inbox, and check that the
// tool mounts, the daemon's answer arrives (messages in the editor, goals
// beside it), that an edit is re-checked, that typing `\to ` gives `→`, and
// that the agent tool works from the page. Nothing is written anywhere a
// person would see: the account, its module settings and the file all
// belong to the throwaway profile (the daemon's inbox gains one entry).
//
//   node probes/real-check.mjs <automerge:lean package> <automerge:inbox> [--shots dir] [--shell https://…/]

import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { browser, checklist, sleep } from "./cdp.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [leanPkg, inbox] = process.argv.slice(2);
if (!/^automerge:\w+$/.test(leanPkg ?? "") || !/^automerge:\w+$/.test(inbox ?? "")) {
  console.error("usage: node probes/real-check.mjs <automerge:lean package> <automerge:inbox> [--shots dir]");
  process.exit(2);
}
const arg = (n, d = null) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : d;
};
const SHOTS = resolve(arg("--shots") ?? join(PKG, "probes/shots/real"));
const SHELL = arg("--shell", "https://patchwork.inkandswitch.com/");
mkdirSync(SHOTS, { recursive: true });
const J = JSON.stringify

// small: no Mathlib, so the check doesn't wait minutes for Mathlib to load
const SOURCE = `theorem and_swap (p q : Prop) (h : p ∧ q) : q ∧ p := by
  obtain ⟨hp, hq⟩ := h
  constructor
  · exact hq
  · exact hp

#eval (List.range 4).map (· * 10)

example : 2 + 2 = 5 := by decide
`;

const b = await browser({ root: PKG, port: 4797, cdp: 9797, page: "/README.md", width: 1400, height: 900, timeout: 600_000 });
const { check, failed } = checklist();
const js = b.js;
const DEEP = `(sel) => { const out = []; const walk = (root) => { out.push(...root.querySelectorAll(sel)); for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot); }; walk(document); return out; }`;
const deep = (sel, map = "(x) => x.textContent") => js(`(${DEEP})(${J(sel)}).map(${map})`);
const REGISTRY = `(await import("@inkandswitch/patchwork-plugins"))`;
const report = {};

try {
  await b.send("Page.navigate", { url: SHELL });
  check("the shell booted with an account", await b.waitFor("!!window.repo && !!window.accountDocHandle", 90_000, 500));

  report.install = await js(`(async () => {
    const ms = await window.repo.find(window.accountDocHandle.doc().moduleSettingsUrl);
    ms.change((d) => { d.modules ??= []; if (!d.modules.includes(${J(leanPkg)})) d.modules.push(${J(leanPkg)}); });
    return ms.doc().modules.length;
  })()`);
  const t0 = Date.now();
  const registered = await b.waitFor(
    `(async () => { const P = ${REGISTRY}; return P.getRegistry("patchwork:tool").all().some((p) => p.id === "lean") && P.getRegistry("patchwork:datatype").all().some((p) => p.id === "lean") && P.getRegistry("agent:tool").all().some((p) => p.id === "lean_check"); })()`,
    180_000,
    500,
  );
  check("the package installs from its url: the Lean tool, datatype and agent tool are registered", registered, { modules: report.install, ms: Date.now() - t0 });

  const docUrl = await js(`window.repo.create({"@patchwork": {type: "lean"}, name: "RealCheck.lean", extension: "lean", mimeType: "text/x-lean", content: ${J(SOURCE)}, lean: {server: ${J(inbox)}}}).url`);
  await js(`location.hash = "doc=" + ${J(docUrl)}`);
  check("the Lean tool mounts on the file", await b.waitFor(`(${DEEP})(".lean .cm-content").length > 0`, 90_000, 500), await deep(".lean .bar .name"));

  // the daemon's answer, for exactly this text
  const answered = await b.waitFor(`(${DEEP})(".lean .status .bad, .lean .status .good").length > 0 && /error/.test((${DEEP})(".lean .status")[0].textContent)`, 240_000, 500);
  report.status = await deep(".lean .status");
  check("the daemon's answer arrives: the status says 1 error", answered && /1 error/.test(report.status[0] ?? ""), report.status);
  report.all = await deep(".lean .all .msg");
  check("every message is listed: #eval's output and the false example", report.all.some((m) => m.includes("[0, 10, 20, 30]")) && report.all.some((m) => /line 9/.test(m) && /error/.test(m)), report.all);
  check("the error is marked in the editor's gutter", (await deep(".lean .cm-lint-marker-error", "() => 1")).length > 0);
  await sleep(800);
  await b.shot(join(SHOTS, "1-checked.png"));

  // put the cursor on line 3 (after `constructor`): the goal panel shows both cases
  await js(`(() => { const ed = (${DEEP})(".lean .cm-content")[0]; ed.focus(); const v = ed.cmView?.view ?? null; return !!v })()`);
  const lines = await deep(".lean .cm-line", "(l) => l.getBoundingClientRect().toJSON()");
  const l3 = lines[2];
  await b.click(l3.x + l3.width - 4, l3.y + l3.height / 2);
  await b.click(l3.x + l3.width - 4, l3.y + l3.height / 2);
  const goal = await b.waitFor(`(${DEEP})(".lean .goals pre.goal").length >= 2`, 10_000, 200);
  report.goals = await deep(".lean .goals pre.goal");
  check("the cursor's line shows its goals (two cases after constructor)", goal && report.goals.some((g) => g.includes("case left")) && report.goals.some((g) => g.includes("case right")), report.goals);
  await b.shot(join(SHOTS, "2-goals.png"));

  // an edit: fix the false example by typing at the end of the file, and use \to on the way
  const last = (await deep(".lean .cm-line", "(l) => l.getBoundingClientRect().toJSON()")).at(-1);
  await b.click(last.x + 2, last.y + last.height / 2);
  for (const ch of "example : True \\to True := fun h ") await b.send("Input.insertText", { text: ch });
  for (const ch of "=> h") await b.send("Input.insertText", { text: ch });
  await sleep(300);
  const text = await js(`(async () => (await window.repo.find(${J(docUrl)})).doc().content)()`);
  check("typing \\to and a space gives →, in the document", /example : True → True := fun h => h/.test(text), text.split("\n").at(-1));
  // replace the false example through the document (as a second person would)
  await js(`(async () => { const h = await window.repo.find(${J(docUrl)}); const A = await import("@automerge/automerge"); h.change((d) => A.updateText(d, ["content"], d.content.replace("2 + 2 = 5", "2 + 2 = 4"))); })()`);
  const t1 = Date.now();
  const clean = await b.waitFor(`/no errors/.test(((${DEEP})(".lean .status")[0] ?? {}).textContent ?? "")`, 120_000, 300);
  check("an edit is re-checked: no errors", clean, { status: await deep(".lean .status"), ms: Date.now() - t1 });
  await b.shot(join(SHOTS, "3-fixed.png"));

  // the agent's tool, loaded as the agent loads it
  const agentText = await js(`(async () => {
    const P = ${REGISTRY};
    const plugin = P.getRegistry("agent:tool").all().find((p) => p.id === "lean_check");
    const tool = await plugin.load();
    const out = await tool.execute({ file: ${J(docUrl)}, wait_seconds: 120 }, { repo: window.repo });
    return typeof out === "string" ? out : out.text;
  })()`);
  check("the agent tool reads the file's check", /No errors\./.test(agentText ?? "") && /\[0, 10, 20, 30\]/.test(agentText ?? ""), agentText?.slice(0, 400));
  report.doc = docUrl;
} catch (err) {
  check("probe ran", false, String(err?.stack ?? err));
}
console.log(JSON.stringify({ checks: report, logs: b.logs?.slice(-20) }, null, 2).slice(0, 4000));
b.stop(failed ? 1 : 0);
