// Lean runs whatever a file asks it to: `#eval` executes code, and so do a
// project's own tactics and macros when it is built, with the full IO monad
// (files, processes, sockets). A file reaches this daemon from anyone who
// has its link, so Lean runs in a macOS sandbox:
//
//   * nothing under the home folder can be read except the toolchain
//     (~/.elan) and the one workspace Lean is working in, so a file can't
//     read secrets (or another project) and send them back in its messages;
//   * nothing can be written except inside that workspace and the system's
//     temporary folders; while serving files, not even its packages
//     (Mathlib's files stay as fetched and built). Building a project may
//     write its own packages: Lake writes traces there, and builds what a
//     prebuilt cache lacks;
//   * no network, except while fetching a project's pinned dependencies
//     (`lake exe cache get`), and even then writes stay in the workspace.
//
// Lean gets a home folder of its own inside the workspace (Lake runs git,
// which reads ~/.gitconfig) and caches there too (Mathlib's cache tool
// writes to ~/.cache). Single files checked in the daemon's own Mathlib
// project are never written to disk, so one can't read another's text.
//
// `sandbox-exec` is deprecated by Apple but still what macOS itself ships and
// uses; on any other system the daemon refuses to start unless told
// `--no-sandbox` (and says what that means).

import { homedir } from "node:os";
import { realpathSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const q = (path) => JSON.stringify(path); // SBPL strings are double-quoted, backslash-escaped like JSON
const real = (p) => (existsSync(p) ? realpathSync(p) : p);

/**
 * The sandbox profile. `workspace` is the Lake project Lean works in;
 * `network` is for fetching dependencies; `lockPackages` makes the
 * workspace's `.lake/packages` read-only.
 */
export function profile({ home = homedir(), workspace, projectDir, toolchainDir, network = false, lockPackages = true }) {
  const ws = real(workspace ?? projectDir);
  const h = real(home);
  const dirs = [real(toolchainDir), ws];
  // resolving a path reads each folder on the way to it: allow those entries alone, not their contents
  const ancestors = new Set();
  for (const d of dirs) for (let p = dirname(d); p.startsWith(h + "/"); p = dirname(p)) ancestors.add(p);
  const literals = [h, ...ancestors].map((p) => `(literal ${q(p)})`).join(" ");
  return `(version 1)
(allow default)
${network ? "" : "(deny network*)\n"}(deny file-read* (subpath ${q(h)}))
(allow file-read-metadata ${literals})
(allow file-read* (literal ${q(h)}) ${dirs.map((d) => `(subpath ${q(d)})`).join(" ")})
(deny file-write* (subpath ${q(h)}))
(allow file-write* (subpath ${q(ws)}))
${lockPackages ? `(deny file-write* (subpath ${q(ws + "/.lake/packages")}))\n` : ""}`;
}

/** The environment Lean runs with inside a workspace. */
export function sandboxEnv({ workspace, toolchainDir, env = process.env }) {
  const leanHome = join(workspace, ".home");
  mkdirSync(join(leanHome, ".cache"), { recursive: true });
  return { ...env, HOME: leanHome, XDG_CACHE_HOME: join(leanHome, ".cache"), ELAN_HOME: toolchainDir, GIT_CONFIG_NOSYSTEM: "1" };
}

/**
 * How to run `cmd args` in a workspace, sandboxed when we can. `mode`:
 * "serve" (no network, packages read-only), "build" (no network, packages
 * writable) or "fetch" (network, packages writable).
 */
export function sandboxed({ cmd, args = [], workspace, toolchainDir, mode = "serve", sandbox = true, home, env = process.env }) {
  if (!sandbox) return { command: cmd, args, env };
  if (process.platform !== "darwin") throw new Error("the Lean sandbox needs macOS (sandbox-exec); pass --no-sandbox to run Lean unconfined");
  const fetch = mode === "fetch";
  return {
    command: "/usr/bin/sandbox-exec",
    args: ["-p", profile({ home, workspace, toolchainDir, network: fetch, lockPackages: mode === "serve" }), cmd, ...args],
    env: sandboxEnv({ workspace, toolchainDir, env }),
  };
}

/** How to start `lake serve` for a workspace. */
export function serveCommand({ lake, projectDir, toolchainDir, sandbox = true, home, env = process.env }) {
  return sandboxed({ cmd: lake, args: ["serve"], workspace: projectDir, toolchainDir, mode: "serve", sandbox, home, env });
}
