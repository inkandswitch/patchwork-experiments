// Does the page jank while its pool's tasks are busy? Measured, not argued:
//
//   (in tasks/, after `pnpm install --frozen-lockfile && pnpm build`)
//   node probes/page-load.mjs [--window 20] [--tasks 4] [--profile] [--show] [--json out.json]
//
// A browser's pool and its run workers have no storage and no socket: every
// document a task reads or writes goes through a MessageChannel pipe to the
// Repo of the page that holds the pool (src/pipe.ts), on that page's main
// thread. This opens the stand-in page of browser-run.mjs with `?site` (the
// page's Repo has a database of its own, joined to the pool only by the pipe,
// as on the real site), starts the pool, and samples the page's main thread
// (page-load/page.js: animation-frame gaps, timer lag, long tasks; and here,
// DevTools' Performance.getMetrics) over one window per condition:
//
//   start            the run workers starting, one per slot, each for a task that only waits
//   idle             the pool running, no tasks
//   compute          one CPU-burning task per slot, touching no document
//   small writes     tasks making many small changes (200 of 1 KB to a document, 10 ms apart, six documents each)
//   big documents    tasks each making a 5 MB document in one change (three each, 5 s apart)
//   big changes      tasks each making 50 changes of 100 KB to a document, 50 ms apart (three documents each)
//   page: ...        the same three writes done by the page itself, no task
//   reads            tasks each finding 5 MB documents the page made (three each, 5 s apart)
//
// (page-load/task.js is the work, for the workers and for the page alike.)
// A window is `--window` seconds, or as long as it takes for everything the
// load wrote to be in the page's Repo plus 2 s, whichever is longer. One table
// comes out, then what each load was. `--profile` also samples the page's CPU
// in each window (DevTools' Profiler) and prints where its time went; that
// slows the page a little, so the table of a --profile run is not the one to
// quote. `--show` runs Chrome in a visible window instead of headless.
// `--json` writes everything sampled (the MessageChannel ping too, which the
// table leaves out).
//
// Nothing leaves this machine: no host name resolves in this Chrome (as
// browser-run.mjs --no-network), the page names no sync server (its Repos are
// given the stand-in's default, ws://127.0.0.1:9, where nothing listens), and
// every request the page and its workers made is checked at the end. The
// server and DevTools ports are whichever are free, so this can run beside
// another probe (which will take CPU from it: a run takes about four minutes
// on a quiet machine, and its numbers are that machine's).
//
// The served root is made as browser-run.mjs makes it (that file runs as it
// is imported, so its setup is repeated here rather than shared).
import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { sleep } from "./cdp.mjs";
import { guardChrome, killChrome } from "./chrome-guard.mjs";
import { LISTEN_MS } from "../src/task-advice.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = resolve(HERE, "..");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const arg = (name, otherwise) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : otherwise);
const WINDOW_MS = Number(arg("--window", 20)) * 1000;
const TASKS = Number(arg("--tasks", 4));
const PROFILE = process.argv.includes("--profile");
const SHOW = process.argv.includes("--show");
const JSON_OUT = arg("--json", null);
const TAIL_MS = 2_000; // sampled after a load's last document arrived
const SETTLE_MS = 3_000; // between windows, unsampled
const MB = 1024 * 1024;
const J = JSON.stringify;
const log = (...a) => console.error(new Date().toISOString().slice(11, 23), ...a);

// ── what is served: the built package, the stand-in page, the site's modules ──

