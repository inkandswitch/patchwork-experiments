// Exports as tasks in the REAL Patchwork, in a fresh profile (cdp.mjs): the
// PUBLISHED OpenSCAD package and the Tasks package are installed from their
// automerge urls through the profile's module settings, this tab's pool is
// started as a frame starts it, and a model is exported two ways:
//
//   1. as an agent does, through the `openscad_export` interface method, to STL and
//      to 3MF: the file document arrives in the page with the model's bytes;
//   2. as a person does, by pressing the editor's Download STL: the file is
//      downloaded.
//
// The model reads its size from a linked document, so the export's binding
// of imports at their heads is exercised in the pool too.
//
//   node probes/real-export.mjs <automerge:openscad package> <automerge:tasks package> [--wait 180] [--shell https://…/]
//
// Nothing is written anywhere a person would see: the account, its module
// settings, the queue and the documents all belong to the throwaway profile.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, checklist, sleep } from "./cdp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const [scadPkg, tasksPkg] = process.argv.slice(2);
const arg = (n, d = null) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : d;
};
if (!/^automerge:\w+$/.test(scadPkg ?? "") || !/^automerge:\w+$/.test(tasksPkg ?? "")) {
  console.error("usage: node probes/real-export.mjs <automerge:openscad package> <automerge:tasks package> [--wait 180] [--shell https://…/]");
  process.exit(2);
}
const WAIT = Number(arg("--wait", 180));
const SHELL = arg("--shell", "https://patchwork.inkandswitch.com/");
const J = JSON.stringify;
const REGISTRY = `(await import("@inkandswitch/patchwork-plugins"))`;
const SIZE = 7;
const SOURCE = `color("red") cube(dims.size);\ntranslate([dims.size + 3, 0, 0]) cylinder(h = 4, r = 2, $fn = 24);\n`;

const downloads = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "scad-downloads-"));
const b = await browser({ root: HERE, port: Number(arg("--port", 4991)), cdp: Number(arg("--cdp", 9991)), page: "/cdp.mjs", timeout: (WAIT + 300) * 1000 });
const list = checklist();
const { check } = list;
const report = {};
const part = async (name, body) => {
  try {
    await body();
  } catch (err) {
    check(name, false, String(err?.stack ?? err).slice(0, 600));
  }
};
/** The largest coordinate in a binary STL, and its triangle count. */
const stlFacts = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  let max = -Infinity;
  for (let t = 0; t < count; t++) for (let k = 0; k < 9; k++) max = Math.max(max, view.getFloat32(84 + t * 50 + 12 + k * 4, true));
  return { count, max, size: bytes.byteLength };
};

