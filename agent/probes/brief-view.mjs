/**
 * Does the brief view work in a real browser (BRIEF.md)?
 *
 * Mounts ui/brief-view.js in headless Chrome on a real brief with goals in
 * every state, verdicts, a plan and the lead's draft of it
 * (probes/brief-view-page.js), and does what a person does: merges the
 * draft, adds a constraint by typing into the view while it redraws, and
 * asks for a check again. With `--shot <path>` it saves a screenshot.
 *
 * It stands in for what Patchwork provides, and nothing else: an importmap
 * (automerge and automerge-repo bundled from this package's node_modules,
 * and as much of the plugin registry as the agent reads) and automerge's
 * wasm. No model is called: the session has no key, and nothing here needs
 * one.
 *
 *   node probes/brief-view.mjs [--shot brief.png]
 */

import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { extname, join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const here = dirname(fileURLToPath(import.meta.url))
const agent = join(here, "..")
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ------------------------------------------------------------ Patchwork's part

const stage = mkdtempSync(join(tmpdir(), "brief-view-"))
const entries = {
  "automerge.js": `export * from "@automerge/automerge/slim"`,
  "automerge-repo.js": `export * from "@automerge/automerge-repo/slim"`,
  // The adapter Patchwork's importmap provides, in a dozen lines.
  "messagechannel.js": `
    import { NetworkAdapter } from "@automerge/automerge-repo/slim"
    export class MessageChannelNetworkAdapter extends NetworkAdapter {
      constructor(port) { super(); this.port = port }
      isReady() { return this.ready ?? false }
      whenReady() { return Promise.resolve() }
      connect(peerId, peerMetadata) {
        this.peerId = peerId
        this.port.onmessage = ({ data }) => {
          if (data.type === "hello") { this.port.postMessage({ type: "welcome", senderId: peerId, peerMetadata }); this.emit("peer-candidate", { peerId: data.senderId, peerMetadata: data.peerMetadata }) }
          else if (data.type === "welcome") this.emit("peer-candidate", { peerId: data.senderId, peerMetadata: data.peerMetadata })
          else this.emit("message", data)
        }
        this.port.start?.()
        this.port.postMessage({ type: "hello", senderId: peerId, peerMetadata })
        this.ready = true
        this.emit("ready", { network: this })
      }
      send(message) { this.port.postMessage(message) }
      disconnect() { this.port.close() }
    }`,
  // The plugin registry, as much of it as the agent reads.
  "plugins.js": `
    const registries = new Map()
    export function getRegistry(type) {
      if (!registries.has(type)) {
        const entries = new Map(), listeners = new Set()
        registries.set(type, {
          all: () => [...entries.values()],
          get: (id) => entries.get(id),
          async load(id) { const e = entries.get(id); return e && { ...e, module: await e.load() } },
          register(entry, importUrl) { entries.set(entry.id, { ...entry, importUrl }); for (const f of listeners) f() },
          on(event, f) { if (event === "changed") listeners.add(f); return () => listeners.delete(f) },
        })
      }
      return registries.get(type)
    }`,
}
for (const [name, source] of Object.entries(entries)) writeFileSync(join(stage, name), source)

// automerge-subduction's "browser" entry imports its wasm the way vite does;
// its web entry initialises itself, which is what a plain page can load.
const subductionWeb = {
  name: "subduction-web",
  setup(b) {
    b.onResolve({ filter: /^@automerge\/automerge-subduction$/ }, async (a) => {
      if (a.pluginData?.again) return
      const found = await b.resolve(a.path, { kind: a.kind, resolveDir: a.resolveDir, pluginData: { again: true } })
      return { path: found.path.replace("/esm/bundler.js", "/esm/web.js") }
    })
  },
}
const bundle = await build({
  entryPoints: Object.keys(entries).map((name) => join(stage, name)),
  nodePaths: [join(agent, "node_modules")],
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "browser",
  conditions: ["browser", "import"],
  outdir: "/packages",
  write: false,
  logLevel: "error",
  plugins: [subductionWeb],
})
const packages = new Map(bundle.outputFiles.map((f) => [f.path.slice(f.path.lastIndexOf("/packages/")), f.contents]))

// ------------------------------------------------------------ the page

const PAGE = `<!doctype html><meta charset="utf-8"><title>running</title>
<script type="importmap">{ "imports": {
  "@automerge/automerge": "/packages/automerge.js",
  "@automerge/automerge/slim": "/packages/automerge.js",
  "@automerge/automerge-repo": "/packages/automerge-repo.js",
  "@automerge/automerge-repo/slim": "/packages/automerge-repo.js",
  "@automerge/automerge-repo-network-messagechannel": "/packages/messagechannel.js",
  "@inkandswitch/patchwork-plugins": "/packages/plugins.js"
} }</script>
<div id="host" style="width: 760px; height: 1400px; display: flex"></div>
<pre id="result" hidden></pre>
<script type="module" src="/page.js"></script>`

// ------------------------------------------------------------ serving

const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".wasm": "application/wasm", ".css": "text/css" }
const WASM = join(agent, "node_modules", "@automerge", "automerge", "dist", "automerge.wasm")
const missing = []
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname)
  const send = (type, body) => {
    res.writeHead(200, { "content-type": type })
    res.end(body)
  }
  try {
    if (path === "/page.html") return send("text/html", PAGE)
    if (path === "/page.js") return send("text/javascript", await readFile(join(here, "brief-view-page.js")))
    if (packages.has(path)) return send("text/javascript", packages.get(path))
    if (path === "/automerge.wasm") return send("application/wasm", await readFile(WASM))
    if (!path.startsWith("/agent/")) throw new Error("not found")
    const file = join(agent, path.slice(7))
    send(TYPES[extname(file)] ?? "application/octet-stream", await readFile(file))
  } catch {
    missing.push(path)
    res.writeHead(404)
    res.end()
  }
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const port = server.address().port

