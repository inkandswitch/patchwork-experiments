// A Lean daemon's inbox: is it running, which Lean and Mathlib, which files
// it checks and which it has open in Lean right now.

import css from "./styles.css?inline";
import { daemonOnline, subscriptions } from "../protocol.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const since = (ms) => {
  const s = Math.max(0, ms / 1000);
  return s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
};

export default function ServerTool(handle, element) {
  const style = document.createElement("style");
  style.textContent = css;
  const root = document.createElement("div");
  root.className = "lean";
  element.append(style, root);
  const repo = handle.repo ?? window.repo;
  const names = new Map();
  const nameOf = (url) => {
    if (!names.has(url)) {
      names.set(url, null);
      repo.find(url).then(
        (h) => {
          names.set(url, h.doc()?.name ?? h.doc()?.title ?? "a file");
          render();
        },
        () => names.set(url, "a file that isn't here"),
      );
    }
    return names.get(url) ?? "…";
  };
  const render = () => {
    const s = handle.doc() ?? {};
    const d = s.daemon ?? {};
    const online = daemonOnline(s, Date.now());
    const files = subscriptions(s).sort((a, b) => b.at - a.at);
    const open = s.open ?? {};
    const link = (url) => `<a href="#" data-file="${esc(url)}">${esc(nameOf(url))}</a>`;
    root.innerHTML = `<div class="page">
      <h3>${esc(s.title ?? "Lean server")}</h3>
      <span class="chip"><span class="dot" data-state="${online ? "online" : "idle"}"></span>${online ? "running" : "not running"}</span>
      <table class="figures">
        <tr><td>Machine</td><td>${esc(d.host ?? "–")} (${esc(d.platform ?? "–")})</td></tr>
        <tr><td>Lean</td><td>${esc(d.lean ?? "–")}</td></tr>
        <tr><td>Mathlib</td><td>${esc(d.mathlib?.tag ?? "–")} ${d.mathlib?.rev ? `<span class="hint">${esc(d.mathlib.rev.slice(0, 10))}</span>` : ""}</td></tr>
        <tr><td>Sandboxed</td><td>${d.sandbox === false ? `<span class="bad">no: files it checks can run code on ${esc(d.host ?? "it")}</span>` : d.sandbox ? "yes: no network, no home folder" : "–"}</td></tr>
        <tr><td>Files open at once</td><td>${d.maxOpen ?? "–"}</td></tr>
        <tr><td>Up for</td><td>${online && d.startedAt ? since(Date.now() - d.startedAt) : "–"}</td></tr>
        <tr><td>Last heard from</td><td>${d.heartbeat ? new Date(d.heartbeat).toLocaleString() : "–"}</td></tr>
      </table>
      <h2>Files it checks</h2>
      ${files.length ? `<table class="figures">${files.map((f) => `<tr><td>${link(f.file)}</td><td>${open[f.id] ? "open in Lean" : `<span class="hint">idle</span>`}</td></tr>`).join("")}</table>` : `<div class="hint">none yet</div>`}
      <p class="hint">To have a Lean file checked here, paste this document's link into the file's Server box.</p>
    </div>`;
  };
  root.addEventListener("click", (ev) => {
    const a = ev.target.closest("[data-file]");
    if (!a) return;
    ev.preventDefault();
    element.dispatchEvent(new CustomEvent("patchwork:open-document", { detail: { url: a.dataset.file, toolId: "lean" }, bubbles: true, composed: true }));
  });
  render();
  handle.on("change", render);
  const clock = setInterval(render, 15_000);
  return () => {
    handle.off("change", render);
    clearInterval(clock);
    root.remove();
    style.remove();
  };
}
