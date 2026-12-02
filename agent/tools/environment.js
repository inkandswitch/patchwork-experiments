/**
 * Environment tools — how the agent learns what Patchwork it is living in.
 *
 * Without these the model is guessing: it does not know which datatypes exist,
 * what a tool is called, or what the page currently looks like. `dom_snapshot`
 * is the one host-tier tool in the built-in set, because a run worker has no
 * document to look at.
 */

import { hostImport } from "../host/import.js"
import { truncate, bytes } from "../documents/format.js"
import { resolvePath, treeNode, treeEntries, treeFiles } from "../documents/tree.js"
import { contentText } from "../documents/values.js"
import { fetcher } from "../net/guard.js"
import { shortDoc, baseName, languageOf } from "../documents/labels.js"

/**
 * The registry, one line per plugin, grouped by type.
 *
 * It used to be pretty-printed JSON with every plugin's import URL: 66 plugins
 * came to 16,000 characters, re-sent on every later turn of the session, and a
 * search for 'pcb|kicad' matched nothing because it was a substring test. One
 * real session spent a dozen calls and much of its budget finding out what was
 * installed.
 */
/** The plugins a listing is of, by registry: `[{ type, plugins }]`, each registry that has any. */
export function matchingPlugins(registries, { type = null, search = null } = {}) {
  let pattern = null
  if (search) {
    try {
      pattern = new RegExp(search, "i")
    } catch {
      pattern = new RegExp(String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
    }
  }
  const sections = []
  for (const [registryType, registry] of registries) {
    if (type && registryType !== type) continue
    const plugins = registry.all().map((plugin) => {
      const datatypes = Array.isArray(plugin.supportedDatatypes) ? plugin.supportedDatatypes : []
      const label = [plugin.id, plugin.name ?? "", ...datatypes].join(" ")
      const rank = !pattern || pattern.test(label) ? 3 : pattern.test(plugin.description ?? "") ? 2 : pattern.test(registryType) ? 1 : 0
      return { plugin, rank }
    }).filter((entry) => entry.rank).sort((a, b) => b.rank - a.rank).map((entry) => entry.plugin)
    if (plugins.length) sections.push({ type: registryType, plugins })
  }
  return sections
}

function registryListing(registries, { type = null, search = null, urls = false, limit = Infinity } = {}) {
  const sections = matchingPlugins(registries, { type, search })
  const count = sections.reduce((n, section) => n + section.plugins.length, 0)
  if (!count) return { listed: [], text: `0 plugins matched${search ? ` /${search}/` : ""}${type ? ` in ${type}` : ""}.` }
  // Give every matching registry a turn before filling the remaining slots.
  const listed = []
  for (let i = 0; listed.length < Math.min(count, limit); i++) {
    for (const section of sections) {
      const plugin = section.plugins[i]
      if (plugin && listed.length < limit) listed.push({ type: section.type, id: plugin.id })
    }
  }
  const shown = sections.map((section) => {
    const lines = section.plugins.slice(0, listed.filter((entry) => entry.type === section.type).length).map((p) => {
      const datatypes = Array.isArray(p.supportedDatatypes) ? p.supportedDatatypes : []
      const name = p.name && p.name !== p.id ? ` — ${p.name}` : ""
      const views = datatypes.length ? ` (for ${datatypes.join(", ")})` : ""
      const hidden = p.unlisted ? " [unlisted]" : ""
      return `  ${p.id}${name}${views}${hidden}${urls && p.importUrl ? `  ${p.importUrl}` : ""}`
    })
    if (!lines.length) return null
    return `${section.type} (${lines.length})\n${lines.join("\n")}`
  }).filter(Boolean)
  if (count > limit) shown.push("Showing the first " + limit + ". Narrow with type or search.")
  return { listed, text: `${count} plugin${count === 1 ? "" : "s"}${search ? ` matching /${search}/` : ""}:\n\n${shown.join("\n\n")}` }
}

export function listRegistries(registries, options) {
  return registryListing(registries, options).text
}

export const registryList = {
  id: "registry_list",
  upfront: true,
  discoversActions: true,
  present: { verb: "installed", detail: (i) => i.search || i.type || null },
  name: "List installed plugins",
  description: "Find installed capabilities by task or exact ID. Search for an action such as checking evidence, opening a view, writing files or starting a workflow. Matching actions become callable on the next request. Use search for a subject to find native datatypes, providers and related tools across registries.",
  // Action lookup uses the burst's own toolset. Browsing site plugins uses the page registry.
  where: "worker",
  whereFor: (input) => input?.query ? "worker" : "host",
  risk: "read",
  input_schema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Describe an action or give its ID to get matching callable tools." },
      type: {
        type: "string",
        description: "Restrict to one registry, e.g. 'patchwork:tool' or 'patchwork:datatype'. Omit for all.",
      },
      search: {
        type: "string",
        description: "Case-insensitive regex over names, descriptions, registry type and supported datatypes — 'pcb|kicad|circuit' finds any of them in one call.",
      },
      urls: { type: "boolean", description: "Also give each plugin's import URL. Rarely needed: plugin_source takes the id." },
    },
  },
  async execute(input, ctx = {}) {
    if (input.query) {
      const actions = ctx.findActions?.(input.query) ?? []
      return {
        text: actions.length ? actions.map(({ id, name }) => id + " — " + name).join("\n") : "No matching actions. Try a shorter query.",
        facts: { offeredTools: actions.map(({ id }) => id) },
      }
    }
    const { getAllRegistries } = await hostImport("plugins")
    const { text, listed } = registryListing(getAllRegistries(), { ...input, limit: 30 })
    const offeredTools = listed.filter((p) => p.type === "agent:tool" && ctx.hasTool?.(p.id)).map((p) => p.id)
    return { text, facts: { listed, ...(offeredTools.length ? { offeredTools } : {}) } }
  },
  summarize(input, output) {
    if (input?.query) return "Matching actions for " + input.query
    const match = String(output ?? "").match(/^(\d+) plugins?/)
    return `registry · ${match ? match[1] : "0"} plugins`
  },
}

