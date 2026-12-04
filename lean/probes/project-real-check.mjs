// A Lean project in the REAL Patchwork, in a throwaway profile (cdp.mjs):
// install the published package, open a project folder with the Lean
// project tool, then open two of its files with the Lean tool, and check
// what a person sees: the build's verdict, the project's Lean on the file,
// and the file's messages. Nothing is written but to the throwaway
// profile's own settings (the files already have their checks).
//
//   node probes/project-real-check.mjs <automerge:lean package> <automerge:folder> <automerge:file> <automerge:file with #print axioms> [--shots dir]

import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { browser, checklist, sleep } from "./cdp.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [leanPkg, folder, mainFile, axiomsFile] = process.argv.slice(2).filter((a) => a.startsWith("automerge:"));
if (!axiomsFile) {
  console.error("usage: node probes/project-real-check.mjs <lean package> <folder> <file> <axioms file> [--shots dir]");
  process.exit(2);
}
const SHOTS = resolve(process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : join(PKG, "probes/shots/project"));
mkdirSync(SHOTS, { recursive: true });
const J = JSON.stringify;

const b = await browser({ root: PKG, port: 4798, cdp: 9798, page: "/README.md", width: 1400, height: 900, timeout: 600_000 });
const { check, failed } = checklist();
const js = b.js;
const DEEP = `(sel) => { const out = []; const walk = (root) => { out.push(...root.querySelectorAll(sel)); for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot); }; walk(document); return out; }`;
const deep = (sel, map = "(x) => x.textContent") => js(`(${DEEP})(${J(sel)}).map(${map})`);
const text = async (sel) => (await deep(sel)).join(" ").replace(/\s+/g, " ").trim();
const REGISTRY = `(await import("@inkandswitch/patchwork-plugins"))`;

try {
  await b.send("Page.navigate", { url: "https://patchwork.inkandswitch.com/" });
  check("the shell booted with an account", await b.waitFor("!!window.repo && !!window.accountDocHandle", 90_000, 500));
  await js(`(async () => { const ms = await window.repo.find(window.accountDocHandle.doc().moduleSettingsUrl); ms.change((d) => { d.modules ??= []; if (!d.modules.includes(${J(leanPkg)})) d.modules.push(${J(leanPkg)}); }); })()`);
  check("the package installs: the Lean project tool is registered", await b.waitFor(`(async () => (${REGISTRY}).getRegistry("patchwork:tool").all().some((p) => p.id === "lean-project"))()`, 180_000, 500));

  await js(`location.hash = "doc=" + ${J(folder)} + "&tool=lean-project"`);
  const built = await b.waitFor(`/builds/.test(((${DEEP})(".lean .page")[0] ?? {}).textContent ?? "")`, 120_000, 500);
  const page = await text(".lean .page table.figures");
  check("the folder opens as a Lean project, built with its own Lean and Mathlib", built && /leanprover\/lean4:v4\.35\.0/.test(page) && /mathlib/.test(page) && /0 failed/.test(page), page.slice(0, 400));
  await sleep(800);
  await b.shot(join(SHOTS, "1-project.png"));

  await js(`location.hash = "doc=" + ${J(mainFile)} + "&tool=lean"`);
  const ok = await b.waitFor(`/no errors/.test(((${DEEP})(".lean .status")[0] ?? {}).textContent ?? "")`, 120_000, 500);
  const bar = await text(".lean .bar");
  check("Zaz's main file: no errors, checked as part of the project with Lean 4.35.0", ok && /in a Lean project · Lean 4\.35\.0/.test(bar), bar);
  await sleep(800);
  await b.shot(join(SHOTS, "2-main-file.png"));

  await js(`location.hash = "doc=" + ${J(axiomsFile)} + "&tool=lean"`);
  await b.waitFor(`(${DEEP})(".lean .all .msg").length >= 3`, 120_000, 500);
  const msgs = await deep(".lean .all .msg");
  check(
    "the axioms behind the three theorems are Lean's standard three, shown in Patchwork",
    msgs.length === 3 && msgs.every((m) => /depends on axioms: \[propext, Classical\.choice, Quot\.sound\]/.test(m)),
    msgs.map((m) => m.replace(/\s+/g, " ").slice(0, 160)),
  );
  await sleep(800);
  await b.shot(join(SHOTS, "3-axioms.png"));
} catch (err) {
  check("probe ran", false, String(err?.stack ?? err));
}
b.stop(failed ? 1 : 0);
