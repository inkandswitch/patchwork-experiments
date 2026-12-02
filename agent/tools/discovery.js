/**
 * Finding things.
 *
 * Without this the agent can only work on a document someone hands it, which
 * makes "manage my documents" impossible — it cannot answer "the one about the
 * budget" or "all my recipes". The account's root folder is the entry point to
 * everything a person has, and it was simply never wired through.
 *
 * Search walks that tree breadth-first with a visit budget, because a real
 * account is large and an agent that spends its context enumerating folders has
 * not helped anybody.
 */

import { previewJson, truncate } from "../documents/format.js"
import { ROOT_DESCRIPTION } from "./folders.js"
import { isTreeEntry, treeEntries, treeNode } from "../documents/tree.js"
import { decodeIfText, isBytes, textOf, valueAt } from "../documents/values.js"
import { isSensitive } from "../session/grants.js"

const DEFAULT_MAX_VISITS = 300

/**
 * How long a walk may take, all told. Every folder it opens is a document the
 * page loads on its main thread; past this, a search stops and says so rather
 * than freezing the page that asked for it.
 */
export const WALK_BUDGET_MS = 4000

/** At most this many files are read for a content search, and never more text than this. */
export const MAX_CONTENT_FILES = 50
export const MAX_CONTENT_CHARS = 2_000_000

/** Give the page a turn between documents, so a long walk never freezes it. */
const breathe = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The root of everything: `input.root`, else the account's root folder. */
function searchRoot(input, ctx) {
  const root = input?.root ?? ctx.rootFolderUrl ?? ctx.subject
  if (!root) {
    throw new Error(
      "No root folder available. This Patchwork account has no rootFolderUrl, so pass `root` explicitly."
    )
  }
  return root
}

/**
 * Walk a folder tree breadth-first, calling `visit` for each entry.
 * Cycles are possible (a folder can link itself), hence `seen`.
 *
 * Only folders are loaded. The folder listing already says what each entry is,
 * so opening every document just to learn it is not a folder would pull the
 * whole account into memory for a name search. A folder is a folder document
 * or a directory document, and a folder inside a directory is walked in place
 * (documents/tree.js), so each visit is one tree node, loaded or not.
 */
export async function walkTree(
  repo,
  rootUrl,
  visit,
  { maxVisits = DEFAULT_MAX_VISITS, budgetMs = WALK_BUDGET_MS, now = () => Date.now(), canOpen = () => true } = {}
) {
  const seen = new Set([rootUrl])
  const queue = [{ url: rootUrl, node: null, path: "" }]
  let visits = 0
  const until = now() + budgetMs

  while (queue.length && visits < maxVisits && now() < until) {
    const { url, path, ...place } = queue.shift()
    if (visits) await breathe()
    let node = place.node
    if (!node) {
      if (!canOpen(url)) continue
      try {
        node = treeNode(await repo.find(url))
      } catch {
        continue // a link to something we cannot load; skip it rather than fail
      }
    }
    visits++

    if (!node) continue

    for (const entry of treeEntries(node)) {
      const entryPath = path ? `${path}/${entry.name}` : entry.name
      const stop = await visit({ entry, path: entryPath, parentUrl: node.handle.url ?? url })
      if (stop) return { visits, truncated: false }
      if (!isTreeEntry(entry)) continue
      if (entry.node) queue.push({ url: null, node: entry.node, path: entryPath })
      else if (!seen.has(entry.url)) {
        seen.add(entry.url)
        queue.push({ url: entry.url, node: null, path: entryPath })
      }
    }
  }

  return { visits, truncated: queue.length > 0 }
}

export const docSearch = {
  id: "doc_search",
  upfront: true,
  present: { verb: "search docs", detail: (i) => (i.query ? `“${i.query}”` : null) },
  name: "Find documents",
  description:
    "Find documents by name or path. With an explicit root and content:true, also search file text and web snapshots. For native documents specify their type and the path to a text field. Results include a short excerpt and the field and offset for doc_read.",
  where: "worker",
  risk: "read",
  input_schema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Case-insensitive substring or regex to match against document names.",
      },
      content: {
        type: "boolean",
        description: "Search text under the named root, up to 50 documents.",
      },
      path: { type: "array", items: { anyOf: [{ type: "string" }, { type: "integer" }] }, description: "Text field in documents of the specified type, e.g. [\"description\"] or [\"rows\",0,\"title\"]." },
      type: { type: "string", description: "Only return documents of this datatype, e.g. 'folder'." },
      root: { type: "string", description: "Folder to search under. Defaults to the account root." },
      limit: { type: "number", description: "Default 30." },
    },
  },

  async execute(input, ctx) {
    const { matches, coverage } = await searchDocuments(input, ctx)
    if (!matches.length) {
      return `No documents matched${input.query ? ` /${input.query}/` : ""} (${coverage}).`
    }
    return previewJson({ matched: matches.length, coverage, results: matches })
  },

  summarize(input, output) {
    const match = String(output ?? "").match(/"matched":\s*(\d+)/)
    return `searched "${input?.query ?? "all"}" · ${match ? match[1] : "0"} found`
  },
}

