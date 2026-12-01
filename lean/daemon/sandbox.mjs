// Lean runs whatever a file asks it to: `#eval` executes code, with the full
// IO monad (files, processes, sockets). A file reaches this daemon from
// anyone who has its link, so Lean runs in a macOS sandbox:
//
//   * no network at all;
//   * nothing under the home folder can be read except the toolchain
//     (~/.elan) and the daemon's Lake project (Mathlib's files), so a file
//     can't read secrets and send them back in its messages;
//   * nothing can be written except inside the Lake project (not its
//     packages: Mathlib's files stay as built) and the system's temporary
//     folders.
//
// Files being checked are never written to disk, so one file can't read
// another's text.
//
// `sandbox-exec` is deprecated by Apple but still what macOS itself ships and
// uses; on any other system the daemon refuses to start unless told
// `--no-sandbox` (and says what that means).

import { homedir } from "node:os";
import { realpathSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const q = (path) => JSON.stringify(path); // SBPL strings are double-quoted, backslash-escaped like JSON

/** The sandbox profile for Lean's server. */
export function profile({ home = homedir(), projectDir, toolchainDir }) {
  const real = (p) => (existsSync(p) ? realpathSync(p) : p);
  const h = real(home);
  const dirs = [real(toolchainDir), real(projectDir)];
  // resolving a path reads each folder on the way to it: allow those entries alone, not their contents
  const ancestors = new Set();
  for (const d of dirs) for (let p = dirname(d); p.startsWith(h + "/"); p = dirname(p)) ancestors.add(p);
  const literals = [h, ...ancestors].map((p) => `(literal ${q(p)})`).join(" ");
  return `(version 1)
(allow default)
(deny network*)
(deny file-read* (subpath ${q(h)}))
(allow file-read-metadata ${literals})
(allow file-read* (literal ${q(h)}) ${dirs.map((d) => `(subpath ${q(d)})`).join(" ")})
(deny file-write* (subpath ${q(h)}))
(allow file-write* (subpath ${q(real(projectDir))}))
(deny file-write* (subpath ${q(real(projectDir) + "/.lake/packages")}))
`;
}

/**
 * How to start `lake serve`, sandboxed when we can. Sandboxed, Lean gets a
 * home folder of its own inside the project (Lake runs git, which reads
 * ~/.gitconfig) and is told where the toolchain is.
 */
export function serveCommand({ lake, projectDir, toolchainDir, sandbox = true, home, env = process.env }) {
  if (!sandbox) return { command: lake, args: ["serve"], env };
  if (process.platform !== "darwin") throw new Error("the Lean sandbox needs macOS (sandbox-exec); pass --no-sandbox to run Lean unconfined");
  const leanHome = join(projectDir, ".home");
  mkdirSync(leanHome, { recursive: true });
  return {
    command: "/usr/bin/sandbox-exec",
    args: ["-p", profile({ home, projectDir, toolchainDir }), lake, "serve"],
    env: { ...env, HOME: leanHome, ELAN_HOME: toolchainDir, GIT_CONFIG_NOSYSTEM: "1" },
  };
}
