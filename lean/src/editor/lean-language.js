// Lean 4 highlighting for CodeMirror: comments (nested block comments too),
// strings, numbers, keywords, `#commands`, `sorry`. A tokenizer, not a
// parser: Lean's grammar is extensible, so only Lean itself knows it fully.

import { StreamLanguage } from "@codemirror/language";

const KEYWORDS = new Set(
  (
    "theorem lemma def example structure class instance inductive coinductive where with match fun λ let have show from by do " +
    "if then else at calc namespace section end open import variable variables universe noncomputable private protected public " +
    "abbrev deriving attribute set_option macro macro_rules syntax notation infix infixl infixr prefix postfix mutual partial " +
    "unsafe termination_by decreasing_by return for in mut unless try catch finally extends opaque axiom omit include module " +
    "export elab elab_rules declare_syntax_cat scoped local using suffices obtain rcases rintro intro intros exact apply refine " +
    "simp simp_all rw rwa norm_num ring linarith nlinarith omega positivity decide aesop constructor cases induction rfl trivial " +
    "exists use specialize contradiction exfalso assumption field_simp push_neg gcongr calc_tac congr ext funext unfold split"
  ).split(" "),
);
const TYPES = new Set(["Type", "Sort", "Prop"]);
const ATOMS = new Set(["sorry", "admit", "True", "False", "true", "false"]);

export const leanLanguage = StreamLanguage.define({
  name: "lean4",
  startState: () => ({ depth: 0 }),
  token(stream, state) {
    if (state.depth > 0) {
      // inside /- … -/, which nest
      while (!stream.eol()) {
        if (stream.match("/-")) state.depth++;
        else if (stream.match("-/")) {
          state.depth--;
          if (state.depth === 0) return "comment";
        } else stream.next();
      }
      return "comment";
    }
    if (stream.eatSpace()) return null;
    if (stream.match("--")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match("/-")) {
      state.depth = 1;
      return "comment";
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return "string";
    if (stream.match(/^'(?:[^'\\]|\\.)'/)) return "string";
    if (stream.match(/^#[a-z_]+/)) return "meta";
    if (stream.match(/^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)/)) return "number";
    if (stream.match(/^@\[/)) return "meta";
    const word = stream.match(/^[A-Za-z_À-ɏͰ-Ͽἀ-῿℀-⅏][A-Za-z0-9_'!?À-ɏͰ-Ͽἀ-῿₀-ₜ℀-⅏]*(?:\.[A-Za-z_][A-Za-z0-9_'!?]*)*/);
    if (word) {
      const w = word[0];
      if (KEYWORDS.has(w) || w === "λ") return "keyword";
      if (TYPES.has(w)) return "typeName";
      if (ATOMS.has(w)) return "atom";
      return /^[A-Z]/.test(w) ? "typeName" : "variableName";
    }
    if (stream.match(/^(?::=|=>|->|<-|←|→|↔|∀|∃|λ|⟨|⟩|·|▸|∘|×|⊢)/)) return "operator";
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: "--", block: { open: "/-", close: "-/" } }, closeBrackets: { brackets: ["(", "[", "{", "⟨"] } },
});
