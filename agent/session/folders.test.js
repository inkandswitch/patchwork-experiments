import { describe, expect, it } from "vitest"
import { Repo, initSubduction } from "@automerge/automerge-repo"
import { fileSessionArtifacts } from "./folders.js"
import { recordArtifact } from "./made.js"

await initSubduction()
describe("session folders", () => {
  it("recovers links after a partially filed run and keeps one link per document", async () => {
    const repo = new Repo({ network: [] })
    try {
      const root = await repo.create2({ title: "Root", docs: [] })
      const source = await repo.create2({ title: "Source" })
      const ref = { url: source.url, name: "Source", kind: "web-snapshot" }
      const session = await repo.create2({
        title: "Check source",
        turns: [{ role: "tool", blocks: [{ type: "result", doc: ref }] }],
      })
      const folder = await repo.find(await fileSessionArtifacts(repo, session, root.url))
      const other = await repo.create2({ title: "Estimate" })
      session.change((doc) =>
        recordArtifact(doc, { url: other.url, name: "Estimate", kind: "assumptions" }, { file: true }),
      )
      const offline = {
        find: async () => {
          throw Error("folder offline")
        },
      }
      await expect(fileSessionArtifacts(offline, session, root.url)).rejects.toThrow("offline")
      await fileSessionArtifacts(repo, session, root.url)
      await fileSessionArtifacts(repo, session, root.url)
      expect(folder.doc().docs.map((item) => item.url)).toEqual([session.url, source.url, other.url])
      expect(session.doc().pendingFiles).toBeUndefined()
      expect(root.doc().docs).toHaveLength(1)
    } finally {
      await repo.shutdown()
    }
  })
})
