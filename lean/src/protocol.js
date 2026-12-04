// The documents a Lean file, its check and a daemon share, and every write
// either side makes to them. Pure functions over plain objects (an automerge
// doc inside a change() is one), so the tool, the agent tools and the daemon
// run the same code and the tests prove the protocol without a network. The
// shape is fea's and openfoam's (copied: packages never import each other).
//
// Three kinds of document:
//
//   lean / file  the person's text. A `lean` doc is made from the new-document
//                menu; any text `file` doc works too (a .lean file synced by
//                pushwork, say). Both keep the text in `content`. The tool
//                adds `lean: { server, check }`: which daemon checks it, and
//                where the results go.
//   lean-check   what Lean said about one file: the heads it checked, the
//                messages, the goal after each line. Made empty by the tool
//                (only `file` and `title`); the daemon writes the rest.
//   lean-project what Lean made of a project: a Patchwork folder with a
//                lakefile at its top, built as the Lake project it is (its
//                pinned Lean and dependencies). Made empty by the tool
//                (`folder`, `title`); the daemon writes the rest: status,
//                the toolchain, every module's build result, and which
//                file doc is at which path (`files`).
//   lean-server  a daemon's inbox and status. People add `files[id]` (a
//                file to check, with its `project` when it is in one) and
//                `projects[id]` (a folder to build); the daemon writes
//                everything else.
//
// Who writes what never overlaps, so concurrent edits never conflict:
//
//   file     ← people (content, lean.server, lean.check, lean.project)
//   check    ← tool, once: file, title      daemon: everything else
//   project  ← tool, once: folder, title    daemon: everything else
//   server   ← people: files[id], projects[id] (incl. rebuild)   daemon: daemon, open

export const LEAN_TYPE = "lean";
export const CHECK_TYPE = "lean-check";
export const SERVER_TYPE = "lean-server";
export const PROJECT_TYPE = "lean-project";
export const PROTOCOL_VERSION = 1;

/** A daemon is online if it beat within this long. */
export const HEARTBEAT_MS = 20_000;
export const ONLINE_MS = 75_000;

/** Check statuses. `waiting`: nothing checked yet. `checking`: Lean is at it. */
export const STATUSES = Object.freeze(["waiting", "checking", "done", "failed"]);

export const SEVERITIES = Object.freeze(["error", "warning", "information", "hint"]);

export const STARTER = `import Mathlib

/-- Type \\to for →, \\N for ℕ, \\and for ∧: a space after the name turns it into the symbol. -/
example (a b : ℕ) : a + b = b + a := by
  omega

theorem sq_nonneg' (x : ℝ) : 0 ≤ x ^ 2 := by
  positivity

#eval (List.range 10).map (· ^ 2)
`;

/** The id a file's entry goes under in a server's inbox: its document id. */
export const idOf = (url) => String(url).replace(/^automerge:/, "").split("#")[0];

/** Strip heads (`#…`) from an automerge URL. */
export const bare = (url) => String(url).split("#")[0];

export const isUrl = (s) => typeof s === "string" && /^automerge:[1-9A-HJ-NP-Za-km-z]{20,}$/.test(bare(s));

// ---------------------------------------------------------------- the text

/** Text of a lean or file doc, however it is stored. */
export function textOf(doc) {
  const c = doc?.content;
  if (typeof c === "string") return c;
  if (c && typeof c === "object" && typeof c.val === "string") return c.val; // a cloned ImmutableString
  if (c && typeof c.toString === "function" && !(c instanceof Uint8Array)) return String(c);
  if (c instanceof Uint8Array) return new TextDecoder().decode(c);
  return "";
}

/** Can people edit this doc's text as text? (Not bytes, not an ImmutableString.) */
export const editableText = (doc) => typeof doc?.content === "string";

/** Seed a new lean doc (inside a change). */
export function initLean(doc, { title = "Untitled.lean", source = STARTER } = {}) {
  doc.name = title;
  doc.extension = "lean";
  doc.mimeType = "text/x-lean";
  doc.content = source;
}

/** The links a file (or a project's folder) keeps, or nulls. */
export function linksOf(doc) {
  const l = doc?.lean ?? {};
  const url = (v) => (isUrl(v) ? bare(v) : null);
  return { server: url(l.server), check: url(l.check), project: url(l.project) };
}

