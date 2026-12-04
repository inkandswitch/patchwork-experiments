// A Lean file: the text (collaborative, CodeMirror), and beside it what Lean
// says: the goal at the cursor's line, the messages there, and every message
// in the file. Lean itself runs on a daemon (daemon/leand.mjs) that the file
// names as its server; the results arrive in the file's check doc.

import css from "./styles.css?inline";
import { EditorState, StateEffect, StateField, RangeSetBuilder } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, Decoration } from "@codemirror/view";
import { history, historyKeymap, defaultKeymap, indentWithTab } from "@codemirror/commands";
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, indentOnInput } from "@codemirror/language";
import { setDiagnostics, lintGutter } from "@codemirror/lint";
import { automergeSyncPlugin } from "@automerge/automerge-codemirror";
import { leanLanguage } from "../editor/lean-language.js";
import { unicodeInput } from "../editor/abbreviations.js";
import { linksOf, textOf, editableText, freshness, goalsAt, offsetOf, daemonOnline, isUrl } from "../protocol.js";
import { askToCheck, projectOf } from "../model.js";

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
    /* private window: fine */
  }
};

// lines Lean is still working on, shaded
const setProcessing = StateEffect.define();
const processingField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) if (e.is(setProcessing)) return e.value;
    return deco.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});
const PROCESSING = Decoration.line({ class: "lean-processing" });