if (!existsSync(join(PKG, "dist/index.js"))) {
  console.error("build the package first: pnpm build");
  process.exit(2);
}
const root = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "tasks-page-load-"));
const modules = join(PKG, "node_modules");
const siteModules = resolve(realpathSync(join(modules, "site-automerge-repo")), "../..");
symlinkSync(join(PKG, "dist"), join(root, "dist"));
symlinkSync(join(HERE, "browser-run"), join(root, "probe"));
symlinkSync(join(HERE, "page-load"), join(root, "page-load"));
symlinkSync(join(siteModules, "@automerge/automerge/dist/automerge.wasm"), join(root, "automerge.wasm"));
symlinkSync(join(siteModules, "@automerge/automerge-subduction/dist/automerge-subduction.wasm"), join(root, "subduction.wasm"));
const vendor = {
  "automerge-slim": "@automerge/automerge/slim",
  "automerge-repo-slim": "site-automerge-repo/slim",
  "automerge-repo-storage-indexeddb": "site-automerge-repo-storage-indexeddb",
  "automerge-repo-network-messagechannel": "@automerge/automerge-repo-network-messagechannel",
  "automerge-subduction-slim": "@automerge/automerge-subduction/slim",
  "solid-js": "solid-js",
  "solid-js-web": "solid-js/web",
  "solid-js-store": "solid-js/store",
  "patchwork-plugins": "@inkandswitch/patchwork-plugins",
  "patchwork-filesystem": "@inkandswitch/patchwork-filesystem",
};
mkdirSync(join(root, "stubs"));
const entryPoints = {};
for (const [name, spec] of Object.entries(vendor)) {
  writeFileSync(join(root, "stubs", `${name}.js`), `export * from ${J(spec)};\n`);
  entryPoints[name] = join(root, "stubs", `${name}.js`);
}
await build({
  entryPoints,
  outdir: join(root, "vendor"),
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  nodePaths: [siteModules, modules],
  logLevel: "warning",
  plugins: [
    { name: "leave-the-full-builds-out", setup: (b) => b.onResolve({ filter: /^@automerge\/automerge(-subduction)?$/ }, ({ path }) => ({ path, external: true })) },
    {
      name: "one-repo-for-the-adapter",
      setup: (b) =>
        b.onResolve({ filter: /^@automerge\/automerge-repo\/slim$/ }, (args) =>
          /automerge-repo-network-messagechannel|patchwork-(plugins|filesystem)/.test(args.importer) ? b.resolve("site-automerge-repo/slim", { resolveDir: PKG, kind: args.kind }) : undefined,
        ),
    },
  ],
});

const MIME = { ".js": "text/javascript", ".html": "text/html", ".wasm": "application/wasm", ".map": "application/json", ".json": "application/json" };
const server = createServer((req, res) => {
  const path = join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!path.startsWith(root) || !existsSync(path) || statSync(path).isDirectory()) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": MIME[extname(path)] ?? "application/octet-stream", "cache-control": "no-cache" });
  createReadStream(path).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r)); // port 0: any free one
const base = `http://127.0.0.1:${server.address().port}`;

// ── Chrome, with no network, on a DevTools port of its own choosing ──

const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "tasks-page-load-profile-"));
const chrome = spawn(
  CHROME,
  [
    SHOW ? "" : "--headless=new",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", // no host resolves but this process's server
    "--no-first-run",
    "--no-default-browser-check",
    "--mute-audio",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0", // Chrome picks a free one and writes it in its profile
    "--window-size=1000,700",
    "--disable-backgrounding-occluded-windows", // see `awake` below

    "about:blank",
  ].filter(Boolean),
  { stdio: "ignore", detached: true },
);
let stopped = false;
const stop = (code) => {
  if (stopped) return;
  stopped = true;
  killChrome(chrome);
  server.close();
  setTimeout(() => {
    for (const dir of [profile, root]) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
    process.exit(code);
  }, 500);
};
guardChrome(chrome, { profile, stop });
// The moment a Mac's display goes to sleep, headless Chrome's pages turn
// hidden: no more animation frames, one timer a second (seen in a run of
// this probe, at the minute `pmset -g log` gives for the display). So the
// display is kept from idling to sleep for as long as this process lives, and
// a window the page was hidden in is marked and fails the run.
const awake = existsSync("/usr/bin/caffeinate") ? spawn("/usr/bin/caffeinate", ["-d", "-w", String(process.pid)], { stdio: "ignore" }) : null;
awake?.unref();
setTimeout(() => (console.error("TIMEOUT"), stop(2)), 20 * 60_000).unref();

let devtools;
for (let i = 0; i < 150 && !devtools; i++) {
  try {
    const [port, path] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").trim().split("\n");
    devtools = `ws://127.0.0.1:${port}${path}`;
  } catch {
    await sleep(100);
  }
}
if (!devtools) throw new Error("Chrome didn't start");
const ws = new WebSocket(devtools);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map();
const requests = []; // every request the page and its workers made
const errors = []; // every error they logged
const workers = new Map(); // session → url, and whether it has gone
function send(method, params = {}, sessionId) {
  return new Promise((ok, no) => {
    const id = ++seq;
    pending.set(id, { ok, no, method });
    ws.send(J({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { ok, no, method } = pending.get(m.id);
    pending.delete(m.id);
    return m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result);
  }
  if (m.method === "Network.requestWillBeSent") requests.push(m.params.request.url);
  if (m.method === "Network.webSocketCreated") requests.push(m.params.url);
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 300));
  if (m.method === "Runtime.exceptionThrown") errors.push(String(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text).slice(0, 300));
  // each worker, and its own workers, held at its start until its requests and errors are watched
  if (m.method === "Target.attachedToTarget" && m.params.targetInfo.type === "worker") {
    const { sessionId, targetInfo } = m.params;
    workers.set(sessionId, { url: targetInfo.url, gone: false });
    send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId).catch(() => {});
    send("Runtime.enable", {}, sessionId).catch(() => {});
    send("Network.enable", {}, sessionId).catch(() => {});
    send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
  }
  if (m.method === "Target.detachedFromTarget" && workers.has(m.params.sessionId)) workers.get(m.params.sessionId).gone = true;
});
const runWorkers = () => [...workers.values()].filter((w) => !w.gone && /run-worker-entry/.test(w.url)).length;

