/**
 * The tools that open a doc of `type`, one group per tool id. Tools made for
 * the type come before tools for anything, then by name. A group lists every
 * package that brings that id, with `opens` (the one opening the doc by id
 * gets) first.
 *
 * @param {Array<{id: string, name?: string, supportedDatatypes?: "*" | string[], unlisted?: boolean, forTitleBar?: boolean}>} tools
 * @param {string} type
 * @param {(id: string) => object | undefined} opens
 */
export function groupTools(tools, type, opens) {
  const groups = new Map();
  for (const tool of tools) {
    if (tool.unlisted || tool.forTitleBar) continue;
    let group = groups.get(tool.id);
    if (!group) {
      group = { id: tool.id, name: tool.name || tool.id, copies: [] };
      groups.set(tool.id, group);
    }
    group.copies.push(tool);
  }
  const madeFor = (group) =>
    group.copies.some((tool) => [tool.supportedDatatypes].flat().includes(type));
  for (const group of groups.values()) {
    const winner = opens(group.id);
    group.copies.sort((a, b) => (b === winner) - (a === winner));
    group.name = group.copies[0].name || group.id;
  }
  return [...groups.values()].sort(
    (a, b) => madeFor(b) - madeFor(a) || a.name.localeCompare(b.name)
  );
}

/** A package's name, as its package.json gives it. */
export function packageName(entry) {
  const json = entry.packageJson ?? {};
  return json.title || json.name || entry.key;
}

export const isAutomerge = (url) => url.startsWith("automerge:");

const person = (who) => (typeof who === "string" ? who : who?.name);
const link = (where) => (typeof where === "string" ? where : where?.url);

/**
 * What a person might want to know about a package, as [label, value]
 * pairs, leaving out what it doesn't say.
 */
export function aboutPackage(entry) {
  const json = entry.packageJson ?? {};
  return [
    ["name", json.title && json.name !== json.title ? json.name : undefined],
    ["version", json.version],
    ["description", json.description],
    ["author", person(json.author)],
    ["license", json.license],
    ["homepage", json.homepage ?? link(json.repository)],
    [isAutomerge(entry.importUrl) ? "heads" : "sha-256", short(entry.version)],
    ["added", entry.addedAt ? new Date(entry.addedAt).toLocaleString() : undefined],
    ["url", entry.importUrl],
  ].filter(([, value]) => value);
}

/** A version (heads "a|b", or a sha-256) cut down to something to glance at. */
export function short(version) {
  return version
    .split("|")
    .map((part) => part.slice(0, 8))
    .join(" ");
}

const ADDED_BY = {
  "package-list": "package list",
  "package-url": "package-url",
  suggested: "suggested",
  js: "js",
};

/**
 * Who added a package, once each: `label`, what it added (`entry`, a listed
 * url or a script's), and for a package list, the lists that have it, as
 * `listsWith` says.
 */
export function adders(entry, listsWith = () => []) {
  const seen = new Map();
  for (const added of entry.addedBy) {
    const what = added.by === "package-list" ? added.entry : added.url;
    const key = `${added.by} ${what ?? ""}`;
    if (seen.has(key)) continue;
    seen.set(key, {
      label: ADDED_BY[added.by] ?? added.by,
      entry: what,
      lists: added.by === "package-list" ? listsWith(added.entry) : [],
    });
  }
  return [...seen.values()];
}

/**
 * The versions of a package this browser has seen, newest first, one each:
 * the one in memory and the saved ones.
 */
export function seenVersions(current, saved) {
  const byVersion = new Map();
  for (const entry of [current, ...saved].filter(Boolean)) {
    if (!byVersion.has(entry.version)) byVersion.set(entry.version, entry);
  }
  return [...byVersion.values()].sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
}

/** The url for a package doc at `heads`. */
export function atHeads(key, heads) {
  return `${key}#${heads.join("|")}`;
}

/** The sha-256 of a package.json body, as the package database versions it. */
export async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Whether `entry` is the package `url` names: by its key, root or import url. */
export function isPackage(entry, url) {
  if (!entry || !url) return false;
  const named = [url];
  if (!isAutomerge(url)) {
    try {
      named.push(new URL(url, globalThis.document?.baseURI).href);
    } catch {}
  }
  return [entry.key, entry.base, entry.importUrl].some((at) => at && named.includes(at));
}

/**
 * What a pane shows its doc with, from its `patchwork:selected-view`: the tool
 * `id`, the package entry `pkg` it comes from (when the database has it), the
 * `version` of that package (heads "a|b", or a sha-256), and `how` the pane
 * came to it:
 *   - "by id": no package named, so whichever package wins the id (`opens`)
 *   - "following": an automerge package without heads, at its newest version
 *   - "pinned": an automerge package at the heads its url names
 *   - "from url": an http package
 * With no tool id, it's the package's tool for the doc, or the doc's default.
 *
 * @param {{toolId?: string | null, packageUrl?: string | null} | undefined} view
 * @param {Array<{id: string, package?: object}>} tools that open the doc, best first
 * @param {(id: string) => {package?: object} | undefined} opens
 * @param {string | undefined} fallback the doc's default tool id
 */
export function inUse(view, tools, opens, fallback) {
  if (!view) return undefined;
  const url = view.packageUrl || undefined;
  if (!url) {
    const id = view.toolId || fallback;
    if (!id) return undefined;
    const pkg = opens(id)?.package;
    return { id, pkg, version: pkg?.version, how: "by id" };
  }
  const [key, heads] = isAutomerge(url) ? url.split("#") : [url];
  const fromIt = tools.filter((tool) => isPackage(tool.package, key) || isPackage(tool.package, url));
  const tool = view.toolId ? fromIt.find((t) => t.id === view.toolId) : fromIt[0];
  const id = view.toolId || tool?.id;
  if (!id) return undefined;
  const pkg = tool?.package;
  if (heads) return { id, url, pkg, version: heads, how: "pinned" };
  return { id, url, pkg, version: pkg?.version, how: isAutomerge(url) ? "following" : "from url" };
}