export async function searchDocuments(input, ctx, options) {
  // Reading inside documents across a whole account loaded every one of them,
  // sessions and scenes included, on the page's main thread — and froze it.
  if (input.content && !input.root) {
    throw new Error("Give `root`: a content search reads the files under one folder, not your whole account. Find the folder by name first.")
  }
  if (input.path && (!input.type || !Array.isArray(input.path))) throw new Error("Give a datatype and a field path for a native document search.")
  const canOpen = (url) => !isSensitive(url, ctx.sensitiveDocs) && (options?.canOpen?.(url) ?? true)
  const root = searchRoot(input, ctx)
  const limit = Math.max(1, Math.min(100, input.limit ?? 30))
  const matches = []
  let filesRead = 0
  let charsRead = 0
  let contentCapped = false

  let pattern = null
  if (input.query) {
    try {
      pattern = new RegExp(input.query, "i")
    } catch {
      // A query that is not valid regex is almost certainly meant literally.
      pattern = new RegExp(input.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
    }
  }

  const { visits, truncated } = await walkTree(ctx.repo, root, async ({ entry, path }) => {
    ctx.signal?.throwIfAborted()
    if (input.type && entry.type !== input.type) return false

    let matched = !pattern || pattern.test(entry.name) || pattern.test(path)
    let context = null

    const field = input.path ?? (entry.type === "file" ? ["content"] : entry.type === "web-snapshot" ? ["text"] : null)
    let location = {}
    if (!matched && input.content && pattern && field && entry.url && canOpen(entry.url)) {
      if (filesRead >= MAX_CONTENT_FILES || charsRead >= MAX_CONTENT_CHARS) {
        contentCapped = true
      } else {
        try {
          await breathe()
          filesRead++
          const doc = (await ctx.repo.find(entry.url)).doc()
          const value = valueAt(doc, field)
          const room = MAX_CONTENT_CHARS - charsRead
          const raw = isBytes(value) ? decodeIfText(value.subarray(0, room)) : textOf(value)
          const text = (raw ?? "").slice(0, room)
          charsRead += text.length
          if ((raw?.length ?? 0) > room || (isBytes(value) && value.byteLength > room)) contentCapped = true
          const offset = text.search(pattern)
          if (offset >= 0) {
            const start = Math.max(text.lastIndexOf("\n", offset - 1) + 1, offset - 60)
            const end = text.indexOf("\n", offset)
            context = truncate(text.slice(start, end < 0 ? start + 160 : Math.min(end, start + 160)).trim(), 160)
            location = { field, offset }
            matched = true
          }
        } catch {
          ctx.signal?.throwIfAborted()
        }
      }
    }

    if (matched) {
      matches.push({ path: `/${path}`, name: entry.name, type: entry.type ?? null, url: entry.url, context, ...location })
    }
    return matches.length >= limit
  }, { ...options, canOpen })

  const coverage = [
    `searched ${visits} folder${visits === 1 ? "" : "s"}`,
    truncated ? "stopped early (time or folder budget) — narrow it with `root`" : null,
    input.content ? `read ${filesRead} text field${filesRead === 1 ? "" : "s"}${contentCapped ? ", text search budget reached" : ""}` : null,
  ]
    .filter(Boolean)
    .join("; ")

  return { matches, coverage }
}

export const docTree = {
  id: "doc_tree",
  upfront: true,
  present: { verb: "browse", detail: () => null },
  name: "Outline my documents",
  description:
    "Show the shape of the user's document tree — folders and what is in them, a few levels deep. Use it once to orient yourself before searching.",
  where: "worker",
  risk: "read",
  input_schema: {
    type: "object",
    properties: {
      root: { type: "string", description: ROOT_DESCRIPTION },
      depth: { type: "number", description: "How many levels deep to show. Default 2." },
    },
  },

  async execute(input, ctx) {
    const root = searchRoot(input, ctx)
    const maxDepth = input.depth ?? 2
    const lines = []

    const walk = async (node, prefix, depth) => {
      if (!node || depth > maxDepth || lines.length > 400) return
      for (const entry of treeEntries(node)) {
        const isDir = isTreeEntry(entry)
        lines.push(`${prefix}${entry.name}${isDir ? "/" : ""}${isDir ? "" : `  (${entry.type ?? "doc"})`}`)
        if (isDir && depth < maxDepth) await walk(await enter(entry), `${prefix}  `, depth + 1)
      }
    }
    const enter = async (entry) => {
      if (entry.node) return entry.node
      try {
        return treeNode(await ctx.repo.find(entry.url))
      } catch {
        return null
      }
    }

    await walk(await enter({ url: root }), "", 1)
    if (!lines.length) return `The root folder (${root}) is empty.`
    return `${root}\n${lines.join("\n")}`
  },

  summarize(input, output) {
    return `outlined documents · ${String(output ?? "").split("\n").length - 1} entries`
  },
}

export default [docSearch, docTree]
