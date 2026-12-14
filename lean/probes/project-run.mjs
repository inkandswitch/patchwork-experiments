// A Lean project end to end through the real sync server: ask a running
// daemon to build a folder (what the Lean project tool does), follow the
// build, then check one of its files with the project behind it (what the
// Lean tool does when that file is opened).
//
//   node probes/project-run.mjs <folder url> <inbox url> [<path of a file to check>] [--hours 4]

import { askToBuild, askToCheck, rebuild } from "../src/model.js";
import { waitForCheck, report } from "../src/agent-tools.js";
import { textOf } from "../src/protocol.js";

const args = process.argv.slice(2);
const [folderUrl, inbox] = args.filter((a) => a.startsWith("automerge:"));
const path = args.find((a) => a.endsWith(".lean"));
if (!folderUrl || !inbox) {
  console.error("usage: node probes/project-run.mjs <folder url> <inbox url> [<file path>] [--hours 4]");
  process.exit(2);
}
const HOURS = Number(args.includes("--hours") ? args[args.indexOf("--hours") + 1] : 4);

const { Repo, initSubduction } = await import("@automerge/automerge-repo");
await initSubduction();
const repo = new Repo({ network: [], subductionWebsocketEndpoints: ["wss://subduction.sync.inkandswitch.com"] });
const t0 = Date.now();
const T = () => `${Math.round((Date.now() - t0) / 1000)} s`;

const folder = await repo.find(folderUrl);
const project = await askToBuild(repo, folder, { serverUrl: inbox, by: "probes/project-run" });
console.log(`${T()} asked ${inbox} to build ${folderUrl}; project check ${project.url}`);
if (args.includes("--rebuild")) {
  await rebuild(repo, folder);
  console.log(`${T()} asked it to build again`);
}

let lastLine = "";
const final = await new Promise((resolve) => {
  const tick = () => {
    const p = project.doc() ?? {};
    const c = p.counts ?? {};
    const line = `${p.status}${p.progress?.total ? ` ${p.progress.done}/${p.progress.total}` : ""}${p.counts ? ` (built ${c.built}, warnings ${c.warnings}, failed ${c.failed})` : ""}`;
    if (line !== lastLine) console.log(`${T()} ${line}`);
    lastLine = line;
    if ((p.status === "done" || p.status === "failed") && p.finishedAt > t0) return resolve(p), true;
    return false;
  };
  if (tick()) return;
  const on = () => tick() && (project.off("change", on), clearTimeout(timer));
  project.on("change", on);
  const timer = setTimeout(() => {
    project.off("change", on);
    resolve(project.doc());
  }, HOURS * 3600_000);
});
console.log(`${T()} project: ${final.status}${final.error ? `: ${final.error}` : ""}`);
for (const [name, m] of Object.entries(final.modules ?? {})) if (m.status === "failed") console.log(`  FAILED ${name}\n${(m.messages ?? []).map((x) => `    ${x.severity}${x.line ? ` line ${x.line}` : ""}: ${x.text.split("\n")[0]}`).join("\n")}`);

let failures = final.status === "done" ? 0 : 1;
if (path) {
  const id = Object.entries(final.files ?? {}).find(([, p]) => p === path)?.[0];
  if (!id) {
    console.log(`FAIL ${path} isn't in the project's files`);
    failures++;
  } else {
    const file = await repo.find(`automerge:${id}`);
    const check = await askToCheck(repo, file, { serverUrl: inbox, project: folderUrl, by: "probes/project-run" });
    const t1 = Date.now();
    const done = await waitForCheck(check, file, 30 * 60_000);
    console.log(`${T()} ${path} checked with the project in ${Math.round((Date.now() - t1) / 1000)} s:`);
    console.log(report(file.url, check, textOf(file.doc()), { done, withGoals: false }));
    if (!done || check.doc().status !== "done" || (check.doc().messages ?? []).some((m) => m.severity === "error")) failures++;
  }
}
console.log(failures ? `${failures} FAILED` : "all passed");
await new Promise((r) => setTimeout(r, 2000));
process.exit(failures ? 1 : 0);
