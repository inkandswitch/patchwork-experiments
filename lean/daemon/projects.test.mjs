import { describe, it, expect } from "vitest";
import { BuildLog } from "./build-log.mjs";
import { safePath, TOOLCHAIN } from "./projects.mjs";

describe("reading lake build", () => {
  // lines as Lake 4.35 prints them (from a real build's log)
  const LINES = [
    "✔ [1/5] Built Cache.Cli (228ms)",
    "⚠ [2882/2884] Built Plank.Convex.AffineBoundaryWindows (1.2s)",
    "warning: Plank/Convex/AffineBoundaryWindows.lean:5:0: 'Mathlib.Data.Real.Basic' has been deprecated: please replace this import by",
    "",
    "import Mathlib.Basic.Real.Basic",
    "ℹ [2883/2884] Replayed Plank.Proofs.AffineWidth",
    "info: Plank/Proofs/AffineWidth.lean:76:0: 'Plank.Body.width_neg' depends on axioms: [propext, Classical.choice, Quot.sound]",
    "✖ [2884/2884] Building Plank.Bad (0.3s)",
    "error: Plank/Bad.lean:3:4: unsolved goals",
    "⊢ False",
    "error: build failed",
  ];
  it("knows each module's outcome, its messages, and the progress", () => {
    const log = new BuildLog();
    for (const l of LINES) log.line(l);
    const s = log.summary();
    expect(s.progress).toEqual({ done: 2884, total: 2884 });
    expect(s.counts).toEqual({ built: 2, warnings: 1, failed: 1 });
    expect(s.modules["Cache.Cli"]).toEqual({ status: "built" });
    expect(s.modules["Plank.Convex.AffineBoundaryWindows"].messages[0]).toMatchObject({ severity: "warning", file: "Plank/Convex/AffineBoundaryWindows.lean", line: 5, column: 0 });
    // continuation lines belong to the message above them; blank ones are dropped
    expect(s.modules["Plank.Convex.AffineBoundaryWindows"].messages[0].text).toMatch(/replace this import by\nimport Mathlib.Basic.Real.Basic$/);
    expect(s.modules["Plank.Bad"]).toMatchObject({ status: "failed", messages: [{ severity: "error", line: 3, text: "unsolved goals\n⊢ False" }] });
    expect(log.finished).toBe("failed");
  });
  it("a module that failed stays failed if Lake mentions it again", () => {
    const log = new BuildLog();
    log.line("✖ [1/2] Building A (1s)");
    log.line("✔ [2/2] Built A (1s)");
    expect(log.modules.A.status).toBe("failed");
  });
  it("ignores colour codes and trace lines", () => {
    const log = new BuildLog();
    log.line("\x1b[32m✔ [1/1] Built A (1s)\x1b[0m");
    log.line("trace: something");
    expect(log.summary().modules).toEqual({ A: { status: "built" } });
  });
});

describe("a project's files on disk", () => {
  it("never escape the workspace or land in Lake's or git's folders", () => {
    expect(safePath("Plank/Core.lean")).toBe("Plank/Core.lean");
    for (const bad of ["../x", "/etc/passwd", "a/../../b", ".lake/packages/x", ".git/config", "a/.pushwork/b", ".home/.cache/x"]) expect(safePath(bad)).toBe(null);
  });
  it("only official Lean releases are installed", () => {
    for (const ok of ["leanprover/lean4:v4.35.0", "leanprover/lean4:v4.36.0-rc2", "leanprover/lean4:nightly-2026-11-30"]) expect(TOOLCHAIN.test(ok)).toBe(true);
    for (const bad of ["leanprover/lean4:stable", "evil/lean4:v4.35.0", "leanprover/lean4:v4.35.0; rm -rf ~", "https://example.org/lean"]) expect(TOOLCHAIN.test(bad)).toBe(false);
  });
});
