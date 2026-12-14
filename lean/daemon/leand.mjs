#!/usr/bin/env node
// leand: a Lean daemon for Patchwork.
//
//   node daemon/leand.mjs [--sync wss://…] [--state ~/.patchwork-lean]
//                         [--max-open N] [--title "…"] [--new-server] [--no-sandbox]
//
// It is an automerge peer, not a web service: it syncs with the same server
// Patchwork does, and owns one `lean-server` document, its inbox. It prints
// that document's URL; paste it into a Lean file's "Server" box. A file asks
// to be checked by adding itself to the inbox's `files`; from then on, every
// change to its text goes to Lean's language server, and what Lean says
// (messages, and the goal after each line) goes into the file's check doc.
// Nothing listens on a port. (The shape is fea's fead and openfoam's foamd.)
//
// Lean is 4.36.0 with all of Mathlib, in a Lake project under the state
// folder (`daemon/setup.sh` makes it). It runs sandboxed (daemon/sandbox.mjs):
// a file's `#eval` can run code, so Lean gets no network and can't read the
// home folder. --no-sandbox turns that off (don't, for files from others).
//
// --max-open is how many files Lean keeps open at once (2 by default): each
// is a process holding its imports, about 1.5 GB with Mathlib.
//
// State (--state, default ~/.patchwork-lean): config.json (the inbox URL and
// this daemon's id), automerge/ (a local copy of every doc it touches),
// project/ (the Lake project: Lean's toolchain pin, Mathlib).

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { homedir, hostname, platform, arch } from "node:os";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LspClient } from "./lsp.mjs";
import { Sessions } from "./sessions.mjs";
import { Project } from "./projects.mjs";
import { serveCommand } from "./sandbox.mjs";
import { newServer, setOpen, subscriptions, projectSubscriptions, sameHeads, PROJECT_TYPE, textOf, markChecking, writeResult, markFailed, HEARTBEAT_MS, PROTOCOL_VERSION, SERVER_TYPE, CHECK_TYPE } from "../src/protocol.js";

const VERSION = "0.1.0";
const HERE = dirname(fileURLToPath(import.meta.url));

function codeCommit() {
  try {
    const head = spawnSync("git", ["-C", HERE, "rev-parse", "--short=12", "HEAD"], { encoding: "utf8" });
    if (head.status !== 0) return null;
    const dirty = spawnSync("git", ["-C", HERE, "status", "--porcelain", "--", ".."], { encoding: "utf8" });
    return { commit: head.stdout.trim(), dirty: dirty.status === 0 && dirty.stdout.trim().length > 0 };
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2);
    if (["new-server", "no-sandbox", "help"].includes(k)) out[k] = true;
    else {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`--${k} needs a value`);
      out[k] = v;
    }
  }
  const known = new Set(["sync", "state", "max-open", "title", "new-server", "no-sandbox", "help"]);
  for (const k of Object.keys(out)) if (!known.has(k)) throw new Error(`unknown option --${k}`);
  return out;
}

