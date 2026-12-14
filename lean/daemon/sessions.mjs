// Lean sessions: one open document in Lean's server per file being checked.
//
// A file is opened in the server the first time it needs checking and kept
// open while it is edited, so its imports (Mathlib: minutes to load on a
// busy machine) load once and each edit re-elaborates only the commands
// after it. At most `maxOpen` files are open at once (each is a Lean worker
// process holding its imports); the least recently edited one is closed to
// make room, and any is closed after `idleMs` without an edit. A closed file
// keeps its last results in its check doc.
//
// Lean answers for a document *version*; each version we send is the file's
// text at some automerge heads, so every message written to a check carries
// the heads it is about.

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { messageOf, sameHeads } from "../src/protocol.js";

export const MAX_GOAL_LINES = 3000;

export class Sessions {
  /**
   * @param {object} o
   * @param {() => import("./lsp.mjs").LspClient} o.server  the running server (restarted by the caller)
   * @param {string} o.projectDir  the Lake project the files are checked in
   * @param {(id: string, result: object) => void} o.write  called with what to write to a file's check
   */
  constructor({ server, projectDir, write, say = () => {}, maxOpen = 2, idleMs = 10 * 60_000, now = Date.now, uriOf = null }) {
    this.server = server;
    // files are named inside the project (so Lake gives them its search path) but never written there
    this.dir = join(projectDir, "Patchwork");
    this.write = write;
    this.say = say;
    this.maxOpen = maxOpen;
    this.idleMs = idleMs;
    this.now = now;
    /** id → { uri, version, heads: Map<version, heads>, sent: heads, diags, processing, edited, goalsFor } */
    this.open = new Map();
    this.byUri = new Map();
    // a project's files have paths of their own; single files get a name inside the project
    if (uriOf) this.uriOf = uriOf;
  }

  uriOf(id) {
    return pathToFileURL(join(this.dir, `F${id}.lean`)).href;
  }

  /** The file's text at `heads`: send it to Lean unless that is what Lean already has. */
  update(id, text, heads) {
    let s = this.open.get(id);
    if (s && sameHeads(s.sent, heads)) return;
    const lsp = this.server();
    if (!s) {
      const uri = this.uriOf(id);
      if (!uri) {
        this.write(id, { failed: "This file isn't in its project's folder any more." });
        return;
      }
      this.#makeRoom();
      s = { id, uri, version: 1, heads: new Map([[1, heads]]), sent: heads, diags: { version: 0, list: [] }, processing: [], edited: this.now(), goalsFor: 0, goals: { version: 0, map: null }, text };
      this.open.set(id, s);
      this.byUri.set(uri, s);
      lsp.notify("textDocument/didOpen", { textDocument: { uri, languageId: "lean4", version: 1, text } });
      this.say(`opened ${id} (${this.open.size} open)`);
    } else {
      s.version += 1;
      s.heads.set(s.version, heads);
      // versions Lean will never answer for again
      for (const v of s.heads.keys()) if (v < s.version - 8) s.heads.delete(v);
      s.sent = heads;
      s.text = text;
      s.edited = this.now();
      lsp.notify("textDocument/didChange", { textDocument: { uri: s.uri, version: s.version }, contentChanges: [{ text }] });
    }
    this.write(id, { checking: heads });
  }

  #makeRoom() {
    while (this.open.size >= this.maxOpen) {
      const oldest = [...this.open.values()].sort((a, b) => a.edited - b.edited)[0];
      this.close(oldest.id, "to make room");
    }
  }

  close(id, why = "") {
    const s = this.open.get(id);
    if (!s) return;
    this.open.delete(id);
    this.byUri.delete(s.uri);
    try {
      this.server().notify("textDocument/didClose", { textDocument: { uri: s.uri } });
    } catch {
      /* the server is gone: nothing to close */
    }
    this.say(`closed ${id}${why ? ` ${why}` : ""} (${this.open.size} open)`);
  }

  /** Close files nobody has edited for a while. */
  sweep() {
    for (const s of [...this.open.values()]) if (this.now() - s.edited > this.idleMs && !s.processing.length) this.close(s.id, "after a quiet spell");
  }

  /** The server stopped: every open file has to be opened again. */
  forgetAll() {
    this.open.clear();
    this.byUri.clear();
  }

  /** What Lean says, as it says it. */
  notification(method, params) {
    if (method === "textDocument/publishDiagnostics") {
      const s = this.byUri.get(params.uri);
      if (!s) return;
      const v = params.version ?? s.version;
      if (v < s.diags.version) return;
      s.diags = { version: v, list: (params.diagnostics ?? []).map(messageOf) };
      this.#report(s, v);
    } else if (method === "$/lean/fileProgress") {
      const s = this.byUri.get(params.textDocument?.uri);
      if (!s) return;
      const v = params.textDocument.version ?? s.version;
      if (v !== s.version) return;
      s.processing = (params.processing ?? []).map((p) => ({ from: p.range.start.line, to: p.range.end.line }));
      if (!s.processing.length) this.#finished(s, v);
      else this.#report(s, v);
    }
  }

  #report(s, version) {
    const heads = s.heads.get(version);
    if (!heads) return;
    const done = s.goals.version === version;
    this.write(s.id, { heads, messages: s.diags.version === version ? s.diags.list : [], processing: s.version === version ? s.processing : [], ...(done ? { goals: s.goals.map } : {}) });
  }

  /** Lean is done with `version`: read the goal after every line, then say it's done. */
  async #finished(s, version) {
    if (s.goalsFor === version) return;
    s.goalsFor = version;
    const lines = s.text.split("\n");
    const goals = {};
    const lsp = this.server();
    const n = Math.min(lines.length, MAX_GOAL_LINES);
    const BATCH = 64;
    try {
      for (let start = 0; start < n; start += BATCH) {
        if (s.version !== version || !this.open.has(s.id)) return; // edited meanwhile: the next version will do it
        const replies = await Promise.all(
          Array.from({ length: Math.min(BATCH, n - start) }, (_, k) => {
            const line = start + k;
            return lsp
              .request("$/lean/plainGoal", { textDocument: { uri: s.uri }, position: { line, character: lines[line].length } })
              .then((r) => [line, r], () => [line, null]);
          }),
        );
        for (const [line, r] of replies) if (r && Array.isArray(r.goals)) goals[line] = r.goals; // [] is "no goals": the proof is done there
      }
    } catch (err) {
      this.say(`goals for ${s.id}: ${err.message}`);
    }
    if (s.version !== version) return;
    const heads = s.heads.get(version);
    // Lean may publish the final diagnostics just after its last progress note: wait for them
    await lsp.request("textDocument/waitForDiagnostics", { uri: s.uri, version }).catch(() => {});
    if (s.version !== version) return;
    s.goals = { version, map: goals };
    this.write(s.id, { heads, messages: s.diags.version === version ? s.diags.list : [], processing: [], goals });
  }
}