/**
 * The package document an import URL names, or null for one hosted anywhere
 * else. A package served by the page is named either `automerge:<id>` or by
 * the service worker's spelling of it, `<origin>/automerge%3A<id>/<file>`;
 * both are read from the document, never fetched, because a fetch of the page's
 * origin is how a document would be read past every check.
 */
/** The origin of a URL as the guard compares it: no trailing dot on the host. */
function originOfUrl(url) {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.hostname.replace(/\.+$/, "")}${parsed.port ? `:${parsed.port}` : ""}`.toLowerCase()
  } catch {
    return null
  }
}

export function packageDocOf(importUrl) {
  const bare = (url) => url.split("#")[0].split("?")[0]
  const raw = String(importUrl ?? "")
  if (raw.startsWith("automerge:")) return bare(raw)
  try {
    const first = decodeURIComponent(new URL(raw).pathname.split("/")[1] ?? "")
    return first.startsWith("automerge:") ? bare(first) : null
  } catch {
    return null
  }
}

export const pluginSource = {
  id: "plugin_source",
  present: { verb: "source", detail: (i) => (i.file ? `${i.id}/${baseName(i.file)}` : i.id ?? null), format: (i) => languageOf(i.file) },
  name: "Read plugin source",
  description:
    "Read the source of an installed plugin, by plugin id. This is how you learn how an existing tool works before writing one like it. Automerge-hosted packages are read from their folder document; http-hosted ones are fetched.",
  // Host tier: it resolves the plugin through the page's registry.
  where: "host",
  risk: "read",
  input_schema: {
    type: "object",
    required: ["id"],
    properties: {
      id: { type: "string", description: "Plugin id, e.g. 'chitterchatter'." },
      type: { type: "string", description: "Registry to look in. Default 'patchwork:tool'." },
      file: { type: "string", description: "File within the package. Defaults to the entry point." },
      list: { type: "boolean", description: "List the package's files instead of reading one." },
    },
  },
  async execute(input, ctx) {
    const { getRegistry } = await hostImport("plugins")
    const registry = getRegistry(input.type ?? "patchwork:tool")
    const plugin = registry.all().find((p) => p.id === input.id)
    if (!plugin) throw new Error(`No plugin '${input.id}' in ${input.type ?? "patchwork:tool"}.`)

    const importUrl = plugin.importUrl
    if (!importUrl) throw new Error(`Plugin '${input.id}' has no importUrl; its source is not reachable.`)
    // Whose source this is, for code that goes by the plugin (knowledge/guides.js).
    const facts = { plugins: [{ type: input.type ?? "patchwork:tool", id: input.id }] }

    const bare = packageDocOf(importUrl)
    if (bare) {
      const root = await ctx.repo.find(bare)
      const tree = treeNode(root)
      if (!tree) throw new Error(`${bare} is not a package folder.`)

      if (input.list || !input.file) {
        // Every file, by path: a directory document keeps its whole tree in
        // one document, so the top level alone would hide src/ entirely.
        const names = (await treeFiles(ctx.repo, tree)).files.map(({ path }) => path)
        if (input.list) return { text: `${input.id} (${bare})\n${names.join("\n")}`, facts }
        // Default to the entry point named by package.json.
        let main = "index.js"
        const pkgEntry = treeEntries(tree).find((d) => d.name === "package.json")
        if (pkgEntry) {
          const pkgDoc = (await ctx.repo.find(pkgEntry.url)).doc()
          try {
            main = JSON.parse(contentText(pkgDoc.content)).main ?? main
          } catch {
            /* fall back to index.js */
          }
        }
        input = { ...input, file: main.replace(/^\.\//, "") }
      }

      let node
      try {
        node = (await resolvePath(ctx.repo, bare, input.file)).doc
      } catch {
        throw new Error(`'${input.file}' not in package. Use list:true to see the files.`)
      }
      const text = contentText(node?.content)
      return { text: `${input.id}/${input.file} · ${bytes(text.length)}\n${truncate(text, 20000)}`, facts }
    }

    // An http-hosted package is fetched like anything else, through the guard,
    // and only from where the package lives: an absolute `file` would
    // otherwise replace the package's address with any the model chose.
    const url = input.file ? new URL(input.file, importUrl).href : importUrl
    if (new URL(url).origin !== new URL(importUrl).origin) throw new Error(`'${input.file}' is not in the package at ${importUrl}.`)
    // A plugin the page serves itself is read with the page's own fetch: every
    // other fetch denies this origin (and localhost, where development runs).
    const own = ctx.pageFetch?.origin
    const response = own && originOfUrl(url) === own ? await ctx.pageFetch(url) : await fetcher(ctx)(url)
    if (!response.ok) throw new Error(`Fetching ${url} returned ${response.status}.`)
    const text = await response.text()
    return { text: `${url} · ${bytes(text.length)}\n${truncate(text, 20000)}`, facts }
  },
  summarize(input, output) {
    const first = String(output ?? "").split("\n")[0] ?? ""
    return `read source ${input?.id} · ${first.split("·")[1]?.trim() ?? ""}`
  },
}

/** How long dom_snapshot waits for what it was asked to look at. */
export const SNAPSHOT_WAIT_MS = 3000

/**
 * The view showing a document: a `<patchwork-view>` whose document is `url`
 * (heads ignored), preferring one that is on screen.
 */
export function viewShowing(root, url) {
  const bare = String(url).split("#")[0]
  const views = [...root.querySelectorAll("patchwork-view")].filter((view) => {
    const shown = String(view.docUrl ?? view.getAttribute("doc-url") ?? "").split("#")[0]
    return shown === bare
  })
  return views.find((view) => view.getClientRects?.().length) ?? views[0] ?? null
}

export const domSnapshot = {
  id: "dom_snapshot",
  present: { verb: "look", detail: (i) => i.selector ?? "the page" },
  name: "Look at the page",
  description:
    "Snapshot the live DOM of the Patchwork view the user is looking at. Use it to see what is actually rendered — what a tool drew, whether an element exists, what classes it has. Requires an open tab.",
  where: "host",
  risk: "read",
  input_schema: {
    type: "object",
    properties: {
      selector: { type: "string", description: "CSS selector to snapshot. Defaults to the whole document area." },
      url: {
        type: "string",
        description: "A document's URL: look only inside the view showing it — the one view_open just opened, say — rather than the first match anywhere on the page.",
      },
      waitMs: {
        type: "number",
        description: `How long to wait for the view and selector to appear. Default ${SNAPSHOT_WAIT_MS}: a view opened a moment ago may not have rendered yet.`,
      },
      maxChars: { type: "number", description: "Default 8000." },
      text: { type: "boolean", description: "Return visible text instead of markup." },
    },
  },
  async execute(input, ctx) {
    const root = ctx.element?.ownerDocument ?? globalThis.document
    if (!root) throw new Error("No document available — this needs to run in a tab.")

    // Looked for until it appears, briefly: straight after view_open the view
    // has not rendered, and "nothing matches" sent the agent off to record
    // that dom_snapshot cannot see `.openscad-status` — which it can, a moment
    // later.
    const find = () => {
      const scope = input.url ? viewShowing(root, input.url) : root
      if (!scope) return null
      if (input.selector) return scope.querySelector(input.selector)
      return input.url ? scope : root.querySelector("patchwork-view") ?? root.body
    }
    const deadline = Date.now() + Math.max(0, input.waitMs ?? SNAPSHOT_WAIT_MS)
    let target = find()
    while (!target && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      target = find()
    }

    if (!target) {
      if (input.url && !viewShowing(root, input.url)) throw new Error(`${input.url} is not open on the page. Open it with view_open first.`)
      throw new Error(`Nothing matches ${input.selector}${input.url ? ` in the view of ${input.url}` : ""}.`)
    }

    const raw = input.text ? (target.innerText ?? target.textContent ?? "") : target.outerHTML
    return truncate(raw, input.maxChars ?? 8000)
  },
  summarize(input, output) {
    return `looked at ${input?.selector ?? "the page"} · ${bytes(String(output ?? "").length)}`
  },
}

export const viewOpen = {
  id: "view_open",
  present: { verb: "open", detail: (i, subject) => shortDoc(i.url, subject) },
  name: "Open a document for the user",
  description:
    "Navigate the user's Patchwork to a document, optionally in a particular tool. Use it when you have made or found something they should look at — handing over a URL in prose is worse than just showing them.",
  where: "host",
  // It changes and reads nothing: it asks Patchwork to show a document, in a
  // tool that is already installed. Asking first only held up the work — an
  // orchestrator waited most of an hour on it, unseen.
  risk: "read",
  input_schema: {
    type: "object",
    required: ["url"],
    properties: {
      url: { type: "string", description: "automerge: URL of the document to open." },
      toolId: { type: "string", description: "Which tool to open it in. Defaults to the usual one for its datatype." },
    },
  },
  async execute(input, ctx) {
    const element = ctx.element ?? globalThis.document?.body
    if (!element) throw new Error("view_open needs a page.")
    if (!String(input.url ?? "").startsWith("automerge:")) throw new Error("Pass an automerge: URL.")

    element.dispatchEvent(
      new CustomEvent("patchwork:open-document", {
        detail: { url: input.url, toolId: input.toolId ?? undefined },
        bubbles: true,
        composed: true,
      })
    )
    return `Opened ${input.url}${input.toolId ? ` in ${input.toolId}` : ""} for the user.`
  },
  summarize(input) {
    return `opened ${String(input?.url ?? "").replace(/^automerge:/, "").slice(0, 10)}…`
  },
}

export default [registryList, pluginSource, domSnapshot, viewOpen]