const within = (ms, p, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: timed out after ${ms / 1000} s`)), ms))]);

/** Lean's version and Mathlib's, as the project pins them. */
function versions(projectDir, lake) {
  const v = spawnSync(lake, ["env", "lean", "--version"], { cwd: projectDir, encoding: "utf8" });
  const lean = v.status === 0 ? (/version ([^\s,]+)/.exec(v.stdout)?.[1] ?? v.stdout.trim()) : null;
  let mathlib = null;
  try {
    const m = JSON.parse(readFileSync(join(projectDir, "lake-manifest.json"), "utf8"));
    const p = m.packages?.find((x) => x.name === "mathlib");
    mathlib = p ? { rev: p.rev, tag: p.inputRev ?? null } : null;
  } catch {
    /* no manifest: setup.sh hasn't run */
  }
  return { lean, mathlib };
}

export async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(String(err.message));
    args = { help: true };
  }
  if (args.help) {
    console.error(readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 5).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    process.exit(1);
  }
  const SYNC = args.sync ?? process.env.PATCHWORK_SYNC ?? "wss://subduction.sync.inkandswitch.com";
  const stateDir = resolve(args.state ?? process.env.LEAND_STATE ?? join(homedir(), ".patchwork-lean"));
  const projectDir = join(stateDir, "project");
  const elanDir = process.env.ELAN_HOME ?? join(homedir(), ".elan");
  const lake = join(elanDir, "bin", "lake");
  if (!existsSync(join(projectDir, "lake-manifest.json"))) throw new Error(`no Lean project at ${projectDir}: run daemon/setup.sh first`);
  if (!existsSync(lake)) throw new Error(`no lake at ${lake}: install elan (daemon/setup.sh does)`);
  const configFile = join(stateDir, "config.json");
  const config = existsSync(configFile) ? JSON.parse(readFileSync(configFile, "utf8")) : {};
  config.daemonId ??= randomUUID();
  const save = () => writeFileSync(configFile, JSON.stringify(config, null, 2));
  save();

  const say = (m) => console.log(`${new Date().toTimeString().slice(0, 8)} ${m}`);
  const maxOpen = args["max-open"] ? Math.max(1, Number(args["max-open"]) | 0) : 2;
  const sandbox = !args["no-sandbox"];
  const { lean, mathlib } = versions(projectDir, lake);
  if (!lean) throw new Error(`Lean didn't start in ${projectDir}`);
  say(`Lean ${lean}, Mathlib ${mathlib?.tag ?? "?"} (${mathlib?.rev?.slice(0, 10) ?? "?"})`);
  say(sandbox ? "Lean runs sandboxed: no network, no home folder" : "Lean runs UNCONFINED (--no-sandbox): any file it checks can run code as you");
  const CODE = codeCommit();

  const { Repo, initSubduction } = await import("@automerge/automerge-repo");
  const { NodeFSStorageAdapter } = await import("@automerge/automerge-repo-storage-nodefs");
  await initSubduction();
  const repo = new Repo({ storage: new NodeFSStorageAdapter(join(stateDir, "automerge")), network: [], subductionWebsocketEndpoints: [SYNC] });
  say(`syncing with ${SYNC}`);

  const startedAt = Date.now();
  const daemonInfo = () => ({
    id: config.daemonId,
    host: hostname(),
    platform: `${platform()} ${arch()}`,
    lean,
    mathlib,
    sandbox,
    maxOpen,
    version: VERSION,
    commit: CODE?.commit ?? null,
    dirty: CODE?.dirty ?? null,
    protocol: PROTOCOL_VERSION,
    startedAt,
    heartbeat: Date.now(),
  });
  // what a check says about who checked it
  const stamp = { id: config.daemonId, host: hostname(), lean, mathlib: mathlib?.tag ?? mathlib?.rev ?? null };

  let server;
  if (config.serverUrl && !args["new-server"]) {
    server = await within(60_000, repo.find(config.serverUrl), "loading the inbox");
    if (server.doc()?.["@patchwork"]?.type !== SERVER_TYPE) throw new Error(`${config.serverUrl} isn't a lean-server doc`);
  } else {
    server = await repo.create2(newServer({ title: args.title ?? `Lean on ${hostname()}`, daemon: daemonInfo() }));
    config.serverUrl = server.url;
    save();
    say("made a new inbox");
  }
  server.change((d) => {
    d.daemon = daemonInfo();
    d.open = {};
    if (args.title) d.title = args.title;
  });
  console.log(`\n  inbox: ${server.url}\n  open:  https://patchwork.inkandswitch.com/#doc=${server.url}\n  paste the inbox url into a Lean file's Server box\n`);
  const beat = setInterval(() => server.change((d) => (d.daemon.heartbeat = Date.now())), HEARTBEAT_MS);

  // ------------------------------------------------------------ Lean's server
  let lsp = null;
  let restarts = 0;
  const watched = new Map(); // file id → { file, check, off, timer }
  const startLean = async () => {
    const { command, args: a, env } = serveCommand({ lake, projectDir, toolchainDir: elanDir, sandbox });
    lsp = new LspClient({ command, args: a, env, cwd: projectDir, log: say });
    lsp.on("notification", (method, params) => sessions.notification(method, params));
    lsp.on("exit", (code, signal) => {
      if (stopping) return;
      say(`Lean's server stopped (${signal ?? code}); starting it again`);
      sessions.forgetAll();
      const delay = Math.min(60_000, 1000 * 2 ** Math.min(6, restarts++));
      setTimeout(() => startLean().then(() => { for (const w of watched.values()) push(w); }, (err) => say(`Lean: ${err.message}`)), delay);
    });
    await lsp.initialize(pathToFileURL(projectDir).href);
    say("Lean's server is up");
  };

  // ------------------------------------------------------------ writes to checks, batched
  const pending = new Map(); // id → what to write next
  let flushTimer = null;
  const flush = () => {
    flushTimer = null;
    for (const [id, w] of pending) {
      pending.delete(id);
      const entry = watched.get(id);
      if (!entry) continue;
      const now = Date.now();
      entry.check.change((d) => {
        if (w.failed) markFailed(d, { error: w.failed, now });
        else if (w.heads) writeResult(d, { heads: w.heads, messages: w.messages, processing: w.processing, goals: w.goals, daemon: w.stamp ?? stamp, now });
        else if (w.checking) markChecking(d, { heads: w.checking, daemon: w.stamp ?? stamp, now });
      });
      if (w.goals !== undefined) say(`checked ${id}: ${w.messages.filter((m) => m.severity === "error").length} errors, ${w.messages.length} messages`);
    }
  };
  const write = (id, w) => {
    const prev = pending.get(id);
    // a result supersedes "checking"; a later result supersedes an earlier one
    pending.set(id, prev && w.checking && prev.heads ? prev : w);
    flushTimer ??= setTimeout(flush, 250);
  };
  const sessions = new Sessions({ server: () => lsp, projectDir, write, say, maxOpen });
  setInterval(() => {
    sessions.sweep();
    for (const p of projects.values()) p.sessions?.sweep();
  }, 60_000).unref();

  // ------------------------------------------------------------ projects
  const projects = new Map(); // folder id → Project
  const watchProject = async ({ id, folder, check, rebuild }) => {
    const have = projects.get(id);
    if (have === null) return; // loading
    if (have) {
      if (rebuild > (have.rebuiltAt ?? 0)) {
        have.rebuiltAt = rebuild;
        have.dirty = true;
        have.go({ force: true }).then(() => pushProjectFiles(id));
      }
      return;
    }
    projects.set(id, null);
    let ch;
    try {
      ch = await within(60_000, repo.find(check), `loading the project check for ${id}`);
    } catch (err) {
      say(`${err.message}; trying again later`);
      projects.delete(id);
      return;
    }
    if (ch.doc()?.["@patchwork"]?.type !== PROJECT_TYPE || ch.doc()?.folder !== folder) {
      say(`${id}: its check doc isn't a lean-project for it; ignoring it`);
      return;
    }
    const p = new Project({ repo, id, folder, check: ch, stateDir, toolchainDir: elanDir, sandbox, say, stamp, maxOpen });
    p.rebuiltAt = rebuild;
    projects.set(id, p);
    say(`building the project ${id} in ${p.workspace}`);
    p.go({ force: true }).then(() => pushProjectFiles(id));
    // after any later build (a change to its files), its open files go round again
    p.afterBuild = () => pushProjectFiles(id);
  };
  const pushProjectFiles = (projectId) => {
    for (const w of watched.values()) if (w && w.project === projectId) push(w);
  };

  // ------------------------------------------------------------ files
  const push = async (w) => {
    const doc = w.file.doc();
    if (!doc) return;
    const heads = w.file.heads();
    const checked = w.check.doc();
    let s = sessions;
    if (w.project) {
      const p = projects.get(w.project);
      if (!p) {
        // still loading (null), or asked for in the inbox but not reached yet: wait for it
        const asked = projectSubscriptions(server.doc()).some((x) => x.id === w.project);
        if (projects.has(w.project) || asked) return write(w.id, { checking: heads });
        return write(w.id, { failed: "This file's project isn't built on this server: open its folder in the Lean project tool and give it this server." });
      }
      const st = p.check.doc()?.status;
      if (st !== "done" && st !== "failed") return write(w.id, { checking: heads }); // its project is still being built: back once it is
      if (!p.builtDigest && st === "failed" && !p.check.doc()?.builtDigest) return write(w.id, { failed: `The project couldn't be built: ${String(p.check.doc()?.error ?? "").split("\n")[0]}` });
      try {
        s = await p.sessionsReady(write);
      } catch (err) {
        return write(w.id, { failed: `The project's Lean server didn't start: ${err.message}` });
      }
    } else if (!lsp || lsp.exited) return;
    if (!s.open.has(w.id) && checked?.status === "done" && sameHeads(checked.heads, heads)) return; // already checked, nothing changed
    s.update(w.id, textOf(doc), heads);
  };
  const watch = async ({ id, file, check, project }) => {
    if (watched.has(id)) return;
    watched.set(id, null); // claimed while loading
    let fh, ch;
    try {
      [fh, ch] = await Promise.all([within(60_000, repo.find(file), `loading the file ${id}`), within(60_000, repo.find(check), `loading the check for ${id}`)]);
    } catch (err) {
      say(`${err.message}; trying again later`);
      watched.delete(id);
      return;
    }
    if (ch.doc()?.["@patchwork"]?.type !== CHECK_TYPE || ch.doc()?.file !== file) {
      say(`${id}: its check doc isn't a lean-check for it; ignoring it`);
      return; // stays claimed: not worth retrying
    }
    const w = { id, file: fh, check: ch, timer: null, project: project ? project.replace(/^automerge:/, "") : null };
    const onChange = () => {
      clearTimeout(w.timer);
      w.timer = setTimeout(() => push(w), 150);
    };
    fh.on("change", onChange);
    w.off = () => {
      clearTimeout(w.timer);
      fh.off("change", onChange);
    };
    watched.set(id, w);
    say(`watching ${id} (${fh.doc()?.name ?? fh.doc()?.title ?? "untitled"})`);
    push(w);
  };
  const reconcile = () => {
    const subs = subscriptions(server.doc());
    const want = new Set(subs.map((s) => s.id));
    for (const s of subs) watch(s);
    for (const [id, w] of watched) {
      if (want.has(id) || !w) continue;
      w.off();
      watched.delete(id);
      (w.project ? projects.get(w.project)?.sessions : sessions)?.close(id, "(no longer asked for)");
    }
    const psubs = projectSubscriptions(server.doc());
    for (const p of psubs) watchProject(p);
    const wantP = new Set(psubs.map((p) => p.id));
    for (const [id, p] of projects) {
      if (wantP.has(id) || !p) continue;
      p.stop();
      projects.delete(id);
      say(`stopped building the project ${id} (no longer asked for)`);
    }
    const all = [...sessions.open.values(), ...[...projects.values()].flatMap((p) => (p?.sessions ? [...p.sessions.open.values()] : []))];
    const open = Object.fromEntries(all.map((s) => [s.id, { since: s.edited }]));
    // no change when nothing differs (setOpen), or this write would wake reconcile again
    server.change((d) => void setOpen(d, open));
  };
  // reconcile after the change event, never inside it, and once for a burst of changes
  let queued = false;
  const reconcileSoon = () => {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      reconcile();
    }, 0);
  };

  await startLean();
  server.on("change", reconcileSoon);
  const poll = setInterval(reconcile, 10_000);
  reconcile();

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    say("stopping");
    clearInterval(beat);
    clearInterval(poll);
    flush();
    try {
      await lsp?.stop();
      for (const p of projects.values()) p?.stop();
      server.change((d) => {
        d.daemon.heartbeat = 0;
        d.open = {};
      });
      await repo.flush?.();
      await new Promise((r) => setTimeout(r, 1500));
      say("stopped");
    } catch (err) {
      say(`stopping: ${err?.stack ?? err}`);
    }
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return { repo, server };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err?.stack ?? err);
    process.exit(1);
  });
}