export default function LeanTool(handle, element) {
  const style = document.createElement("style");
  style.textContent = css;
  const root = document.createElement("div");
  root.className = "lean";
  root.innerHTML = `
    <div class="bar">
      <span class="name"></span>
      <span class="project"></span>
      <span class="status"></span>
      <span class="server"></span>
    </div>
    <div class="connect" hidden></div>
    <div class="body">
      <div class="editor"></div>
      <aside class="side">
        <section class="goals"><h2>Goal</h2><div class="content"></div></section>
        <section class="here"><h2>Messages here</h2><div class="content"></div></section>
        <section class="all"><h2>All messages</h2><div class="content"></div></section>
      </aside>
    </div>`;
  element.append(style, root);
  const $ = (sel) => root.querySelector(sel);
  const repo = handle.repo ?? window.repo;

  let check = null; // the check doc's handle
  let server = null; // the server's handle
  let cursorLine = 0;
  let error = null;

  // ------------------------------------------------------------ editor
  const doc = handle.doc() ?? {};
  const editable = editableText(doc);
  const view = new EditorView({
    parent: $(".editor"),
    state: EditorState.create({
      doc: textOf(doc),
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        indentOnInput(),
        bracketMatching(),
        unicodeInput,
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        leanLanguage,
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        lintGutter(),
        processingField,
        EditorView.lineWrapping,
        ...(editable ? [automergeSyncPlugin({ handle, path: ["content"] })] : [EditorState.readOnly.of(true)]),
        EditorView.updateListener.of((u) => {
          if (!u.selectionSet && !u.docChanged) return;
          const line = u.state.doc.lineAt(u.state.selection.main.head).number - 1;
          if (line !== cursorLine || u.docChanged) {
            cursorLine = line;
            renderSide();
          }
        }),
      ],
    }),
  });

  // ------------------------------------------------------------ results into the editor
  const showResults = () => {
    const c = check?.doc();
    const text = view.state.doc.toString();
    const fresh = freshness(c, handle.heads?.());
    const diags = (c?.messages ?? []).map((m) => {
      const from = offsetOf(text, m.from);
      const to = Math.max(from, offsetOf(text, m.to));
      return { from, to: to === from ? Math.min(text.length, from + 1) : to, severity: m.severity === "information" ? "info" : m.severity, message: m.text, source: fresh === "current" ? "Lean" : "Lean (earlier text)" };
    });
    const b = new RangeSetBuilder();
    if (c?.status === "checking" && fresh === "current") {
      for (const p of c.processing ?? []) {
        for (let l = p.from; l <= p.to && l < view.state.doc.lines; l++) {
          const line = view.state.doc.line(l + 1);
          b.add(line.from, line.from, PROCESSING);
        }
      }
    }
    view.dispatch(setDiagnostics(view.state, diags), { effects: setProcessing.of(b.finish()) });
  };

  // ------------------------------------------------------------ the side panel
  const renderSide = () => {
    const c = check?.doc();
    const fresh = freshness(c, handle.heads?.());
    const goals = goalsAt(c?.goals, cursorLine);
    const goalBox = $(".goals .content");
    if (!c || fresh === "none") goalBox.innerHTML = `<div class="hint">Goals appear here once Lean has checked the file.</div>`;
    else if (goals === null) goalBox.innerHTML = `<div class="hint">No goal at the end of line ${cursorLine + 1}${c.status === "checking" ? " (yet)" : ""}.</div>`;
    else if (goals.length === 0) goalBox.innerHTML = `<div class="done">No goals: the proof is finished here.</div>`;
    else goalBox.innerHTML = goals.map((g) => `<pre class="goal">${esc(g)}</pre>`).join("");
    if (fresh === "stale" && goals) goalBox.insertAdjacentHTML("afterbegin", `<div class="hint">From an earlier version of the text.</div>`);

    const msgs = c?.messages ?? [];
    const here = msgs.filter((m) => m.from.line <= cursorLine && cursorLine <= m.to.line);
    $(".here .content").innerHTML = here.length ? here.map((m) => msgHtml(m, false)).join("") : `<div class="hint">Nothing on line ${cursorLine + 1}.</div>`;
    $(".all .content").innerHTML = msgs.length ? msgs.map((m) => msgHtml(m, true)).join("") : `<div class="hint">${c?.status === "done" && fresh === "current" ? "None." : "—"}</div>`;
  };
  const msgHtml = (m, jump) =>
    `<div class="msg ${esc(m.severity)}">${jump ? `<a href="#" data-line="${m.from.line}" data-ch="${m.from.character}">line ${m.from.line + 1}</a> ` : ""}<span class="sev">${esc(m.severity === "information" ? "info" : m.severity)}</span><pre>${esc(m.text)}</pre></div>`;
  root.addEventListener("click", (ev) => {
    const a = ev.target.closest("[data-line]");
    if (a) {
      ev.preventDefault();
      const text = view.state.doc.toString();
      const pos = offsetOf(text, { line: +a.dataset.line, character: +a.dataset.ch });
      view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
      view.focus();
      return;
    }
    const use = ev.target.closest("[data-use]");
    if (use) connect(use.dataset.use);
    if (ev.target.closest("[data-connect]")) connect($(".connect input").value.trim());
    if (ev.target.closest("[data-change-server]")) {
      showConnect = true;
      renderBar();
    }
  });

  // ------------------------------------------------------------ the bar: name, status, server
  let showConnect = false;
  const renderBar = () => {
    const d = handle.doc() ?? {};
    const { server: serverUrl } = linksOf(d);
    $(".name").textContent = d.name || d.title || "Untitled.lean";
    const cp = check?.doc();
    $(".project").innerHTML = linksOf(d).project ? `<span class="hint">in a Lean project${cp?.daemon?.lean ? ` · Lean ${esc(cp.daemon.lean)}` : ""}${cp?.daemon?.mathlib ? ` · Mathlib ${esc(cp.daemon.mathlib)}` : ""}</span>` : "";
    const s = server?.doc();
    const online = s && daemonOnline(s, Date.now());
    $(".server").innerHTML = serverUrl
      ? `<span class="chip"><span class="dot" data-state="${online ? "online" : "idle"}"></span>${esc(s?.title ?? "Lean server")}${
          // a project's file is checked with the project's Lean (shown beside the name), not the server's own
          linksOf(d).project ? "" : `${s?.daemon?.lean ? ` · Lean ${esc(s.daemon.lean)}` : ""}${s?.daemon?.mathlib ? ` · Mathlib ${esc(s.daemon.mathlib.tag ?? String(s.daemon.mathlib.rev ?? "").slice(0, 8))}` : ""}`
        }${online ? "" : " · not running"}</span> <button class="link" data-change-server>change</button>`
      : "";
    const c = check?.doc();
    const fresh = freshness(c, handle.heads?.());
    const errors = (c?.messages ?? []).filter((m) => m.severity === "error").length;
    const warnings = (c?.messages ?? []).filter((m) => m.severity === "warning").length;
    let status = "";
    if (error) status = `<span class="bad">${esc(error)}</span>`;
    else if (!serverUrl) status = `<span class="hint">not checked: no Lean server</span>`;
    else if (c?.status === "failed") status = `<span class="bad">Lean failed: ${esc(c.error ?? "")}</span>`;
    else if (!online && fresh !== "current") status = `<span class="hint">waiting for the server${fresh === "stale" ? " (showing an earlier check)" : ""}</span>`;
    else if (fresh !== "current" || c?.status === "checking") {
      const p = (c?.processing ?? [])[0];
      status = `<span class="busy">checking${p && fresh === "current" ? ` line ${p.from + 1}` : ""}…</span>`;
    } else if (errors) status = `<span class="bad">${errors} error${errors > 1 ? "s" : ""}</span>${warnings ? `, ${warnings} warning${warnings > 1 ? "s" : ""}` : ""}`;
    else status = `<span class="good">✓ no errors</span>${warnings ? `, ${warnings} warning${warnings > 1 ? "s" : ""}` : ""}`;
    $(".status").innerHTML = status;

    const box = $(".connect");
    const need = !serverUrl || showConnect;
    box.hidden = !need;
    if (need && !box.dataset.shown) {
      box.dataset.shown = "1";
      const last = remembered();
      box.innerHTML = `
        <p>Lean runs on a <b>Lean server</b>: a daemon on your machine or another, with Lean and all of Mathlib.
        Start one with <code>lean/daemon/setup.sh</code> once, then <code>lean/daemon/start.sh</code>; it prints its inbox link.</p>
        <div class="row"><input placeholder="automerge:… (the server's inbox link)" value="${esc(serverUrl ?? "")}"><button data-connect>Check with this server</button></div>
        ${last && last !== serverUrl ? `<div class="row"><button data-use="${esc(last)}">Use the server you used last</button></div>` : ""}`;
    } else if (!need) delete box.dataset.shown;
  };

  const connect = async (url) => {
    error = null;
    if (!isUrl(url)) {
      error = "Paste the Lean server's inbox link (it starts with automerge:)";
      renderBar();
      return;
    }
    try {
      check = await askToCheck(repo, handle, { serverUrl: url });
      remember(url);
      showConnect = false;
      await follow();
    } catch (err) {
      error = err.message;
    }
    renderBar();
  };

  // ------------------------------------------------------------ following the check and the server
  let offCheck = () => {};
  let offServer = () => {};
  const follow = async () => {
    const { server: serverUrl, check: checkUrl } = linksOf(handle.doc());
    if (checkUrl && check?.url !== checkUrl) {
      offCheck();
      check = await repo.find(checkUrl).catch(() => null);
      if (check) {
        const on = () => {
          showResults();
          renderSide();
          renderBar();
        };
        check.on("change", on);
        offCheck = () => check.off("change", on);
      }
    }
    if (serverUrl && server?.url !== serverUrl) {
      offServer();
      server = await repo.find(serverUrl).catch(() => null);
      if (server) {
        server.on("change", renderBar);
        offServer = () => server.off("change", renderBar);
      }
    }
    showResults();
    renderSide();
    renderBar();
  };
  const onFile = () => {
    renderBar();
    renderSide();
    const { server: s, check: c } = linksOf(handle.doc());
    if ((s && s !== server?.url) || (c && c !== check?.url)) follow();
  };
  handle.on("change", onFile);
  const clock = setInterval(renderBar, 15_000);

  // a file that names a server but hasn't been sent to it yet (made by an agent, or before its check existed)
  // A file in a Lean project's folder is checked with that project (its Lean,
  // its modules): find out whether it is in one, on its server or the one used last.
  (async () => {
    try {
      const links = linksOf(handle.doc());
      const serverUrl = links.server ?? remembered();
      let project = links.project;
      if (!project && serverUrl) project = (await projectOf(repo, serverUrl, handle.url).catch(() => null))?.folder ?? null;
      if (editable && (links.server || project)) check = await askToCheck(repo, handle, { serverUrl: links.server ? undefined : serverUrl, project: project ?? undefined });
    } catch (err) {
      error = err.message;
    }
    await follow();
  })();

  return () => {
    handle.off("change", onFile);
    offCheck();
    offServer();
    clearInterval(clock);
    view.destroy();
    root.remove();
    style.remove();
  };
}