try {
  await b.send("Page.navigate", { url: SHELL });
  const booted = await b.waitFor("!!window.repo && !!window.accountDocHandle", 90_000, 500);
  const framed = booted && (await b.waitFor(`!!document.querySelector('#root patchwork-view[component="patchwork-tool-storage-provider"]')`, 60_000, 250));
  check("the shell booted", booted && framed);
  const accountUrl = await b.js("window.accountDocHandle.url");

  await part("both packages install: the pool, the Tasks client, the OpenSCAD tool and its agent tool are registered", async () => {
    await b.js(`(async () => {
      const ms = await window.repo.find(window.accountDocHandle.doc().moduleSettingsUrl);
      ms.change((d) => { if (!d.modules) d.modules = []; for (const u of ${J([tasksPkg, scadPkg])}) if (!d.modules.includes(u)) d.modules.push(u); });
    })()`);
    const t0 = Date.now();
    const registered = await b.waitFor(`(async () => {
      const P = ${REGISTRY};
      return P.getRegistry("patchwork:component").all().some((p) => p.id === "task-pool-next")
        && P.getRegistry("patchwork:library").has("tasks-next")
        && P.getRegistry("patchwork:tool").all().some((p) => p.id === "openscad")
        && P.getRegistry("patchwork:skill").all().some((p) => p.id === "openscad-doc" && p.methods?.export);
    })()`, 120_000, 500);
    report.registeredAfterMs = Date.now() - t0;
    check("both packages install: the pool, the Tasks client, the OpenSCAD tool and its agent tool are registered", registered, report);
  });

  await part("this tab's pool serves its own queue", async () => {
    // what a frame mounts of the Tasks package, inside the site's tool-storage provider
    await b.js(`(() => {
      const providers = document.createElement("patchwork-view");
      providers.setAttribute("component", "patchwork-tool-storage-provider");
      providers.setAttribute("doc-url", ${J(accountUrl)});
      providers.style.display = "contents";
      const pool = document.createElement("patchwork-view");
      pool.setAttribute("component", "task-pool-next");
      pool.style.display = "contents";
      providers.append(pool);
      (document.querySelector("repo-provider") ?? document.body).appendChild(providers);
    })()`);
    const serving = await b.waitFor("Object.values(window.patchworkTasks?.poolHosts ?? {})[0]?.status().state === 'running'", 90_000, 250);
    check("this tab's pool serves its own queue", serving);
  });

  // The model, and the document it reads its size from.
  const urls = await b.js(`(async () => {
    const dims = window.repo.create({ size: ${SIZE} });
    const scad = window.repo.create({ "@patchwork": { type: "openscad" }, title: "Probe plate", source: ${J(SOURCE)}, imports: [{ name: "dims", docUrl: dims.url, label: "Dims" }] });
    return { scad: scad.url, dims: dims.url };
  })()`);

  for (const format of ["stl", "3mf"]) {
    const name = `the openscad interface's export method makes a ${format.toUpperCase()} file document, rendered in the pool`;
    await part(name, async () => {
      const t0 = Date.now();
      const out = await b.js(`(async () => {
        const P = ${REGISTRY};
        const loaded = await P.getRegistry("patchwork:skill").load("openscad-doc");
        const impl = loaded?.module ?? loaded;
        const handle = await window.repo.find(${J(urls.scad)});
        const res = await impl.methods.export(handle, { format: ${J(format)} }, { repo: window.repo, actor: { kind: "person" } });
        const url = res.facts?.url;
        const file = url ? (await window.repo.find(url)).doc() : null;
        const bytes = file?.content instanceof Uint8Array ? file.content : null;
        return { text: res.text, facts: res.facts, file: file && { name: file.name, mimeType: file.mimeType, type: file["@patchwork"]?.type, bytes: bytes ? Array.from(bytes) : null } };
      })()`);
      const ms = Date.now() - t0;
      const bytes = out.file?.bytes ? Uint8Array.from(out.file.bytes) : null;
      const facts = bytes && format === "stl" ? stlFacts(bytes) : null;
      const detail = { ms, text: out.text, name: out.file?.name, mimeType: out.file?.mimeType, type: out.file?.type, bytes: bytes?.byteLength, stl: facts, triangles: out.facts?.triangles };
      report[format] = detail;
      const right =
        format === "stl"
          ? facts && facts.count === out.facts.triangles && facts.max === SIZE + 5 && out.file.mimeType === "model/stl"
          : bytes && bytes[0] === 0x50 && bytes[1] === 0x4b && out.file.mimeType === "model/3mf";
      check(name, !!bytes && out.file.type === "file" && out.file.name === `Probe plate.${format}` && right, detail);
    });
  }

  await part("the editor's Download STL downloads the export", async () => {
    await b.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads, eventsEnabled: true });
    await b.js(`(() => {
      const view = document.createElement("patchwork-view");
      view.id = "probe-editor";
      view.setAttribute("tool-id", "openscad");
      view.setAttribute("doc-url", ${J(urls.scad)});
      view.style.cssText = "position:fixed;inset:0;z-index:99999;background:white";
      (document.querySelector("repo-provider") ?? document.body).appendChild(view);
    })()`);
    const button = `[...document.querySelectorAll("#probe-editor button")].find((el) => /Download STL/.test(el.textContent))`;
    const ready = await b.waitFor(`(() => { const el = ${button}; return !!el && !el.disabled; })()`, 90_000, 250);
    if (!ready) throw new Error("the editor's Download STL never became pressable: " + (await b.js(`document.querySelector("#probe-editor")?.innerText?.slice(0, 400) ?? "no editor"`)));
    const t0 = Date.now();
    await b.js(`(${button}).click()`);
    let file = null;
    for (let i = 0; i < 240 && !file; i++) {
      file = readdirSync(downloads).find((f) => f.endsWith(".stl")) ?? null;
      if (!file) await sleep(250);
    }
    const facts = file ? stlFacts(new Uint8Array(readFileSync(join(downloads, file)))) : null;
    const note = await b.js(`[...document.querySelectorAll("#probe-editor .openscad-status")].map((el) => el.textContent).join(" | ")`);
    report.download = { file, ms: Date.now() - t0, stl: facts, note };
    check("the editor's Download STL downloads the export", file === "Probe plate.stl" && facts?.max === SIZE + 5 && facts.count === report.stl?.triangles, report.download);
  });
} catch (err) {
  check("the probe ran to the end", false, String(err?.stack ?? err).slice(0, 600));
}

console.log(JSON.stringify(report, null, 2));
const errors = b.logs.filter((l) => /^(error|exception)/.test(l) && /openscad|export/i.test(l));
if (errors.length) console.error("page errors naming openscad/export:\n" + errors.slice(0, 20).join("\n"));
rmSync(downloads, { recursive: true, force: true });
b.stop(list.failed ? 1 : 0);