/** Say which project's folder a file belongs to (inside a change of the file). */
export function setProject(doc, folderUrl) {
  if (!isUrl(folderUrl)) throw new Error(`not an automerge URL: ${folderUrl}`);
  doc.lean ??= {};
  doc.lean.project = bare(folderUrl);
}

/** Set which daemon checks this file (inside a change of the file). Null unsets. */
export function setServer(doc, serverUrl) {
  if (serverUrl !== null && !isUrl(serverUrl)) throw new Error(`not an automerge URL: ${serverUrl}`);
  doc.lean ??= {};
  if (serverUrl === null) delete doc.lean.server;
  else doc.lean.server = bare(serverUrl);
}

/** Point the file at its check doc (inside a change of the file). */
export function setCheck(doc, checkUrl) {
  if (!isUrl(checkUrl)) throw new Error(`not an automerge URL: ${checkUrl}`);
  doc.lean ??= {};
  doc.lean.check = bare(checkUrl);
}

// ---------------------------------------------------------------- the check

/** A new, empty check for a file (a value for repo.create2). */
export function newCheck(fileUrl, title = "Lean check") {
  return { "@patchwork": { type: CHECK_TYPE }, title, file: bare(fileUrl), status: "waiting" };
}

/** Heads as a sorted list (for comparing two sets of heads). */
const norm = (heads) => (Array.isArray(heads) ? [...heads].map(String).sort() : []);
export const sameHeads = (a, b) => {
  const x = norm(a);
  const y = norm(b);
  return x.length > 0 && x.length === y.length && x.every((h, i) => h === y[i]);
};

/**
 * Where a check stands against the file's current heads:
 *   none      nothing checked yet
 *   current   the messages are for exactly this text
 *   stale     they are for an earlier text (positions may have moved)
 */
export function freshness(check, fileHeads) {
  if (!check?.heads?.length) return "none";
  return sameHeads(check.heads, fileHeads) ? "current" : "stale";
}

/** The daemon's write: Lean is checking these heads. */
export function markChecking(check, { heads, daemon, now }) {
  check.status = "checking";
  check.checking = { heads: norm(heads), since: now };
  if (daemon) check.daemon = daemon;
  delete check.error;
}

/**
 * The daemon's write: what Lean said about `heads`. `processing` is the line
 * ranges Lean is still elaborating (empty when it is done); `goals` is only
 * written once it is.
 */
export function writeResult(check, { heads, messages, processing = [], goals, daemon, now }) {
  check.heads = norm(heads);
  check.messages = messages;
  check.processing = processing;
  if (goals !== undefined) check.goals = goals;
  if (daemon) check.daemon = daemon;
  check.status = processing.length ? "checking" : goals !== undefined ? "done" : "checking";
  check.at = now;
  if (!processing.length && goals !== undefined) delete check.checking;
  delete check.error;
}

export function markFailed(check, { error, now }) {
  check.status = "failed";
  check.error = String(error).slice(0, 2000);
  check.at = now;
  delete check.checking;
}

// ---------------------------------------------------------------- messages

const SEVERITY_OF_LSP = { 1: "error", 2: "warning", 3: "information", 4: "hint" };

/**
 * An LSP diagnostic as a check keeps it: plain lines and UTF-16 columns (the
 * same units CodeMirror and JavaScript strings count in). Lean's `fullRange`
 * (the whole term an error is about) wins over `range` (where to underline).
 */
export function messageOf(d) {
  const r = d.fullRange ?? d.range;
  return {
    severity: SEVERITY_OF_LSP[d.severity] ?? "information",
    from: { line: r.start.line, character: r.start.character },
    to: { line: r.end.line, character: r.end.character },
    text: String(d.message ?? ""),
  };
}

/** Line/character → offset in `text`, clamped to the text. */
export function offsetOf(text, { line, character }) {
  let off = 0;
  for (let l = 0; l < line; l++) {
    const nl = text.indexOf("\n", off);
    if (nl < 0) return text.length;
    off = nl + 1;
  }
  const end = text.indexOf("\n", off);
  const lineEnd = end < 0 ? text.length : end;
  return Math.min(off + Math.max(0, character), lineEnd);
}

