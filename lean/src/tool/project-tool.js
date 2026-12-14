// A Lean project: a folder with a lakefile at its top, built by a Lean
// server as the Lake project it is. Shows where the build is, which Lean
// and dependencies it uses, every module that failed or warned (with Lean's
// messages), and the files, which open in the Lean tool with the project's
// Lean and modules behind them.

import css from "./styles.css?inline";
import { linksOf, daemonOnline, isUrl, idOf } from "../protocol.js";
import { askToBuild, rebuild } from "../model.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const LAST_SERVER = "lean:last-server";
const remembered = () => {
  try {
    return localStorage.getItem(LAST_SERVER);
  } catch {
    return null;
  }
};
const remember = (url) => {
  try {
    localStorage.setItem(LAST_SERVER, url);
  } catch {
    /* fine */
  }
};
const since = (ms) => {
  const s = Math.max(0, ms / 1000);
  return s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
};
const STEP = { waiting: "waiting for the server", syncing: "copying the folder's files", installing: "installing its Lean", fetching: "fetching its dependencies", building: "building", done: "built", failed: "failed" };

export default function ProjectTool(handle, element) {
  const style = document.createElement("style");
  style.textContent = css;
  const root = document.createElement("div");
  root.className = "lean";
  element.append(style, root);
  const repo = handle.repo ?? window.repo;
  let project = null;
  let server = null;
  let error = null;
  let filter = "problems";

  const fileUrlOf = (path) => {
    const files = project?.doc()?.files ?? {};
    for (const [id, p] of Object.entries(files)) if (p === path) return `automerge:${id}`;
    return null;
  };
  const moduleFile = (name) => `${name.replace(/\./g, "/")}.lean`;

  const render = () => {
    const f = handle.doc() ?? {};
    const { server: serverUrl } = linksOf(f);
    const hasLakefile = (f.docs ?? []).some((e) => e.name === "lakefile.toml" || e.name === "lakefile.lean");
    const p = project?.doc();
    const s = server?.doc();
    const online = s && daemonOnline(s, Date.now());
    const c = p?.counts ?? {};
    const prog = p?.progress;
    const mods = Object.entries(p?.modules ?? {});
    const problems = mods.filter(([, m]) => m.status === "failed" || m.status === "warnings").sort((a, b) => (a[1].status === b[1].status ? (a[0] < b[0] ? -1 : 1) : a[1].status === "failed" ? -1 : 1));
    const shown = filter === "problems" ? problems : mods.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const state = !serverUrl ? "" : p?.status === "building" && prog?.total ? `building ${prog.done} of ${prog.total}` : STEP[p?.status] ?? "…";
    const verdict =
      p?.status === "done" && p.builtDigest === p.digest
        ? `<span class="good">✓ builds</span> <span class="hint">(its default targets)</span>`
        : p?.status === "failed"
          ? `<span class="bad">${esc(String(p.error ?? "failed").split("\n")[0])}</span>`
          : p?.status === "done"
            ? `<span class="hint">built an earlier version; building again soon</span>`
            : p?.note
              ? `<span class="hint">${esc(p.note)}</span>`
              : `<span class="busy">${esc(state)}…</span>`;
    const deps = Object.entries(p?.deps ?? {});
    root.innerHTML = `<div class="page wide">
      <h3>${esc(f.title ?? "Lean project")}</h3>
      ${!hasLakefile ? `<p class="hint">This folder has no lakefile.toml or lakefile.lean at its top, so it isn't a Lean project.</p>` : ""}
      ${error ? `<p class="bad">${esc(error)}</p>` : ""}
      ${
        !serverUrl
          ? `<div class="connect"><p>A <b>Lean server</b> builds this project with the Lean and dependencies it pins (in a sandbox), and checks its files as you open them.
             Start one with <code>lean/daemon/start.sh</code> and paste its inbox link.</p>
             <div class="row"><input placeholder="automerge:… (the server's inbox link)"><button data-connect>Build with this server</button></div>
             ${remembered() ? `<div class="row"><button data-use="${esc(remembered())}">Use the server you used last</button></div>` : ""}</div>`
          : `<table class="figures">
              <tr><td>Status</td><td>${verdict}</td></tr>
              <tr><td>Build</td><td>${prog?.total ? `${p?.status === "building" ? `${prog.done} of ${prog.total}` : prog.total} jobs, ${c.failed ?? 0} failed, ${c.warnings ?? 0} with warnings` : "–"}</td></tr>
              <tr><td>Lean</td><td>${esc(p?.toolchain ?? "–")}</td></tr>
              ${deps.map(([n, d]) => `<tr><td>${esc(n)}</td><td><span class="hint">${esc(String(d.rev ?? "").slice(0, 12))}</span></td></tr>`).join("")}
              <tr><td>Server</td><td><span class="chip"><span class="dot" data-state="${online ? "online" : "idle"}"></span>${esc(s?.title ?? "Lean server")}${online ? "" : " · not running"}</span></td></tr>
              ${p?.finishedAt && p?.startedAt && p.finishedAt >= p.startedAt ? `<tr><td>Last build</td><td>${since(p.finishedAt - p.startedAt)}, ${new Date(p.finishedAt).toLocaleString()}</td></tr>` : ""}
            </table>
            <div class="row"><button data-rebuild ${p && !["done", "failed", "waiting"].includes(p.status) ? "disabled" : ""}>Build again</button></div>
            ${p?.status === "failed" && p.error && String(p.error).includes("\n") ? `<pre class="goal">${esc(p.error)}</pre>` : ""}
            <h2>${filter === "problems" ? `Modules with messages (${problems.length})` : `Modules Lake reported (${mods.length})`} <button class="link" data-filter>${filter === "problems" ? "show all it reported" : "show only those with messages"}</button></h2>
            ${shown.length ? shown.map(([name, m]) => moduleHtml(name, m)).join("") : `<div class="hint">${p?.status === "done" ? "None." : "—"}</div>`}`
      }
    </div>`;
  };
  const moduleHtml = (name, m) => {
    const url = fileUrlOf(moduleFile(name));
    const title = url ? `<a href="#" data-open="${esc(url)}">${esc(name)}</a>` : esc(name);
    const mark = m.status === "failed" ? `<span class="bad">failed</span>` : m.status === "warnings" ? `<span class="sev">warnings</span>` : `<span class="good">✓</span>`;
    const msgs = (m.messages ?? []).map((x) => `<div class="msg ${esc(x.severity)}">${x.line ? `<span class="sev">line ${x.line}</span> ` : ""}<pre>${esc(x.text)}</pre></div>`).join("");
    return `<div class="module">${mark} ${title}${msgs}</div>`;
  };

  root.addEventListener("click", async (ev) => {
    const open = ev.target.closest("[data-open]");
    if (open) {
      ev.preventDefault();
      element.dispatchEvent(new CustomEvent("patchwork:open-document", { detail: { url: open.dataset.open, toolId: "lean" }, bubbles: true, composed: true }));
      return;
    }
    if (ev.target.closest("[data-filter]")) {
      filter = filter === "problems" ? "all" : "problems";
      render();
      return;
    }
    const use = ev.target.closest("[data-use]");
    const url = use ? use.dataset.use : ev.target.closest("[data-connect]") ? root.querySelector(".connect input")?.value.trim() : null;
    if (url !== null && url !== undefined) {
      error = isUrl(url) ? null : "Paste the Lean server's inbox link (it starts with automerge:)";
      if (!error) {
        try {
          project = await askToBuild(repo, handle, { serverUrl: url });
          remember(url);
          await follow();
        } catch (err) {
          error = err.message;
        }
      }
      render();
      return;
    }
    if (ev.target.closest("[data-rebuild]")) {
      try {
        await rebuild(repo, handle);
      } catch (err) {
        error = err.message;
        render();
      }
    }
  });

  let offs = [];
  const follow = async () => {
    for (const off of offs) off();
    offs = [];
    const { server: serverUrl, check } = linksOf(handle.doc());
    // files opened from here look for their project on the server used last: make it this one
    if (serverUrl) remember(serverUrl);
    if (check) project = await repo.find(check).catch(() => null);
    if (serverUrl) server = await repo.find(serverUrl).catch(() => null);
    for (const h of [project, server].filter(Boolean)) {
      h.on("change", render);
      offs.push(() => h.off("change", render));
    }
    render();
  };
  const onFolder = () => {
    const { server: s, check: c } = linksOf(handle.doc());
    if ((s && s !== server?.url) || (c && c !== project?.url)) follow();
    else render();
  };
  handle.on("change", onFolder);
  const clock = setInterval(render, 15_000);
  // a folder that names a server but whose project hasn't been sent to it (made by an agent, say)
  (async () => {
    try {
      if (linksOf(handle.doc()).server) project = await askToBuild(repo, handle);
    } catch (err) {
      error = err.message;
    }
    await follow();
  })();

  return () => {
    handle.off("change", onFolder);
    for (const off of offs) off();
    clearInterval(clock);
    root.remove();
    style.remove();
  };
}
