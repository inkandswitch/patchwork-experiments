// What a person (the tool) and an agent (src/agent-tools.js) both do to a
// Lean file: give it a server, make its check doc, ask the server to check
// it. One code path, so the two can't drift apart.

import { linksOf, setServer, setCheck, newCheck, subscribe, isUrl, bare, SERVER_TYPE, CHECK_TYPE } from "./protocol.js";

const within = (ms, p, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what} didn't arrive within ${ms / 1000} s`)), ms))]);

/** The file's check doc, made (and linked from the file) if it has none. */
export async function ensureCheck(repo, handle) {
  const { check } = linksOf(handle.doc());
  if (check) return within(30_000, repo.find(check), "The check document");
  const title = `Lean check of ${handle.doc()?.name ?? "a file"}`;
  const ch = repo.create2 ? await repo.create2(newCheck(handle.url, title)) : repo.create(newCheck(handle.url, title));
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
 * already has, when `serverUrl` is omitted). Idempotent. Returns the check
 * handle, or null when the file has no server.
 */
export async function askToCheck(repo, handle, { serverUrl, by } = {}) {
  if (serverUrl !== undefined && bare(serverUrl) !== linksOf(handle.doc()).server) {
    const s = await findServer(repo, serverUrl); // check before writing
    handle.change((d) => setServer(d, s.url));
  }
  const { server } = linksOf(handle.doc());
  if (!server) return null;
  const check = await ensureCheck(repo, handle);
  if (check.doc()?.["@patchwork"]?.type !== CHECK_TYPE) throw new Error("This file's check link points at something that isn't a Lean check");
  const s = await findServer(repo, server);
  s.change((d) => subscribe(d, { file: handle.url, check: check.url, by, now: Date.now() }));
  return check;
}
