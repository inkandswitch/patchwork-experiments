// What a person (the tools) and an agent (src/agent-tools.js) both do to a
// Lean file or a Lean project: give it a server, make its check doc, ask the
// server to check it. One code path, so the two can't drift apart.

import { linksOf, setServer, setCheck, setProject, newCheck, newProject, subscribe, subscribeProject, requestRebuild, projectSubscriptions, idOf, isUrl, bare, SERVER_TYPE, CHECK_TYPE, PROJECT_TYPE } from "./protocol.js";

const within = (ms, p, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what} didn't arrive within ${ms / 1000} s`)), ms))]);
const create = (repo, value) => (repo.create2 ? repo.create2(value) : repo.create(value));

/** The file's check doc, made (and linked from the file) if it has none. */
export async function ensureCheck(repo, handle) {
  const { check } = linksOf(handle.doc());
  if (check) return within(30_000, repo.find(check), "The check document");
  const title = `Lean check of ${handle.doc()?.name ?? "a file"}`;
  const ch = await create(repo, newCheck(handle.url, title));
  handle.change((d) => setCheck(d, ch.url));
  return ch;
}

/** Find a lean-server doc, or say plainly why that link isn't one. */
export async function findServer(repo, url) {
  if (!isUrl(url)) throw new Error("That isn't a Patchwork link: a Lean server's link starts with automerge:");
  const h = await within(30_000, repo.find(bare(url)), "The Lean server's inbox");
  const type = h.doc()?.["@patchwork"]?.type;
  if (type !== SERVER_TYPE) throw new Error(`That link is a ${type ?? "document"}, not a Lean server's inbox`);
  return h;
}

/**
 * Have `serverUrl`'s daemon check this file from now on (or the server it
 * already has, when `serverUrl` is omitted). `project`: the folder of the
 * Lean project the file is part of, so it is checked with that project's
 * Lean and modules. Idempotent. Returns the check handle, or null when the
 * file has no server.
 */
export async function askToCheck(repo, handle, { serverUrl, project, by } = {}) {
  if (serverUrl !== undefined && bare(serverUrl) !== linksOf(handle.doc()).server) {
    const s = await findServer(repo, serverUrl); // check before writing
    handle.change((d) => setServer(d, s.url));
  }
  if (project && bare(project) !== linksOf(handle.doc()).project) handle.change((d) => setProject(d, project));
  const { server, project: proj } = linksOf(handle.doc());
  if (!server) return null;
  const check = await ensureCheck(repo, handle);
  if (check.doc()?.["@patchwork"]?.type !== CHECK_TYPE) throw new Error("This file's check link points at something that isn't a Lean check");
  const s = await findServer(repo, server);
  s.change((d) => subscribe(d, { file: handle.url, check: check.url, project: proj, by, now: Date.now() }));
  return check;
}

// ---------------------------------------------------------------- projects

/** The folder's project check doc, made (and linked from the folder) if it has none. */
export async function ensureProject(repo, folder) {
  const { check } = linksOf(folder.doc());
  if (check) return within(30_000, repo.find(check), "The project's check document");
  const title = `Lean project ${folder.doc()?.title ?? ""}`.trim();
  const p = await create(repo, newProject(folder.url, title));
  folder.change((d) => setCheck(d, p.url));
  return p;
}

/** Have a server build this folder as a Lean project (and keep it built). Returns the project check. */
export async function askToBuild(repo, folder, { serverUrl, by } = {}) {
  if (serverUrl !== undefined && bare(serverUrl) !== linksOf(folder.doc()).server) {
    const s = await findServer(repo, serverUrl);
    folder.change((d) => setServer(d, s.url));
  }
  const { server } = linksOf(folder.doc());
  if (!server) return null;
  const project = await ensureProject(repo, folder);
  if (project.doc()?.["@patchwork"]?.type !== PROJECT_TYPE) throw new Error("This folder's check link points at something that isn't a Lean project");
  const s = await findServer(repo, server);
  s.change((d) => subscribeProject(d, { folder: folder.url, check: project.url, by, now: Date.now() }));
  return project;
}

export async function rebuild(repo, folder) {
  const { server } = linksOf(folder.doc());
  if (!server) throw new Error("This project has no Lean server");
  const s = await findServer(repo, server);
  s.change((d) => requestRebuild(d, folder.url, Date.now()));
}

/**
 * Which project (on this server) has this file in its folder: { folder,
 * check, path } or null. Read only: a file doesn't know its folder, but a
 * project's check lists every file in it.
 */
export async function projectOf(repo, serverUrl, fileUrl) {
  const s = await findServer(repo, serverUrl);
  const id = idOf(fileUrl);
  for (const p of projectSubscriptions(s.doc())) {
    const ch = await within(30_000, repo.find(p.check), "A project's check").catch(() => null);
    const path = ch?.doc()?.files?.[id];
    if (path) return { folder: p.folder, check: p.check, path };
  }
  return null;
}
