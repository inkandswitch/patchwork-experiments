/**
 * Plugin registration — metadata only.
 *
 * Patchwork evaluates this module inside a Web Worker with no importmap and
 * structured-clones every plugin entry to the main thread, so nothing here may
 * be a function except `load()`, and this file imports nothing at all: every
 * implementation is behind a dynamic `import()` inside its own `load()`, which
 * also keeps the entry loadable straight from an automerge: URL.
 *
 * The `patchwork:skill` entry is the datatype's interface (agent/INTERFACES.md):
 * its method's description and schema are plain JSON, because the agent reads
 * them before it loads anything; index.test.js holds it to the contract.
 */

export const plugins = [
  {
    // A page kept as it looked. Made empty in any folder, filled by a capture.
    type: "patchwork:datatype",
    id: "web-snapshot",
    name: "Web Snapshot",
    description: "A web page kept as it looked, frozen: its rendered page with every stylesheet, font and image, so it can be cited after the live page changes.",
    icon: "Globe",
    async load() {
      return (await import("./snapshot/datatype.js")).WebSnapshotDatatype
    },
  },
  {
    // A kept page, shown inert: no script runs and nothing is fetched. An
    // empty one is where a person captures a page into it.
    type: "patchwork:tool",
    id: "web-snapshot",
    name: "Web Snapshot",
    icon: "Globe",
    supportedDatatypes: ["web-snapshot"],
    async load() {
      const { SnapshotView } = await import("./snapshot/view.js")
      return (handle, element) => SnapshotView(handle, element)
    },
  },
  {
    // The datatype's interface: how to keep a page, and the one method that
    // makes a snapshot. A create method has no document, so it takes the page's
    // own `url`.
    type: "patchwork:skill",
    id: "web-snapshot",
    name: "Web snapshot",
    description: "A web page kept as it looked, frozen: its rendered page with every stylesheet, font and image, so it can be cited after the live page changes. Reach for it when the page itself is the evidence.",
    supportedDatatypes: ["web-snapshot"],
    toolPrefix: "web",
    methods: {
      capture: {
        kind: "create",
        title: "Keep a web page",
        where: "worker",
        risk: "external",
        // This method works only through the context it is handed: it fetches
        // through ctx.fetchImpl (a guarded fetch, without which it refuses to
        // run) and writes through ctx.repo.create2(), and reaches for no global,
        // no platform fetch and no host module. Saying so lets the agent give it
        // to a research step, with that step's confined context and nothing more.
        scoped: true,
        // Keeping a page is reading it, with its pictures: the same decision as a
        // fetch. Sharing the web's grants means a person who allowed a site is
        // not asked again for a capture of it, and a research step's standing
        // permission for the web covers this too.
        group: "web",
        groupCovers: "every web fetch, capture, search and plain GET in this session",
        present: { verb: "capture", detail: "url" },
        description:
          "Keep a web page as it looks: the page as rendered, frozen so that nothing in it runs, with every stylesheet, font and image that can be fetched from here, in one web-snapshot document that opens later exactly as captured, offline. Use it when the page itself is the evidence \u2014 a datasheet, a price, a statement that may change \u2014 or the person wants to keep it. To read what a page says, web_fetch is cheaper.\n\nThe result says what was kept and what was not, and why. The snapshot's text is read with source_read like any kept source. A PDF or other file is kept as the file it is.\n\nA URL whose snapshot is already kept here answers from it; pass `again` for a new one.",
        args: {
          type: "object",
          required: ["url"],
          properties: {
            url: { type: "string", description: "Absolute http(s) URL of the page." },
            again: { type: "boolean", description: "Capture again even if a snapshot of the page is already kept here." },
            render: {
              type: "boolean",
              description: "Outside a browser only: false keeps the raw HTML the server sent (the page before its scripts ran) instead of the reader's rendering. Default true.",
            },
            maxBytes: { type: "number", description: "The most to keep, page and resources together. Default and maximum 19.1 MB." },
          },
        },
      },
    },
    async load() {
      return (await import("./interface.js")).implementation
    },
  },
]
