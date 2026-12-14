// The agent's Lean tool: the same writes a person makes in the tool (text,
// server, check doc, inbox entry: src/model.js), then wait for the daemon's
// answer in the check doc and report it as text.

import { updateText } from "@automerge/automerge";
import { askToCheck, projectOf } from "./model.js";
import { LEAN_TYPE, linksOf, textOf, editableText, freshness, formatMessages, isUrl, bare } from "./protocol.js";
import { MAX_WAIT_SECONDS } from "./agent-meta.js";

const urlOf = (v, field, what) => {
  if (!isUrl(v)) throw new Error(`\`${field}\` is the automerge: URL of ${what}, not ${JSON.stringify(v)}.`);
  return bare(v);
};

/** Wait until the check is about `heads` and finished, or the time is up. */
export function waitForCheck(check, fileHandle, ms) {
  return new Promise((resolve) => {
    const settled = () => {
      const c = check.doc();
      return freshness(c, fileHandle.heads()) === "current" && (c.status === "done" || c.status === "failed");
    };
    if (settled()) return resolve(true);
    const on = () => {
      if (!settled()) return;
      clearTimeout(t);
      check.off("change", on);
      fileHandle.off("change", on);
      resolve(true);
    };
    const t = setTimeout(() => {
      check.off("change", on);
      fileHandle.off("change", on);
      resolve(false);
    }, ms);
    check.on("change", on);
    fileHandle.on("change", on);
  });
}

/** The check as text for an agent. */
export function report(fileUrl, check, fileText, { done, withGoals = true }) {
  const c = check.doc() ?? {};
  const lines = [`File: ${fileUrl}`];
  if (!done) {
    const p = (c.processing ?? [])[0];
    lines.push(`Still checking${p ? ` (Lean is at line ${p.from + 1})` : ""}: call lean_check again with this file and no source to wait more.`);
  } else if (c.status === "failed") lines.push(`Lean failed: ${c.error ?? "no reason given"}`);
  const msgs = c.messages ?? [];
  const errors = msgs.filter((m) => m.severity === "error").length;
  if (done && c.status === "done") lines.push(errors ? `${errors} error${errors > 1 ? "s" : ""}.` : "No errors.");
  if (msgs.length) lines.push("", "Messages:", formatMessages(msgs));
  if (withGoals && c.goals && Object.keys(c.goals).length) {
    const text = fileText.split("\n");
    const g = Object.entries(c.goals)
      .map(([l, goals]) => [Number(l), goals])
      .sort((a, b) => a[0] - b[0])
      .map(([l, goals]) => `after line ${l + 1} (${(text[l] ?? "").trim().slice(0, 60)}): ${goals.length ? goals.join("\n---\n") : "no goals"}`);
    lines.push("", "Goals:", ...g);
  }
  if (c.daemon) lines.push("", `Checked by Lean ${c.daemon.lean ?? "?"} with Mathlib ${c.daemon.mathlib ?? "?"} on ${c.daemon.host ?? "?"}.`);
  return lines.join("\n");
}

export const checkTool = {
  async execute(input, ctx) {
    const wait = Math.min(MAX_WAIT_SECONDS, Math.max(1, Number(input.wait_seconds ?? 180))) * 1000;
    const serverUrl = input.server === undefined || input.server === "" ? undefined : urlOf(input.server, "server", "a Lean server's inbox");
    if (input.source !== undefined && typeof input.source !== "string") throw new Error("`source` is the file's whole text, a string.");
    let handle;
    let made = null;
    if (input.file) {
      const url = urlOf(input.file, "file", "a Lean file");
      handle = await ctx.repo.find(url);
      if (input.source !== undefined && !editableText(handle.doc())) throw new Error("That file's text isn't editable text (it's stored as bytes), so `source` can't be written into it.");
    } else {
      if (input.source === undefined) throw new Error("Give `source` (the Lean code) to make a new file, or `file` to check an existing one.");
      if (!serverUrl) throw new Error("A new Lean file needs `server`: the inbox URL of a Lean server.");
      const name = input.title ? String(input.title).trim().slice(0, 200) : "Untitled.lean";
      handle = await ctx.repo.create2({ "@patchwork": { type: LEAN_TYPE }, name, extension: "lean", mimeType: "text/x-lean", content: "" });
      made = { url: handle.url, name, kind: LEAN_TYPE };
      if (input.folder) {
        const folder = await ctx.repo.find(urlOf(input.folder, "folder", "a folder"));
        if (!Array.isArray(folder.doc()?.docs)) throw new Error(`${input.folder} is not a folder.`);
        folder.change((f) => void f.docs.push({ name, type: LEAN_TYPE, url: handle.url }));
      }
    }
    if (input.source !== undefined && input.source !== textOf(handle.doc())) handle.change((d) => updateText(d, ["content"], input.source));
    if (!serverUrl && !linksOf(handle.doc()).server) throw new Error("This file has no Lean server: give `server`, a Lean server's inbox URL.");
    // a file in a Lean project's folder is checked with that project (its Lean, its modules)
    let project = linksOf(handle.doc()).project ?? undefined;
    if (!project && !made) project = (await projectOf(ctx.repo, serverUrl ?? linksOf(handle.doc()).server, handle.url).catch(() => null))?.folder;
    const check = await askToCheck(ctx.repo, handle, { serverUrl, project, by: ctx?.sessionUrl ? `agent ${ctx.sessionUrl}` : "agent" });
    const done = await waitForCheck(check, handle, wait);
    const text = report(handle.url, check, textOf(handle.doc()), { done, withGoals: input.goals !== false });
    return made ? { text, doc: made } : text;
  },
  summarize(input) {
    return input.file ? `Check ${input.file} with Lean` : `Check new Lean file ${input.title ?? ""}`.trim();
  },
};
