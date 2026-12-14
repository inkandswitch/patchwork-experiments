// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { unicodeInput, extends_, longestName, symbolFor } from "./abbreviations.js";

/** Type `keys` one character at a time, as a person would, and return the text. */
function type(keys, start = "") {
  const view = new EditorView({ parent: document.body, state: EditorState.create({ doc: start, selection: { anchor: start.length }, extensions: [unicodeInput] }) });
  for (const ch of keys) {
    const { from, to } = view.state.selection.main;
    const handled = view.state.facet(EditorView.inputHandler).some((h) => h(view, from, to, ch, () => view.state.update({ changes: { from, to, insert: ch } })));
    if (!handled) view.dispatch({ changes: { from, to, insert: ch }, selection: { anchor: from + ch.length } });
  }
  const out = { text: view.state.doc.toString(), cursor: view.state.selection.main.head };
  view.destroy();
  return out;
}

describe("the table", () => {
  it("has the names Lean users type most", () => {
    expect([symbolFor("to"), symbolFor("N"), symbolFor("and"), symbolFor("alpha"), symbolFor("forall"), symbolFor("le")]).toEqual(["→", "ℕ", "∧", "α", "∀", "≤"]);
  });
  it("knows which prefixes can still grow", () => {
    expect(extends_("al")).toBe(true);
    expect(extends_("alpha")).toBe(true);
    expect(extends_("zzzz")).toBe(false);
  });
  it("finds the longest name a typed word starts with", () => {
    expect(longestName("alphab")).toBe("alpha");
    expect(longestName("zzz")).toBe(null);
  });
});

describe("typing", () => {
  it("turns a name into its symbol when a space ends it", () => {
    expect(type("a \\to b").text).toBe("a → b");
    expect(type("\\alpha ").text).toBe("α ");
  });
  it("splits off what follows the longest name", () => {
    expect(type("\\alphab ").text).toBe("αb ");
  });
  it("leaves a backslash alone when no name follows", () => {
    expect(type("\\ ").text).toBe("\\ ");
    expect(type("\\zzz ").text).toBe("\\zzz ");
  });
  it("puts the cursor where a symbol says ($CURSOR)", () => {
    const sym = symbolFor("<>");
    expect(sym).toContain("$CURSOR");
    // `\<>` is complete and nothing longer starts with it, so it turns into ⟨⟩ at once,
    // with the cursor between the brackets: what's typed next goes inside
    const r = type("\\<>a, b");
    expect(r.text).toBe(sym.replace("$CURSOR", "a, b"));
    expect(r.cursor).toBe("⟨a, b".length);
  });
});
