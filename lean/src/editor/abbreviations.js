// Lean's Unicode input, as in its VS Code extension: type `\` and a name,
// and the name turns into its symbol (`\to` → `→`, `\N` → `ℕ`, `\and` → `∧`).
// The table is the extension's own (abbreviations.json, Apache-2.0, from
// leanprover/vscode-lean4's lean4-unicode-input).
//
// A name turns into its symbol when you type something that can't continue
// any name (a space, a bracket, …), when no longer name starts with what you
// typed, or on Tab. A symbol with `$CURSOR` in it (like `\<>` → `⟨⟩`) puts
// the cursor there.

import { EditorSelection } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import TABLE from "./abbreviations.json";

const KEYS = Object.keys(TABLE).sort();

/** Whether any name starts with `prefix`. */
export function extends_(prefix, keys = KEYS) {
  // binary search for the first key >= prefix
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] < prefix) lo = mid + 1;
    else hi = mid;
  }
  return lo < keys.length && keys[lo].startsWith(prefix);
}

/** How many names start with `prefix` (stops counting at 2). */
function startsWithCount(prefix) {
  let n = 0;
  for (const k of KEYS) {
    if (k.startsWith(prefix)) n++;
    if (n > 1) return n;
  }
  return n;
}

/** The symbol for `name`, or null. */
export const symbolFor = (name, table = TABLE) => (Object.hasOwn(table, name) ? table[name] : null);

/**
 * The longest name that `typed` starts with, for when `typed` itself isn't
 * one (`\alphab` → `α` + `b`).
 */
export function longestName(typed, table = TABLE) {
  for (let n = typed.length; n > 0; n--) if (Object.hasOwn(table, typed.slice(0, n))) return typed.slice(0, n);
  return null;
}

/** The `\name` right before `pos`, if there is one: { from, name }. */
function pendingAt(state, pos) {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const m = /\\([^\s\\]*)$/.exec(before);
  return m ? { from: pos - m[0].length, name: m[1] } : null;
}

/** A transaction spec replacing `\name` (from…to) with its symbol, then `after`. */
function replacement(from, to, name, after = "") {
  const sym = symbolFor(name);
  const rest = sym.includes("$CURSOR") ? sym.split("$CURSOR") : [sym, ""];
  const insert = rest[0] + rest[1] + after;
  const cursor = from + rest[0].length + (rest[1] ? 0 : after.length);
  return { changes: { from, to, insert }, selection: EditorSelection.cursor(cursor), userEvent: "input.abbreviation" };
}

const onInput = EditorView.inputHandler.of((view, from, to, text) => {
  if (from !== to || view.state.selection.ranges.length > 1) return false;
  const p = pendingAt(view.state, from);
  if (!p || !p.name.length) return false;
  const grown = p.name + text;
  if (extends_(grown)) {
    // still a name in progress; finish it now if it's complete and nothing longer starts with it
    if (symbolFor(grown) && startsWithCount(grown) === 1) {
      view.dispatch(replacement(p.from, to, grown));
      return true;
    }
    return false;
  }
  const name = symbolFor(p.name) ? p.name : longestName(p.name);
  if (!name) return false;
  // `\alphab` + space → `α` + `b` + space
  const leftover = p.name.slice(name.length);
  view.dispatch(replacement(p.from, to, name, leftover + text));
  return true;
});

const onTab = keymap.of([
  {
    key: "Tab",
    run(view) {
      const { from, to } = view.state.selection.main;
      if (from !== to) return false;
      const p = pendingAt(view.state, from);
      const name = p && (symbolFor(p.name) ? p.name : longestName(p.name));
      if (!name) return false;
      view.dispatch(replacement(p.from, to, name, p.name.slice(name.length)));
      return true;
    },
  },
]);

export const unicodeInput = [onInput, onTab];
