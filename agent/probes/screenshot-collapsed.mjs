/**
 * A real browser's answer to "does view_screenshot work on a mount whose
 * transcript view is collapsed?" — a container inside a `display:none` body
 * measures 0×0, and the tool must lay it out before it captures.
 *
 * Mounts a canvas beside a long editor, then checks the pixels sent by the
 * real tools while parked, inline and collapsed in Chrome. Prints
 * PASS or FAIL.
 *
 * Usage: node probes/screenshot-collapsed.mjs [--chrome <path>]
 */

import { build } from "esbuild"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const CHROME = args.includes("--chrome") ? args[args.indexOf("--chrome") + 1] : "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

const dir = mkdtempSync(join(tmpdir(), "collapsed-"))
const bundled = await build({
  stdin: {
    contents: String.raw`
      import { viewMount, getMount } from ${JSON.stringify(join(here, "..", "tools", "checking.js"))}
      import { viewScreenshot } from ${JSON.stringify(join(here, "..", "tools", "screenshot.js"))}
      const report = value => { document.getElementById("out").textContent = JSON.stringify(value) }
      const dimensions = async url => {
        const img = new Image()
        img.src = url
        await img.decode()
        return [img.naturalWidth, img.naturalHeight]
      }
      // A long editor beside a percentage-sized CAD canvas. Its backing store
      // follows its on-screen size, just as it does in a WebGL view.
      customElements.define("patchwork-view", class extends HTMLElement {
        connectedCallback() {
          if (this.firstChild) return
          this.innerHTML = '<aside style="height:100%;overflow:auto"><div style="height:3429px"></div></aside><canvas style="position:absolute;inset:0;width:100%;height:100%"></canvas>'
          const canvas = this.querySelector("canvas")
          const draw = () => {
            canvas.width = canvas.clientWidth
            canvas.height = canvas.clientHeight
            const g = canvas.getContext("2d")
            g.fillStyle = "teal"
            g.fillRect(0, 0, canvas.width, canvas.height)
          }
          draw()
          new ResizeObserver(draw).observe(canvas)
          this.dispatchEvent(new Event("patchwork:mounted"))
        }
      })
      ;(async () => { try {
        const ctx = { repo: { find: async url => ({ url, doc: () => ({}) }) } }
        const mounted = await viewMount.execute({ docUrl: "automerge:fixture", screenshot: true }, ctx)
        const mountId = mounted.facts.mountId
        const { container } = getMount(mountId)
        const snap = async (options = {}) => {
          const shot = await viewScreenshot.execute({ mountId, ...options }, { getMount })
          return { size: await dimensions(shot.image), text: shot.text.split("\n")[0] }
        }
        const thumbnail = await dimensions(mounted.image)
        const parked = await snap()
        const tallSelection = await snap({ selector: "aside > div" })
        const body = document.querySelector(".agent-view-body")
        body.append(container)
        const expectedInlineHeight = Math.round(300 * body.clientHeight / body.clientWidth)
        const inline = await snap({ maxWidth: 300 })
        body.parentElement.dataset.expanded = "no"
        const before = [container.clientWidth, container.clientHeight]
        const collapsed = await snap()
        report({ thumbnail, parked, tallSelection, inline, expectedInlineHeight, before, collapsed, restored: container.parentElement === body })
      } catch (e) { report({ error: String(e.message ?? e) }) } })()
    `,
    resolveDir: here,
    loader: "js",
  },
  bundle: true,
  format: "iife",
  write: false,
})
writeFileSync(join(dir, "page.html"), `<!doctype html><meta charset=utf-8><style>${readFileSync(join(here, "..", "ui", "styles.css"), "utf8")} patchwork-view {display:block;width:100%;height:100%;position:relative;contain:layout}</style><body><repo-provider></repo-provider><div class="patchwork-agent" style="width:500px"><div class="agent-view" data-expanded="yes"><div class="agent-view-body"></div></div></div><pre id="out"></pre><script>${bundled.outputFiles[0].text.replace(/<\/script/g, "<\\/script")}</script>`)

const dom = execFileSync(CHROME, ["--headless=new", "--disable-gpu", "--no-sandbox", `--user-data-dir=${join(dir, "profile")}`, "--virtual-time-budget=8000", "--dump-dom", `file://${join(dir, "page.html")}`], { encoding: "utf8", timeout: 60000, maxBuffer: 8 * 1024 * 1024 })
const report = JSON.parse(dom.match(/<pre id="out">([\s\S]*?)<\/pre>/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"))
console.log(report)
const sizeIs = (size, w, h) => size?.[0] === w && size?.[1] === h
const ok = !report.error && sizeIs(report.thumbnail, 520, 325) && sizeIs(report.parked.size, 1280, 800)
  && sizeIs(report.tallSelection.size, 478, 1280)
  && sizeIs(report.inline.size, 300, report.expectedInlineHeight) && report.inline.text.startsWith(`Captured ${report.inline.size.join("×")} `)
  && sizeIs(report.before, 0, 0) && sizeIs(report.collapsed.size, 1280, 800) && report.restored
console.log(ok ? "PASS" : "FAIL")
process.exit(ok ? 0 : 1)
