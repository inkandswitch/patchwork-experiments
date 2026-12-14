// Reading `lake build`'s output, line by line, into what happened to each
// module. Lake prints one line per job:
//
//   ✔ [12/2958] Built Plank.Core (1.2s)
//   ⚠ [13/2958] Built Plank.Plane (0.8s)      then its warnings
//   ✖ [14/2958] Building Plank.Bad (0.3s)     then its errors
//   ℹ [15/2958] Replayed Plank.Old            then its infos (a cached build)
//
// and after a job, its messages: `error: Path/File.lean:3:4: text`, possibly
// over several lines (continuation lines are indented or follow without a
// prefix until the next job line or message).

const JOB = /^(✔|⚠|✖|ℹ)\s+\[(\d+)\/(\d+)\]\s+(\S+)\s+(\S+)(?:\s+\(([\d.]+)(m?s)\))?/;
const MSG = /^(error|warning|info|trace):\s*(?:([^\s:]+\.lean):(\d+):(\d+):\s*)?(.*)$/;
const STATUS = { "✔": "built", "⚠": "warnings", "✖": "failed", "ℹ": "built" };
const MAX_MESSAGES = 20;
const MAX_TEXT = 2000;

export class BuildLog {
  constructor() {
    this.modules = {}; // name → { status, messages: [{severity, file, line, column, text}] }
    this.progress = { done: 0, total: 0 };
    this.current = null; // the job whose messages are being read
    this.message = null; // the message being read (for continuation lines)
    this.finished = null; // "ok" | "failed", from Lake's last line
    this.other = []; // messages that belong to no module (Lake's own)
  }

  /** Read one line of output. Returns true when something worth writing changed. */
  line(raw) {
    const s = raw.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r$/, "");
    const job = JOB.exec(s);
    if (job) {
      const [, mark, n, total, verb, name] = job;
      this.progress = { done: Number(n), total: Number(total) };
      this.message = null;
      // jobs that aren't a module's (fetching, running a tool): keep their failures under their name
      const m = (this.modules[name] ??= { status: STATUS[mark], messages: [], verb });
      m.status = mark === "✖" ? "failed" : m.status === "failed" ? "failed" : STATUS[mark];
      m.verb = verb;
      this.current = m;
      return true;
    }
    if (/^Build completed successfully/.test(s)) {
      this.finished = "ok";
      this.current = null;
      return true;
    }
    if (/^error: build failed/.test(s) || /^Some required targets logged failures/.test(s)) {
      this.finished = "failed";
      this.current = null;
      return true;
    }
    const msg = MSG.exec(s);
    if (msg) {
      const [, severity, file, line, column, text] = msg;
      if (severity === "trace") return false;
      const target = this.current ? this.current.messages : this.other;
      if (target.length >= MAX_MESSAGES) {
        this.message = null;
        return false;
      }
      this.message = { severity: severity === "info" ? "information" : severity, ...(file ? { file, line: Number(line), column: Number(column) } : {}), text };
      target.push(this.message);
      return true;
    }
    if (this.message && s.trim() && this.message.text.length < MAX_TEXT) {
      this.message.text += `\n${s}`;
      return false;
    }
    return false;
  }

  counts() {
    const c = { built: 0, warnings: 0, failed: 0 };
    for (const m of Object.values(this.modules)) c[m.status === "warnings" ? "warnings" : m.status === "failed" ? "failed" : "built"]++;
    return c;
  }

  /** What a project check keeps: every module's status; messages only where there are any. */
  summary() {
    const modules = {};
    for (const [name, m] of Object.entries(this.modules)) modules[name] = m.messages.length ? { status: m.status, messages: m.messages } : { status: m.status };
    return { progress: this.progress, counts: this.counts(), modules, ...(this.other.length ? { messages: this.other.slice(0, MAX_MESSAGES) } : {}) };
  }
}
