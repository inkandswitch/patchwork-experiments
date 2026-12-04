// Lean projects: a Patchwork folder with a lakefile at its root, checked as
// the Lake project it is (its own pinned Lean, its own dependencies, its own
// modules importing each other).
//
// For each project the daemon keeps a workspace, ~/.patchwork-lean/projects/<id>:
//
//   1. sync     the folder's text files, written to the workspace, and kept
//               in step as people edit them (nothing else is written there
//               but Lake's own output);
//   2. install  the Lean that `lean-toolchain` pins (elan; official releases only);
//   3. fetch    the pinned dependencies (sandboxed, with network; Mathlib's
//               prebuilt files when the project uses Mathlib);
//   4. build    `lake build` of the default targets (sandboxed, no network),
//               read module by module into the project's check doc;
//
// and, for files people open from the project, a `lake serve` of its own,
// so their messages and goals come from the project's Lean and modules.
// A change to the folder's files rebuilds after a quiet spell.

import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join, dirname, normalize, sep } from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { sandboxed } from "./sandbox.mjs";
import { BuildLog } from "./build-log.mjs";
import { LspClient } from "./lsp.mjs";
import { Sessions } from "./sessions.mjs";
import { textOf, bare } from "../src/protocol.js";

const SKIP = new Set([".lake", ".git", ".pushwork", ".home", "node_modules"]);
export const TOOLCHAIN = /^leanprover\/lean4:(v\d+\.\d+\.\d+(-rc\d+)?|nightly-\d{4}-\d{2}-\d{2})$/;
const within = (ms, p, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: timed out after ${ms / 1000} s`)), ms))]);

/** A path inside the workspace, or null for one that would escape it. */
export function safePath(path) {
  const p = normalize(path);
  if (!p || p.startsWith("..") || p.startsWith(sep) || p.split(sep).some((s) => s === ".." || SKIP.has(s))) return null;
  return p;
}

/** Every file under a folder doc: path → url. Folders are walked; files of other kinds are kept by url. */
export async function walkFolder(repo, folderUrl, prefix = "", out = new Map(), seen = new Set(), onFolder = () => {}) {
  if (seen.has(folderUrl)) return out; // a folder that contains itself
  seen.add(folderUrl);
  const h = await within(60_000, repo.find(folderUrl), `loading the folder ${prefix || "/"}`);
  onFolder(folderUrl, h);
  for (const e of h.doc()?.docs ?? []) {
    if (!e?.name || !e?.url) continue;
    const path = safePath(prefix ? `${prefix}/${e.name}` : e.name);
    if (!path) continue;
    if (e.type === "folder") await walkFolder(repo, bare(e.url), path, out, seen, onFolder);
    else out.set(path, bare(e.url));
  }
  return out;
}

/** Run a command, line by line; resolves with its exit code. */
function run({ command, args, env, cwd, onLine = () => {}, signal }) {
  return new Promise((resolve) => {
    // its own process group, so stopping it stops what it started (lake starts lean, git, curl…)
    const p = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const lines = (stream) => createInterface({ input: stream }).on("line", onLine);
    lines(p.stdout);
    lines(p.stderr);
    const kill = () => {
      try {
        process.kill(-p.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    };
    signal?.addEventListener("abort", kill);
    p.on("error", (err) => {
      onLine(`error: ${err.message}`);
      resolve(-1);
    });
    // "close", not "exit": it comes after the last of the output has been read
    p.on("close", (code) => {
      signal?.removeEventListener("abort", kill);
      resolve(code ?? -1);
    });
  });
}

/** An error worth trying again later (a download that didn't finish), with the tool's last lines. */
function retry(what, lines) {
  return Object.assign(new Error(`${what}${lines.length ? `:\n${lines.join("\n")}` : ""}`), { retry: true });
}

export class Project {
  constructor({ repo, id, folder, check, stateDir, toolchainDir, sandbox, say, stamp, maxOpen = 2 }) {
    Object.assign(this, { repo, id, folder, check, toolchainDir, sandbox, stamp, maxOpen });
    this.say = (m) => say(`[${id.slice(0, 8)}] ${m}`);
    this.workspace = join(stateDir, "projects", id);
    mkdirSync(this.workspace, { recursive: true });
    this.lake = join(toolchainDir, "bin", "lake");
    this.files = new Map(); // path → { url, handle, off }
    this.folders = new Map(); // folder url → off
    this.byId = new Map(); // file doc id → path
    this.dirty = true;
    this.running = null;
    this.timer = null;
    this.lsp = null;
    this.sessions = null;
    this.stopped = false;
    this.abort = new AbortController();
  }

  write(patch) {
    if (this.stopped) return;
    const now = Date.now();
    this.check.change((d) => {
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete d[k];
        else d[k] = v;
      }
      d.daemon = this.stamp;
      d.at = now;
    });
  }

  // ---------------------------------------------------------------- 1. sync
  async sync() {
    // folders are watched too: a file added, renamed or removed in Patchwork reaches the workspace
    const folders = new Set();
    const paths = await walkFolder(this.repo, this.folder, "", new Map(), new Set(), (url, h) => {
      folders.add(url);
      if (this.folders.has(url)) return;
      // only a change to what the folder holds (names, files) is a change to the project
      const entries = () => JSON.stringify((h.doc()?.docs ?? []).map((e) => [e?.name, e?.url, e?.type]));
      let seen = entries();
      const on = () => {
        const now = entries();
        if (now === seen) return;
        seen = now;
        this.changed();
      };
      h.on("change", on);
      this.folders.set(url, () => h.off("change", on));
    });
    for (const [url, off] of this.folders) if (!folders.has(url)) {
      off();
      this.folders.delete(url);
    }
    const manifest = join(this.workspace, ".patchwork-files.json");
    const before = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")) : [];
    for (const p of before) if (!paths.has(p)) rmSync(join(this.workspace, p), { force: true }); // gone from the folder
    for (const [path, { url, off }] of this.files) if (paths.get(path) !== url) {
      off();
      this.files.delete(path);
    }
    this.byId.clear();
    const hash = createHash("sha256");
    for (const [path, url] of [...paths].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      this.byId.set(url.replace(/^automerge:/, ""), path);
      let entry = this.files.get(path);
      if (!entry) {
        const handle = await within(60_000, this.repo.find(url), `loading ${path}`);
        // a change event isn't always an edit (sync, a tool's link): build again only if the bytes moved
        const onChange = () => {
          if (this.#writeFile(path, handle).changed) this.changed();
        };
        handle.on("change", onChange);
        entry = { url, handle, off: () => handle.off("change", onChange) };
        this.files.set(path, entry);
      }
      const { bytes } = this.#writeFile(path, entry.handle);
      hash.update(path).update("\0").update(bytes).update("\0");
    }
    writeFileSync(manifest, JSON.stringify([...paths.keys()]));
    this.digest = hash.digest("hex").slice(0, 16);
    this.write({ files: Object.fromEntries([...this.byId].map(([id, path]) => [id, path])), digest: this.digest });
    return paths;
  }

  #writeFile(path, handle) {
    const doc = handle.doc();
    const c = doc?.content;
    const bytes = c instanceof Uint8Array ? Buffer.from(c) : Buffer.from(textOf(doc), "utf8");
    const target = join(this.workspace, path);
    let same = false;
    try {
      same = readFileSync(target).equals(bytes);
    } catch {
      /* not there yet */
    }
    if (!same) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    return { bytes, changed: !same };
  }

  pathOf(fileId) {
    return this.byId.get(fileId.replace(/^automerge:/, "")) ?? null;
  }

  // ---------------------------------------------------------------- the cycle
  /** A file changed: build again after a quiet spell. */
  changed() {
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.go(), 30_000);
  }

  /** Bring the project up to date: sync, install, fetch, build. One at a time. */
  async go({ force = false } = {}) {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    if (!this.dirty && !force) return;
    this.running = this.#cycle().finally(() => {
      this.running = null;
      if (this.again && !this.stopped) {
        this.again = false;
        this.go();
      }
    });
    return this.running;
  }

  async #cycle() {
    this.dirty = false;
    const started = Date.now();
    try {
      this.write({ status: "syncing", startedAt: started, error: undefined, note: undefined });
      const paths = await this.sync();
      if (!paths.has("lakefile.toml") && !paths.has("lakefile.lean")) throw new Error("This folder has no lakefile.toml or lakefile.lean at its top: it isn't a Lake project.");
      if (!paths.has("lean-toolchain")) throw new Error("This folder has no lean-toolchain file: it doesn't say which Lean it needs.");
      const toolchain = readFileSync(join(this.workspace, "lean-toolchain"), "utf8").trim();
      if (!TOOLCHAIN.test(toolchain)) throw new Error(`lean-toolchain says "${toolchain.slice(0, 80)}"; this server installs official Lean releases only (leanprover/lean4:vX.Y.Z).`);
      const deps = this.#deps();
      this.write({ toolchain, deps });

      this.write({ status: "installing" });
      const lines = [];
      const keep = (l) => {
        lines.push(l);
        if (lines.length > 40) lines.shift();
      };
      // elan names the folder leanprover--lean4---v4.35.0; it refuses (exit 1) to install one it has
      const installed = existsSync(join(this.toolchainDir, "toolchains", toolchain.replace("/", "--").replace(":", "---")));
      if (!installed && (await run({ command: join(this.toolchainDir, "bin", "elan"), args: ["toolchain", "install", toolchain], env: process.env, cwd: this.workspace, onLine: keep , signal: this.abort.signal })) !== 0 && !lines.some((l) => /already installed/.test(l)))
        throw retry(`Installing ${toolchain} didn't finish`, lines);

      this.write({ status: "fetching" });
      const fetch = (args) => run({ ...sandboxed({ cmd: this.lake, args, workspace: this.workspace, toolchainDir: this.toolchainDir, mode: "fetch", sandbox: this.sandbox }), cwd: this.workspace, onLine: keep , signal: this.abort.signal });
      if ((await fetch(["env", "true"])) !== 0) throw retry("Fetching the dependencies didn't finish", lines);
      if (deps.mathlib) {
        if ((await fetch(["exe", "cache", "get"])) !== 0) throw retry("Fetching Mathlib's prebuilt files didn't finish", lines);
        await fetch(["exe", "cache", "clean!"]); // the downloaded archives, now unpacked
      }

      this.write({ status: "building", progress: { done: 0, total: 0 } });
      const log = new BuildLog();
      let last = 0;
      const flush = () => this.write({ ...log.summary() });
      const code = await run({
        ...sandboxed({ cmd: this.lake, args: ["build"], workspace: this.workspace, toolchainDir: this.toolchainDir, mode: "build", sandbox: this.sandbox }),
        cwd: this.workspace,
        signal: this.abort.signal,
        onLine: (l) => {
          if (log.line(l) && Date.now() - last > 3000) {
            last = Date.now();
            flush();
          }
        },
      });
      flush();
      const c = log.counts();
      const ok = code === 0 && c.failed === 0;
      this.write({ status: ok ? "done" : "failed", builtDigest: this.digest, finishedAt: Date.now(), ...(ok ? {} : { error: c.failed ? `${c.failed} module${c.failed > 1 ? "s" : ""} failed to build` : `lake build stopped (exit ${code})` }) });
      this.builtDigest = this.digest;
      this.say(`${ok ? "built" : "build failed"}: ${c.built} built, ${c.warnings} with warnings, ${c.failed} failed, in ${Math.round((Date.now() - started) / 1000)} s`);
      this.afterBuild?.();
      // a new build means new modules for open files: Lean's server reloads them on its next edit
      this.retries = 0;
    } catch (err) {
      if (err.retry && !this.stopped) {
        // downloads stop when the network does: an interruption, not a failure; try again, backing off
        const wait = Math.min(15, 2 ** (this.retries = (this.retries ?? 0) + 1)) * 60_000;
        this.say(`${err.message.split("\n")[0]}; trying again in ${wait / 60_000} min`);
        this.write({ status: "waiting", error: undefined, note: `${err.message.split("\n")[0]} (the network?); trying again at ${new Date(Date.now() + wait).toLocaleTimeString()}` });
        clearTimeout(this.timer);
        this.dirty = true;
        this.timer = setTimeout(() => this.go({ force: true }), wait);
        return;
      }
      this.say(`failed: ${err.message.split("\n")[0]}`);
      this.write({ status: "failed", error: String(err.message).slice(0, 4000), finishedAt: Date.now() });
    }
  }

  #deps() {
    try {
      const m = JSON.parse(readFileSync(join(this.workspace, "lake-manifest.json"), "utf8"));
      return Object.fromEntries((m.packages ?? []).map((p) => [p.name, { rev: p.rev, url: p.url ?? null }]));
    } catch {
      return {};
    }
  }

  // ---------------------------------------------------------------- files people open
  /**
   * This project's sessions, with its language server running (started on
   * first use, and again after it stops). Lean's server wants nothing before
   * it has been initialized, so this waits for that.
   */
  async sessionsReady(write) {
    // what checked a project's file: the project's own Lean and Mathlib, not the daemon's
    const p = this.check.doc() ?? {};
    const own = { ...this.stamp, lean: String(p.toolchain ?? "").replace(/^leanprover\/lean4:v?/, "") || null, mathlib: p.deps?.mathlib?.rev?.slice(0, 12) ?? null, project: this.folder };
    this.sessions ??= new Sessions({
      server: () => this.lsp,
      projectDir: this.workspace,
      write: (id, w) => write(id, { ...w, stamp: own }),
      say: this.say,
      maxOpen: this.maxOpen,
      uriOf: (id) => {
        const path = this.pathOf(id);
        return path ? pathToFileURL(join(this.workspace, path)).href : null;
      },
    });
    if (!this.lsp || this.lsp.exited) {
      const { command, args, env } = sandboxed({ cmd: this.lake, args: ["serve"], workspace: this.workspace, toolchainDir: this.toolchainDir, mode: "serve", sandbox: this.sandbox });
      const lsp = new LspClient({ command, args, env, cwd: this.workspace, log: this.say });
      lsp.on("notification", (m, p) => this.sessions.notification(m, p));
      lsp.on("exit", () => {
        if (this.stopped) return;
        this.say("its Lean server stopped; it starts again on the next edit");
        this.sessions.forgetAll();
      });
      this.lsp = lsp;
      this.ready = lsp.initialize(pathToFileURL(this.workspace).href);
    }
    await this.ready;
    return this.sessions;
  }

  stop() {
    this.stopped = true;
    this.abort.abort();
    clearTimeout(this.timer);
    for (const { off } of this.files.values()) off();
    for (const off of this.folders.values()) off();
    this.lsp?.stop();
  }
}
