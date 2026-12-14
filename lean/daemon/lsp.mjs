// A small JSON-RPC client for Lean's language server over stdio: the
// `Content-Length` framing, requests with ids, notifications both ways.
// Lean's server (`lake serve`) runs one worker process per open file and
// re-elaborates only the commands after an edit, so a file keeps its imports
// (Mathlib) loaded between edits.

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";

/** Frame one message. */
export function frame(msg) {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]);
}

/**
 * Split a byte stream into messages. Feed it chunks; it calls `onMessage`
 * with each parsed message, in order, however the chunks fall.
 */
export function deframer(onMessage) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const header = buf.subarray(0, end).toString("ascii");
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) throw new Error(`LSP header without Content-Length: ${header}`);
      const len = Number(m[1]);
      if (buf.length < end + 4 + len) return;
      const body = buf.subarray(end + 4, end + 4 + len).toString("utf8");
      buf = buf.subarray(end + 4 + len);
      onMessage(JSON.parse(body));
    }
  };
}

/**
 * A running language server. Emits "notification" (method, params) and
 * "exit" (code, signal). `request` resolves with the result or rejects with
 * the server's error.
 */
export class LspClient extends EventEmitter {
  constructor({ command, args = [], cwd, env, log = () => {} }) {
    super();
    this.log = log;
    this.nextId = 1;
    this.pending = new Map();
    // its own process group: `lake serve` starts `lean --server`, which starts a worker per file,
    // and stopping the server has to stop all of them
    this.proc = spawn(command, args, { cwd, env: env ?? process.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    this.proc.stdout.on(
      "data",
      deframer((msg) => this.#receive(msg)),
    );
    this.proc.stderr.on("data", (d) => {
      const s = String(d).trim();
      if (s) log(`lean: ${s.slice(0, 400)}`);
    });
    this.proc.on("exit", (code, signal) => {
      this.exited = true;
      for (const { reject } of this.pending.values()) reject(new Error(`Lean's server stopped (${signal ?? code})`));
      this.pending.clear();
      this.emit("exit", code, signal);
    });
    this.proc.on("error", (err) => {
      this.exited = true;
      this.emit("exit", null, String(err.message));
    });
  }

  #receive(msg) {
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined) && msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(Object.assign(new Error(msg.error.message ?? "LSP error"), { code: msg.error.code }));
      else p.resolve(msg.result);
    } else if (msg.method && msg.id !== undefined) {
      // a request from the server (e.g. client/registerCapability): say yes, with nothing
      this.#send({ jsonrpc: "2.0", id: msg.id, result: null });
    } else if (msg.method) {
      this.emit("notification", msg.method, msg.params);
    }
  }

  #send(msg) {
    if (this.exited) throw new Error("Lean's server isn't running");
    this.proc.stdin.write(frame(msg));
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.#send({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  notify(method, params) {
    this.#send({ jsonrpc: "2.0", method, params });
  }

  async initialize(rootUri) {
    const result = await this.request("initialize", {
      processId: process.pid,
      rootUri,
      capabilities: { textDocument: { publishDiagnostics: { relatedInformation: false } } },
      initializationOptions: { hasWidgets: false },
    });
    this.notify("initialized", {});
    return result;
  }

  /** Stop the server and everything it started (its whole process group). */
  async stop() {
    if (!this.exited) {
      try {
        await Promise.race([this.request("shutdown", null), new Promise((r) => setTimeout(r, 3000))]);
        this.notify("exit", null);
      } catch {
        /* already going */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    for (const sig of ["SIGTERM", "SIGKILL"]) {
      try {
        process.kill(-this.proc.pid, sig);
      } catch {
        return; // the group is gone
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