const debugPort = 9300 + Math.floor(Math.random() * 600)
const profile = mkdtempSync(join(tmpdir(), "brief-view-chrome-"))
const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" })

let failed = true
try {
  for (let i = 0; i < 100; i++) {
    try {
      await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()
      break
    } catch {
      await sleep(100)
    }
  }
  const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(`http://127.0.0.1:${port}/page.html`)}`, { method: "PUT" })).json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => {
    socket.onopen = r
    socket.onerror = j
  })
  let id = 0
  const pending = new Map()
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data)
    pending.get(m.id)?.(m.result)
    pending.delete(m.id)
  }
  const evaluate = (expression) =>
    new Promise((r) => {
      pending.set(++id, (result) => r(result?.result?.value))
      socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } }))
    })
  const deadline = Date.now() + 120_000
  let out = null
  while (Date.now() < deadline) {
    if ((await evaluate("document.title")) === "done") {
      out = JSON.parse(await evaluate("document.getElementById('result').textContent"))
      break
    }
    await sleep(250)
  }
  const shot = option("shot", null)
  if (shot && out) {
    await new Promise((r) => {
      pending.set(++id, r)
      socket.send(JSON.stringify({ id, method: "Emulation.setDeviceMetricsOverride", params: { width: 780, height: 1420, deviceScaleFactor: 2, mobile: false } }))
    })
    const png = await new Promise((r) => {
      pending.set(++id, (result) => r(result?.data))
      socket.send(JSON.stringify({ id, method: "Page.captureScreenshot", params: { format: "png", clip: { x: 0, y: 0, width: 780, height: 1420, scale: 1 } } }))
    })
    if (png) writeFileSync(shot, Buffer.from(png, "base64"))
  }
  socket.close()
  if (!out) throw new Error("the page never finished")
  if (out.error) console.log(`page error: ${out.error}`)
  console.log(JSON.stringify(out, null, 2))

  const checks = [
    ["the view mounted in a real browser, with its stylesheet", out.mounted === true && out.styled === true],
    ["each goal shows its state", JSON.stringify(out.states) === JSON.stringify({ "goal:size": "done", "goal:report": "failed", "goal:wiring": "running", "goal:spares": "waiting" })],
    ["verdicts are marked per criterion", JSON.stringify(out.marks) === JSON.stringify(["yes", "yes", "yes", "no"])],
    ["the lead's draft is listed on the brief, and once merged its changes are in the brief and the list goes", JSON.stringify(out.leadDraft) === JSON.stringify(["changed goal spares: There is a spares list for a season away — judged by: Each consumable has a quantity and a part number; The list fits in one locker", "added decision fuse: A class T fuse at the bank"]) && out.merged?.criteria === 2 && JSON.stringify(out.merged.decisions) === JSON.stringify(["volts", "fuse"]) && out.merged.gone === true],
    ["a decision typed in while the view redraws is kept and saved, the frame unmoved", out.constraint?.kept === true && out.constraint.saved === "Cells must be LFP" && out.constraint.frame === 2],
    ["Check again adds a fresh check to the plan", out.check?.steps?.at(-1) === "check-report-2"],
    ["closing the view removes it", out.disposed === true],
    ["the Interface panel offers a person's methods and a change through it lands", JSON.stringify(out.panel?.shown) === JSON.stringify(["read", "change", "check"]) && /^Changed: Add finding solar-later/.test(out.panel.result ?? "") && JSON.stringify(out.panel.findings) === JSON.stringify(["fridge", "solar-later"])],
    ["in a draft, what it adds and changes is marked and what it removes listed, and Check again is gone", JSON.stringify(out.inDraft?.marks) === JSON.stringify(["- removed", "goal:charging added", "item:lfp changed"]) && out.inDraft.check === false],
    ["nothing threw", !out.error && (out.errors ?? []).length === 0],
  ]
  console.log("\n=== verdict ===")
  for (const [label, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${label}`)
  failed = checks.some(([, ok]) => !ok)
  if (missing.length) console.log(`\nnot served: ${[...new Set(missing)].join(" ")}`)
} finally {
  const exited = new Promise((r) => chrome.once("exit", r))
  chrome.kill()
  await exited
  server.close()
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  rmSync(stage, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
