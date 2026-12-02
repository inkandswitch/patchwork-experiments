/**
 * Run with node agent/probes/shared-documents.mjs [Patchwork site URL] [port].
 * Open the printed address and click Run Patchwork checks. This uses a separate
 * browser origin, creates a synthetic project, and makes no model requests.
 */
import http from "node:http"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

const site = new URL(process.argv[2] ?? "http://localhost:5196")
const port = Number(process.argv[3] ?? 48174)
const repo = new URL("../../", import.meta.url)
const panel =
  '<aside id="review" style="position:fixed;z-index:99999;inset:8px 8px auto auto;background:white;color:black;padding:10px;font:16px sans-serif"><button id="run">Run Patchwork checks</button><pre id="progress"></pre></aside><script type="module" src="/review.js"></script>'

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost")
    res.setHeader("cache-control", "no-store")
    if (req.method === "POST" && url.pathname === "/__result") {
      let body = ""
      for await (const piece of req) {
        body += piece
        if (body.length > 32768) throw Error("Result too large")
      }
      console.log(JSON.stringify(JSON.parse(body), null, 2))
      res.end()
      return
    }
    if (req.method !== "GET") {
      res.writeHead(405).end()
      return
    }
    if (url.pathname === "/review.js") {
      res.setHeader("content-type", "text/javascript")
      res.end(await readFile(new URL("shared-documents-page.js", import.meta.url)))
      return
    }
    if (url.pathname.startsWith("/draft/")) {
      const name = decodeURIComponent(url.pathname.slice(7))
      if (
        !/^(agent|assumptions|web-snapshot)\/[\w./-]+\.(js|css)$/.test(name) ||
        name.split("/").some((part) => part.startsWith(".") || part === "node_modules")
      ) {
        res.writeHead(404).end()
        return
      }
      res.setHeader("content-type", name.endsWith(".css") ? "text/css" : "text/javascript")
      res.end(await readFile(fileURLToPath(new URL(name, repo))))
      return
    }
    const upstream = await fetch(site.origin + url.pathname + url.search)
    res.statusCode = upstream.status
    res.setHeader("content-type", upstream.headers.get("content-type") ?? "application/octet-stream")
    res.end(
      url.pathname === "/"
        ? (await upstream.text()).replace("</html>", panel + "</html>")
        : Buffer.from(await upstream.arrayBuffer()),
    )
  } catch (error) {
    res.writeHead(500).end(error.message)
  }
})
server.listen(port, "127.0.0.1", () => console.log("Open http://127.0.0.1:" + port))