/** The page: a tab in a browser context of its own, in front, with its workers watched. */
async function openPage(path) {
  const { browserContextId } = await send("Target.createBrowserContext", {});
  const { targetId } = await send("Target.createTarget", { url: "about:blank", background: false, browserContextId });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  for (const domain of ["Runtime", "Page", "Network", "Performance"]) await send(`${domain}.enable`, {}, sessionId);
  await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
  await send("Page.navigate", { url: `${base}${path}` }, sessionId);
  const js = async (expr, ms = 60_000) => {
    const r = await Promise.race([
      send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId),
      sleep(ms).then(() => ({ exceptionDetails: { text: `no answer in ${ms} ms` } })),
    ]);
    if (r.exceptionDetails) throw new Error(`${expr.slice(0, 120)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const waitFor = async (expr, ms = 15_000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(50)) {
      const value = await js(expr, 5_000).catch(() => false);
      if (value) return value;
    }
    return false;
  };
  return { sessionId, js, waitFor };
}

// ── one window ──

/** DevTools' own count of the page's main thread, in seconds since the page began: every task, and the script in them. */
async function metrics(P) {
  const all = Object.fromEntries((await send("Performance.getMetrics", {}, P.sessionId)).metrics.map((m) => [m.name, m.value]));
  return { task: all.TaskDuration, script: all.ScriptDuration };
}

/**
 * Where a CPU profile's time went, in ms, the heaviest first, the idle time
 * left out: `self`, by the function running (the wasm of automerge and
 * subduction mostly), and `under`, by each JavaScript function that was
 * anywhere on the stack (so a caller counts all it called: these overlap).
 */
function heaviest({ nodes, samples, timeDeltas }) {
  const frames = new Map(nodes.map((node) => [node.id, node.callFrame]));
  const parent = new Map(nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node.id])));
  const named = ({ functionName, url, lineNumber }) => `${functionName || "(anonymous)"}${url ? ` ${url.split("/").at(-1)}:${lineNumber + 1}` : ""}`;
  const self = new Map();
  const under = new Map();
  const add = (to, name, ms) => to.set(name, (to.get(name) ?? 0) + ms);
  samples.forEach((id, i) => {
    const ms = timeDeltas[i] / 1000;
    add(self, named(frames.get(id)), ms);
    const stack = new Set();
    for (let at = id; at !== undefined; at = parent.get(at)) if (/\.js$/.test(frames.get(at).url)) stack.add(named(frames.get(at)));
    for (const name of stack) add(under, name, ms);
  });
  const top = (times, n) => [...times].filter(([name]) => name !== "(idle)").sort((a, b) => b[1] - a[1]).slice(0, n);
  return { self: top(self, 8), under: top(under, 24) };
}

/**
 * Samples the page while `load` (an expression in the page giving a promise,
 * or null for none) goes on: until it resolves and TAIL_MS more, and WINDOW_MS
 * at least.
 */
async function measure(P, name, load) {
  await sleep(SETTLE_MS);
  log(name);
  if (PROFILE) await send("Profiler.start", {}, P.sessionId);
  const before = await metrics(P);
  await P.js("load.start()");
  const t0 = Date.now();
  const did = load ? await P.js(load, 5 * 60_000) : null;
  const loadMs = Date.now() - t0;
  await sleep(Math.max(WINDOW_MS - loadMs, load ? TAIL_MS : 0));
  const sampled = await P.js("load.stop()");
  const after = await metrics(P);
  const cpu = PROFILE ? heaviest((await send("Profiler.stop", {}, P.sessionId)).profile) : null;
  return { name, ...sampled, loadMs: load ? loadMs : null, did, task: after.task - before.task, script: after.script - before.script, cpu, runWorkers: runWorkers() };
}

// ── the run ──

const results = [];
let failed = false;
try {
  const P = await openPage("/probe/index.html?site");
  if (!(await P.waitFor("window.ready === true", 20_000))) throw new Error("the page did not start");
  log(`${await P.js("navigator.userAgent.match(/Chrome\\/[\\d.]+/)[0]")}${SHOW ? ", visible" : ", headless"}; ${await P.js("navigator.hardwareConcurrency")} cores; page ${await P.js("document.visibilityState")}`);
  await P.js("probe.makeAccount()");
  await P.js("probe.mountBackground()");
  if (!(await P.waitFor("probe.status()?.state === 'running'", 30_000))) throw new Error(`the pool did not start: ${J(await P.js("probe.status()"))}`);
  const slots = await P.js("probe.status().slots");
  await sleep(LISTEN_MS);
  await P.js("import('/page-load/page.js').then(() => true)");
  if (PROFILE) {
    await send("Profiler.enable", {}, P.sessionId);
    await send("Profiler.setSamplingInterval", { interval: 500 }, P.sessionId);
  }
  const tasks = Math.min(TASKS, slots);
  /** `input` once per task, as the page is handed it. */
  const each = (input, n = tasks) => J(Array.from({ length: n }, () => input));
  const small = { kind: "changes", docs: 6, changes: 200, bytes: 1024, everyMs: 10 };
  const bigDocs = { kind: "big", docs: 3, bytes: 5 * MB, everyMs: 5000 };
  const bigChanges = { kind: "changes", docs: 3, changes: 50, bytes: 100 * 1024, everyMs: 50 };

  // The run workers start with their first tasks, one per slot: a window of its own, so the others have them already.
  results.push(await measure(P, `start: ${slots} run workers`, `load.tasks(${each({ kind: "wait", ms: 1000 }, slots)})`));
  results.push(await measure(P, "idle", null));
  results.push(await measure(P, `compute x${slots}`, `load.tasks(${each({ kind: "burn", ms: WINDOW_MS - 4000 }, slots)})`));
  results.push(await measure(P, `small writes x${tasks}`, `load.tasks(${each(small)})`));
  results.push(await measure(P, `big documents x${tasks}`, `load.tasks(${each(bigDocs)})`));
  results.push(await measure(P, `big changes x${tasks}`, `load.tasks(${each(bigChanges)})`));
  results.push(await measure(P, `page: small writes x${tasks}`, `load.here(${each(small)})`));
  const made = await measure(P, `page: big documents x${tasks}`, `load.here(${each(bigDocs)})`);
  results.push(made);
  results.push(await measure(P, `page: big changes x${tasks}`, `load.here(${each(bigChanges)})`));
  // each task finds the documents one of the page's "tasks" made two windows ago, at the pace they were made
  const urls = made.did.docs.map((doc) => doc.url);
  const reads = Array.from({ length: tasks }, (_, i) => ({ kind: "read", urls: urls.slice(i * bigDocs.docs, (i + 1) * bigDocs.docs), everyMs: bigDocs.everyMs }));
  results.push(await measure(P, `reads x${tasks}`, `load.tasks(${J(reads)})`));

  // ── the table ──
  const f = (x, digits = 0) => (x == null ? "-" : x.toFixed(digits));
  const mb = (bytes) => (bytes / MB).toFixed(bytes < 10 * MB ? 2 : 1);
  const rows = results.map((r) => ({
    condition: `${r.name}${r.hidden ? " (HIDDEN)" : ""}`,
    "win s": f(r.ms / 1000, 1),
    frames: `${r.frames.n + 1}`,
    fps: f((r.frames.n + 1) / (r.ms / 1000), 1),
    ">50ms n (ms)": `${r.frames.over50.n} (${f(r.frames.over50.ms)})`,
    ">100ms n (ms)": `${r.frames.over100.n} (${f(r.frames.over100.ms)})`,
    "worst gap": f(r.frames.max),
    "p95 gap": f(r.frames.p95, 1),
    "lag p95": f(r.lag.p95, 1),
    "lag max": f(r.lag.max),
    "longtasks n (ms, max)": r.long ? `${r.long.n} (${f(r.long.ms)}, ${f(r.long.max)})` : "not reported",
    "main %": f((100 * r.task) / (r.ms / 1000), 1),
    "script s": f(r.script, 2),
  }));
  const columns = Object.keys(rows[0]);
  const width = (c) => Math.max(c.length, ...rows.map((row) => row[c].length));
  const line = (cells) => cells.map((cell, i) => (i ? cell.padStart(width(columns[i])) : cell.padEnd(width(columns[i])))).join("  ");
  console.log(`\nThe page's main thread, per window (frame gaps, lag and long tasks in ms; main % is DevTools' TaskDuration over the window):\n`);
  console.log(line(columns));
  console.log(line(columns.map((c) => "-".repeat(width(c)))));
  for (const row of rows) console.log(line(columns.map((c) => row[c])));

  console.log(`\nWhat each load was, and what moved in its window (asked: from doWork to its result; ran: inside the task's code; the slowest of each).`);
  console.log(`pipe: sync messages the page's Repo took from and sent to the pool's workers; saved: what the page handed IndexedDB.\n`);
  for (const r of results) {
    const { did } = r;
    const worst = (xs) => f(Math.max(...xs.map((x) => x ?? 0)) / 1000, 1);
    const load = !did
      ? "no tasks"
      : `in the ${did.where}; ${did.changes} changes, ${mb(did.bytes)} MB ${/read/.test(r.name) ? "read" : "written"}, ${did.docs.length} documents; asked ${worst(did.asked)} s, ran ${worst(did.ran)} s; ` +
        `${did.docs.length ? `the page had all of it ${did.arrived == null ? "NEVER" : `${f(did.arrived / 1000, 2)} s after the last ended`}; ` : ""}load over at ${f(r.loadMs / 1000, 1)} s` +
        (did.errors.length ? `; ERRORS ${J(did.errors)}` : "");
    console.log(`  ${r.name}: ${load}`);
    console.log(`      pipe in ${mb(r.pipe.inBytes)} MB (${r.pipe.inMessages} messages), out ${mb(r.pipe.outBytes)} MB (${r.pipe.outMessages}); saved ${mb(r.saved.bytes)} MB (${r.saved.puts} puts); ${r.runWorkers} run workers alive`);
    if (did?.errors.length || did?.arrived === null) failed = true;
  }
  const blamed = results.filter((r) => r.loaf?.blamed.length);
  if (blamed.length) console.log(`\nWhat Chrome blames for the long frames (long-animation-frame: frames, their blocking ms; then script ms by entry point):\n`);
  for (const r of blamed) console.log(`  ${r.name}: ${r.loaf.n} frames, blocking ${f(r.loaf.blocking)} ms\n${r.loaf.blamed.map(([what, ms]) => `      ${f(ms).padStart(6)} ms  ${what}`).join("\n")}`);
  if (PROFILE) {
    const listed = (times) => times.map(([name, ms]) => `      ${f(ms).padStart(6)}  ${name}`).join("\n");
    console.log(`\nWhere the page's CPU went (ms, sampled every 0.5 ms): the functions running, then the JavaScript functions on the stack, callers counting what they called:\n`);
    for (const r of results) console.log(`  ${r.name}\n    running\n${listed(r.cpu.self)}\n    on the stack\n${listed(r.cpu.under)}`);
  }

  // ── what the numbers rest on ──
  const idle = results.find((r) => r.name === "idle");
  const fps = (idle.frames.n + 1) / (idle.ms / 1000);
  console.log(`\nrequestAnimationFrame at idle: ${f(fps, 1)} a second${fps < 50 ? "  ← NOT ticking as a visible tab's does: read the lag columns, or run with --show" : ""}`);
  const hidden = results.filter((r) => r.hidden).map((r) => r.name);
  if (hidden.length) console.log(`THE PAGE WAS HIDDEN during ${J(hidden)} (did the display sleep?): those rows are a hidden tab's, not a visible one's`);
  if (hidden.length) failed = true;
  const outside = requests.filter((url) => !/^(data:|blob:|about:)/.test(url) && new URL(url).hostname !== "127.0.0.1");
  console.log(`network: ${requests.length} requests by the page and its workers, ${outside.length ? `LEFT THIS MACHINE: ${J([...new Set(outside)])}` : "none beyond 127.0.0.1"}`);
  if (errors.length) console.log(`errors logged (${errors.length}): ${J([...new Set(errors)].slice(0, 8))}`);
  if (outside.length) failed = true;
  if (JSON_OUT) writeFileSync(JSON_OUT, J({ window: WINDOW_MS, tasks, slots, results }, null, 1));
} catch (error) {
  console.error(error?.stack ?? error);
  failed = true;
}
stop(failed ? 1 : 0);
