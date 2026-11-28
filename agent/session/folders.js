import { createFolder, isFolder } from "../documents/tree.js"
import { sessionTitle } from "./title.js"

/** Insert a link once. Titles are display names. URLs identify documents. */
function linkOnce(folder, entries) {
  const known = new Set((folder.doc().docs ?? []).map((entry) => String(entry.url)))
  const missing = []
  for (const entry of entries) {
    if (known.has(entry.url)) continue
    known.add(entry.url)
    missing.push(entry)
  }
  if (missing.length)
    folder.change((doc) => {
      doc.docs.push(...missing)
    })
}

async function sessionsFolder(repo, rootUrl) {
  const root = await repo.find(rootUrl)
  if (!isFolder(root.doc())) throw new Error("The workspace root is not a folder.")
  const find = () =>
    root.doc().docs.find((entry) => String(entry.name) === "Agent sessions" && String(entry.type) === "folder")
  let entry = find()
  if (!entry) {
    const created = await createFolder(repo, "Agent sessions")
    entry = find()
    if (!entry) {
      linkOnce(root, [{ name: "Agent sessions", type: "folder", url: created.url }])
      return created
    }
  }
  return repo.find(String(entry.url))
}

const artifactLink = (ref) => ({
  name: String(ref.name ?? "Document"),
  type: String(ref.kind ?? "file"),
  url: String(ref.url),
})

/** The folder is ordinary Patchwork data. Pending links survive a crash between two document writes. */
export async function fileSessionArtifacts(repo, store, rootUrl) {
  const session = store.doc()
  if (!repo || !rootUrl || !store.url || session.scope || session.workflow?.planUrl) return null
  if (session.folderUrl && !session.pendingFiles?.length && !session.folderNeedsLink) return String(session.folderUrl)
  let url = session.folderUrl
  if (!url) {
    const name = sessionTitle(session) ?? "Agent session"
    const created = await createFolder(repo, name)
    const latest = store.doc()
    const earlier = (latest.turns ?? []).flatMap((turn) =>
      (turn.blocks ?? []).filter((b) => b.type === "result" && b.doc?.url).map((b) => artifactLink(b.doc)),
    )
    store.change((draft) => {
      if (draft.folderUrl) return
      draft.folderUrl = created.url
      draft.folderNeedsLink = true
      // Recover what an older session retained, including results older than its recent list.
      draft.pendingFiles = [
        ...earlier,
        ...(draft.made ?? []).map(artifactLink),
        ...(draft.pendingFiles ?? []).map((e) => ({ ...e })),
      ]
    })
    url = store.doc().folderUrl
  }
  const folder = await repo.find(String(url))
  if (!isFolder(folder.doc())) throw new Error("The session folder is unavailable.")
  if (store.doc().folderNeedsLink) {
    const parent = await sessionsFolder(repo, rootUrl)
    linkOnce(folder, [{ name: "Conversation", type: "agent-session", url: store.url }])
    linkOnce(parent, [{ name: String(folder.doc().title), type: "folder", url: String(url) }])
    store.change((draft) => {
      delete draft.folderNeedsLink
    })
  }
  const pending = store.doc().pendingFiles ?? []
  if (pending.length) {
    linkOnce(
      folder,
      Array.from(pending, (e) => ({ name: e.name, type: e.type, url: e.url })),
    )
    const filed = new Set(pending.map((entry) => entry.url))
    store.change((draft) => {
      const items = draft.pendingFiles ?? []
      for (let i = items.length - 1; i >= 0; i--) if (filed.has(items[i].url)) items.splice(i, 1)
      if (!items.length) delete draft.pendingFiles
    })
  }
  return String(url)
}

/** A filing error is recoverable. Keep the tool result and try the pending links on the next run. */
export async function maintainSessionFolder(repo, store, rootUrl) {
  try {
    const url = await fileSessionArtifacts(repo, store, rootUrl)
    if (store.doc().filingError)
      store.change((doc) => {
        delete doc.filingError
      })
    return url
  } catch (error) {
    const message = String(error?.message ?? error)
    if (store.doc().filingError !== message)
      store.change((doc) => {
        doc.filingError = message
      })
    return null
  }
}
