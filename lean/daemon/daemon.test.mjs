import { describe, it, expect } from "vitest";
import { frame, deframer } from "./lsp.mjs";
import { Sessions } from "./sessions.mjs";
import { profile } from "./sandbox.mjs";

describe("LSP framing", () => {
  it("reads every message back however the bytes are split", () => {
    const msgs = [{ a: 1 }, { b: "→ ℕ ∧" }, { c: [1, 2, 3] }];
    const bytes = Buffer.concat(msgs.map(frame));
    // every split point, one and two cuts: the finite set of ways a pipe can chop it
    for (let i = 0; i <= bytes.length; i++) {
      for (const j of [i, Math.min(bytes.length, i + 7)]) {
        const got = [];
        const feed = deframer((m) => got.push(m));
        feed(bytes.subarray(0, i));
        feed(bytes.subarray(i, j));
        feed(bytes.subarray(j));
        expect(got).toEqual(msgs);
      }
    }
  });
});

/** A stand-in for Lean's server: records what it's sent; answers goal requests. */
function fakeServer() {
  const sent = [];
  return {
    sent,
    exited: false,
    notify: (method, params) => sent.push({ method, params }),
    request: async (method, params) => {
      sent.push({ method, params });
      if (method === "$/lean/plainGoal") return params.position.line === 1 ? { goals: ["⊢ p"] } : null;
      return null;
    },
  };
}

describe("sessions", () => {
  const make = (o = {}) => {
    const lsp = fakeServer();
    const writes = [];
    let t = 0;
    const s = new Sessions({ server: () => lsp, projectDir: "/tmp/p", write: (id, w) => writes.push({ id, ...w }), now: () => ++t, ...o });
    return { s, lsp, writes };
  };

  it("opens a file once, then sends changes, and skips text Lean already has", () => {
    const { s, lsp } = make();
    s.update("A", "x", ["h1"]);
    s.update("A", "x", ["h1"]); // same heads: nothing to send
    s.update("A", "y", ["h2"]);
    expect(lsp.sent.map((m) => m.method)).toEqual(["textDocument/didOpen", "textDocument/didChange"]);
    expect(lsp.sent[1].params.textDocument.version).toBe(2);
  });

  it("answers carry the heads of the version they are about, not the latest", () => {
    const { s, writes } = make();
    s.update("A", "x", ["h1"]);
    s.update("A", "y", ["h2"]);
    const uri = s.uriOf("A");
    s.notification("textDocument/publishDiagnostics", { uri, version: 1, diagnostics: [{ severity: 1, message: "old", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }] });
    const last = writes.at(-1);
    expect(last.heads).toEqual(["h1"]);
    expect(last.messages.map((m) => m.text)).toEqual(["old"]);
    // an answer older than one already seen is dropped
    s.notification("textDocument/publishDiagnostics", { uri, version: 2, diagnostics: [] });
    const n = writes.length;
    s.notification("textDocument/publishDiagnostics", { uri, version: 1, diagnostics: [] });
    expect(writes.length).toBe(n);
  });

  it("reads goals once Lean is done with the current version, and only then says done", async () => {
    const { s, writes } = make();
    s.update("A", "theorem t : p := by\n  exact h", ["h1"]);
    const uri = s.uriOf("A");
    s.notification("$/lean/fileProgress", { textDocument: { uri, version: 1 }, processing: [{ range: { start: { line: 0 }, end: { line: 1 } } }] });
    expect(writes.at(-1).goals).toBeUndefined();
    s.notification("$/lean/fileProgress", { textDocument: { uri, version: 1 }, processing: [] });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(writes.at(-1).goals).toEqual({ 1: ["⊢ p"] });
    expect(writes.at(-1).heads).toEqual(["h1"]);
  });

  it("never has more than maxOpen files open: the least recently edited one closes", () => {
    const { s, lsp } = make({ maxOpen: 2 });
    s.update("A", "a", ["a1"]);
    s.update("B", "b", ["b1"]);
    s.update("A", "a2", ["a2"]); // A is now the more recent
    s.update("C", "c", ["c1"]);
    expect([...s.open.keys()].sort()).toEqual(["A", "C"]);
    expect(lsp.sent.filter((m) => m.method === "textDocument/didClose").map((m) => m.params.textDocument.uri)).toEqual([s.uriOf("B")]);
  });
});

describe("the sandbox", () => {
  it("denies the home folder but the toolchain and project, and all network", () => {
    const p = profile({ home: "/Users/someone", projectDir: "/Users/someone/.patchwork-lean/project", toolchainDir: "/Users/someone/.elan" });
    expect(p).toContain("(deny network*)");
    expect(p).toContain('(deny file-read* (subpath "/Users/someone"))');
    expect(p).toContain('(subpath "/Users/someone/.elan")');
    expect(p).toContain('(allow file-write* (subpath "/Users/someone/.patchwork-lean/project"))');
    expect(p).toContain('(deny file-write* (subpath "/Users/someone/.patchwork-lean/project/.lake/packages"))');
    // the folders on the way to the project are readable as entries only
    expect(p).toContain('(allow file-read-metadata (literal "/Users/someone") (literal "/Users/someone/.patchwork-lean"))');
  });
});
