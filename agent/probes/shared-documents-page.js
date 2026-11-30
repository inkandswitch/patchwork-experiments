const checks = []
const progress = document.getElementById("progress")
function check(name, pass, info) {
  checks.push({ name, pass: !!pass, info })
  progress.textContent = checks.map((c) => (c.pass ? "PASS " : "FAIL ") + c.name).join("\n")
  if (!pass) throw Error(name)
}
document.getElementById("run").onclick = async function () {
  this.disabled = true
  checks.length = 0
  try {
    const { getRegistry, registerPlugins } = await import("@inkandswitch/patchwork-plugins")
    const { isValidAutomergeUrl } = await import("@automerge/automerge-repo")
    // Create standalone synthetic documents in this test origin.
    await customElements.whenDefined("repo-provider")
    const host = document.querySelector("repo-provider")
    const repo = host.repo
    const project = await repo.create2({ title: "Review project", "@patchwork": { type: "folder" }, docs: [] })
    const { freezePage, render } = await import("/draft/web-snapshot/capture/freeze.js")
    const { scanHtml } = await import("/draft/web-snapshot/capture/scan.js")
    const { outlineText } = await import("/draft/web-snapshot/capture/text.js")
    const original =
      "<html><head><style>h1{color:rgb(25,70,55)}</style></head><body><h1>Dimensions</h1><details><summary>Bench card</summary><p>Pending measurement</p></details><canvas></canvas></body></html>"
    const frame = document.createElement("iframe")
    const ready = new Promise((resolve) => (frame.onload = resolve))
    frame.srcdoc = original
    document.body.append(frame)
    await ready
    const tabDoc = frame.contentDocument
    tabDoc.querySelector("p").textContent = "The bench is 17 cm wide."
    tabDoc.querySelector("details").open = true
    tabDoc.querySelector("canvas").getContext("2d").fillRect(0, 0, 8, 8)
    const live = tabDoc.documentElement.outerHTML
    const base = "https://example.invalid/bench"
    const frozen = await freezePage({ text: live, base })
    const { text, marks } = outlineText(scanHtml(live))
    const src = await repo.create2({
      "@patchwork": { type: "web-snapshot" },
      title: "Bench card",
      source: base,
      base,
      text,
      marks,
      html: frozen.html,
      blobs: frozen.blobs,
      capture: { engine: "live-dom-fixture" },
    })
    const offline = new DOMParser().parseFromString(render(src.doc()), "text/html")
    check(
      "Freeze the displayed DOM and derive the quote from the same version",
      !original.includes("17 cm") &&
        text.includes("17 cm") &&
        offline.querySelector("p").textContent === tabDoc.querySelector("p").textContent &&
        offline.querySelector("details").open,
    )
    check(
      "Record the canvas fidelity gap",
      !live.includes("data:image") && !offline.querySelector("img"),
      "The live canvas has painted pixels. DOM serialization supplies no bitmap.",
    )
    frame.remove()
    const { plugins } = await import("/draft/assumptions/index.js")
    registerPlugins(plugins, location.origin + "/draft/assumptions/index.js")
    const { docRead, docCreate } = await import("/draft/agent/tools/docs.js")
    const { buildToolset } = await import("/draft/agent/assembly/toolset.js")
    const { discoveryContext, requestSchemas } = await import("/draft/agent/kernel/toolset.js")
    const { fileSessionArtifacts } = await import("/draft/agent/session/folders.js")
    const { recordArtifact } = await import("/draft/agent/session/made.js")
    const { notesFolder, notesSection } = await import("/draft/agent/knowledge/notes.js")
    const { docSearch } = await import("/draft/agent/tools/discovery.js")
    const { initSession } = await import("/draft/agent/session/schema.js")
    const session = await repo.create2()
    session.change((doc) => initSession(doc, { title: "Sourced estimate" }))
    const set = await buildToolset(session.doc())
    const ctx = { repo, rootFolderUrl: project.url, hasTool: (id) => !!set.get(id), ...discoveryContext(set, docCreate) }
    check(
      "Patchwork package registry and repo",
      isValidAutomergeUrl(project.url) && getRegistry("patchwork:datatype").has("assumptions"),
      { title: document.title },
    )
    const options = await docCreate.execute({ query: "track estimates and evidence" }, ctx)
    check("Find the native datatype by intent", options.text.includes("Datatype assumptions"), options.text)
    const created = await docCreate.execute(
      { datatype: "assumptions", title: "Bench estimates", folder: project.url },
      ctx,
    )
    const register = await repo.find(created.doc.url)
    check("Create with the native datatype and project scope", String(register.doc().scope) === project.url)
    const passage = await docRead.execute({ url: src.url, find: "17 cm" }, ctx)
    check("Read the captured quote and heading", passage.includes("17 cm") && passage.includes("Dimensions"))
    const saved = await set.get("assumptions_set").execute(
      {
        register: register.url,
        entries: [
          {
            id: "bench_width",
            label: "Bench width",
            unit: "cm",
            claims: [{ source: src.url, quote: "The bench is 17 cm wide.", stated: 17, sourceKind: "datasheet" }],
          },
          { id: "bench_load", unit: "kg", unknown: { reason: "No load test yet" } },
        ],
      },
      ctx,
    )
    const claim = register.doc().entries?.bench_width?.claims?.[0]
    check(
      "Store a verified quotation and keep the unknown separate",
      claim?.verified === true &&
        String(claim.source) === src.url &&
        register.doc().entries.bench_load.basis === "unknown",
      String(saved.text ?? saved).slice(0, 260),
    )
    const result = await set.get("assumptions_check").execute({ register: register.url }, ctx)
    check(
      "Run the installed package check",
      String(result.text ?? result).includes("bench_load"),
      String(result.text ?? result).slice(0, 400),
    )
    const normalAction = (await getRegistry("patchwork:action").load("assumptions_check")).module
    const humanResult = await normalAction.default(register, repo)
    check(
      "Run the same check through Patchwork Actions",
      humanResult.includes("bench_load") && humanResult.includes("bench_width"),
    )
    const scoped = requestSchemas(set, {
      turns: [{ role: "tool", blocks: [{ type: "result", facts: created.facts }] }],
    })
    check(
      "Expose the matching package action after creation",
      scoped.some((x) => x.id === "assumptions_check"),
      scoped.map((s) => s.id),
    )
    session.change((doc) => {
      recordArtifact(doc, created.doc, { file: true })
      recordArtifact(doc, { name: "Bench card", kind: "web-snapshot", url: src.url }, { file: true })
    })
    const folderUrl = await fileSessionArtifacts(repo, session, project.url)
    await fileSessionArtifacts(repo, session, project.url)
    const folder = await repo.find(folderUrl)
    check("Session folder links the transcript and both outputs once", folder.doc().docs.length === 3)
    const lib = await repo.find(await notesFolder(ctx, { create: true }))
    lib.change((doc) => doc.docs.push({ name: "Bench estimates", type: "assumptions", url: register.url }))
    const reopened = await repo.find(lib.doc().docs.find((x) => String(x.name) === "Bench estimates").url)
    reopened.change((doc) => {
      doc.title = "Bench estimate corrected"
    })
    check("Project and library share one editable document", register.doc().title === "Bench estimate corrected")
    const { viewMount, viewInspect, viewUnmount, getMount } = await import("/draft/agent/tools/checking.js")
    const second = await repo.create2()
    second.change((doc) => initSession(doc, { title: "Follow-up" }))
    const secondCtx = { repo, rootFolderUrl: project.url, session: { url: second.url } }
    const where = await notesSection(secondCtx)
    const lookup = JSON.parse(await docSearch.execute({ root: lib.url, query: "Bench estimates" }, secondCtx))
    const throughLink = await docRead.execute({ url: lookup.results[0].url, path: ["title"] }, secondCtx)
    check(
      "A second session finds the correction without pinning the library",
      where.includes(lib.url) &&
        throughLink.includes("corrected") &&
        !project.doc().docs.some((link) => link.url === lib.url),
    )
    const hostCtx = { ...ctx, element: host, session: { url: session.url } }
    const mounted = await viewMount.execute({ docUrl: register.url, toolId: "assumptions" }, hostCtx)
    const id = mounted.facts.mountId
    const view = getMount(id, session.url)?.container.querySelector("patchwork-view")
    check(
      "Open the installed view through the agent and normal Patchwork host",
      mounted.facts.mounted && view?.getAttribute("doc-url") === register.url,
      mounted.text.slice(0, 160),
    )
    const read = await viewInspect.execute({ mountId: id }, hostCtx)
    check(
      "Inspect and close the session-owned view",
      read.includes("Document:") && (await viewUnmount.execute({ mountId: id }, hostCtx)).includes("Cleanup ran"),
    )
    check("Review workspace created", true, {
      project: project.url,
      register: register.url,
      source: src.url,
      session: session.url,
      folder: folderUrl,
      library: lib.url,
    })
  } catch (error) {
    checks.push({ name: "Exception", pass: false, info: String(error.stack ?? error).slice(0, 1600) })
  }
  progress.textContent = checks
    .map((c) => (c.pass ? "PASS " : "FAIL ") + c.name + (c.name === "Exception" ? ": " + c.info : ""))
    .join("\n")
  await fetch("/__result", { method: "POST", body: JSON.stringify(checks, null, 2) })
  this.disabled = false
}