/** "3:5 error: …" lines, for agents and logs. Lines and columns count from 1. */
export function formatMessages(messages = []) {
  return messages.map((m) => `${m.from.line + 1}:${m.from.character + 1} ${m.severity}: ${m.text}`).join("\n");
}

// ---------------------------------------------------------------- goals

/**
 * The goals at the end of `line` (0-based): a list (empty when the proof is
 * finished there), or null where Lean has no tactic goal (outside a proof).
 */
export function goalsAt(goals, line) {
  const g = goals?.[line] ?? goals?.[String(line)];
  return Array.isArray(g) ? g : null;
}

// ---------------------------------------------------------------- server

/** A new inbox (a value for repo.create2). */
export function newServer({ title, daemon }) {
  return { "@patchwork": { type: SERVER_TYPE }, title, daemon, files: {}, projects: {}, open: {} };
}

/**
 * People's write: ask a server to check a file (idempotent; inside a change
 * of the server). `project`: the folder of the project it belongs to.
 */
export function subscribe(server, { file, check, project, by, now }) {
  server.files ??= {};
  const id = idOf(file);
  const cur = server.files[id];
  const proj = project ? bare(project) : null;
  if (cur && cur.file === bare(file) && cur.check === bare(check) && (cur.project ?? null) === proj) return false;
  server.files[id] = { file: bare(file), check: bare(check), at: now, ...(proj ? { project: proj } : {}), ...(by ? { by } : {}) };
  return true;
}

/** People's write: stop asking. */
export function unsubscribe(server, file) {
  if (server.files) delete server.files[idOf(file)];
}

/**
 * The daemon's write: the files open in Lean now (`{ id: { since } }`),
 * inside a change of the server. Writes only what differs, key by key, so
 * writing what is already there is no change at all, whatever order the
 * keys come in (Automerge keeps a map's keys sorted; the daemon's are in
 * the order files were opened). Returns whether it changed anything.
 */
export function setOpen(server, open) {
  server.open ??= {};
  let changed = false;
  for (const id of Object.keys(server.open)) {
    if (!(id in open)) {
      delete server.open[id];
      changed = true;
    }
  }
  for (const [id, { since }] of Object.entries(open)) {
    if (server.open[id]?.since === since) continue;
    server.open[id] = { since };
    changed = true;
  }
  return changed;
}

/** The files a server is asked to check, valid entries only. */
export function subscriptions(server) {
  return Object.entries(server?.files ?? {})
    .filter(([, e]) => e && isUrl(e.file) && isUrl(e.check))
    .map(([id, e]) => ({ id, file: e.file, check: e.check, project: isUrl(e.project) ? bare(e.project) : null, at: e.at ?? 0, by: e.by ?? null }));
}

// ---------------------------------------------------------------- projects

/** A new, empty project check for a folder (a value for repo.create2). */
export function newProject(folderUrl, title = "Lean project") {
  return { "@patchwork": { type: PROJECT_TYPE }, title, folder: bare(folderUrl), status: "waiting" };
}

/** People's write: ask a server to build a folder as a Lean project (idempotent). */
export function subscribeProject(server, { folder, check, by, now }) {
  server.projects ??= {};
  const id = idOf(folder);
  const cur = server.projects[id];
  if (cur && cur.folder === bare(folder) && cur.check === bare(check)) return false;
  server.projects[id] = { folder: bare(folder), check: bare(check), at: now, ...(by ? { by } : {}) };
  return true;
}

/** People's write: build it again now. */
export function requestRebuild(server, folder, now) {
  const e = server.projects?.[idOf(folder)];
  if (e) e.rebuild = now;
}

export function projectSubscriptions(server) {
  return Object.entries(server?.projects ?? {})
    .filter(([, e]) => e && isUrl(e.folder) && isUrl(e.check))
    .map(([id, e]) => ({ id, folder: bare(e.folder), check: bare(e.check), at: e.at ?? 0, rebuild: e.rebuild ?? 0, by: e.by ?? null }));
}

/** The project statuses, in order; `done` and `failed` are final for the files it had. */
export const PROJECT_STATUSES = Object.freeze(["waiting", "syncing", "installing", "fetching", "building", "done", "failed"]);

export const daemonOnline = (server, now) => !!server?.daemon?.heartbeat && now - server.daemon.heartbeat < ONLINE_MS;
