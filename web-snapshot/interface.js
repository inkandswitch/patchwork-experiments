/**
 * The web-snapshot interface's code (index.js declares it): the documentation
 * and the one method. Imports only this package's capture module.
 */
import { capture } from "./web-capture.js"

export const documentation = `# Web snapshots

A web-snapshot document is a page kept as it looked: its rendered DOM, frozen so nothing in it runs, with every stylesheet, font and image that could be fetched, so it opens later exactly as captured, offline.

- Use \`web_capture\` when the page itself is the evidence: a datasheet, a price, a statement that may change, or the person wants to keep it. To read what a page says, \`web_fetch\` is cheaper.
- A URL already kept here answers from its snapshot; pass \`again\` for a new capture. A snapshot is written once and never captured over.
- The result says what was kept, what was not and why. The snapshot's readable text is read with \`source_read\`, like any kept source.
- A PDF or other file is kept as the file it is.
- \`web_capture\` fetches only through the context it is handed (a guarded fetch) and writes through the repo, so a research step may have it.
`

/** The methods, by name: a create method is (args, ctx). */
export const implementation = {
  documentation,
  methods: {
    capture: (args, ctx) => capture(args, ctx),
  },
}
