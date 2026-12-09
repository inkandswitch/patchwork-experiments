// A surface's own parameters: the names its source gives a plain number
// (`let radius = 30mm`), so that a placement in a scene can set them without
// the source changing (scene-source.js: they are the provider's params(doc),
// and a placement's values are written over the source's for its build).
//
// - A parameter is a `let name = number`, with or without a unit and a sign.
//   A computed value (`let gap = radius / 4`) isn't one, nor is a function
//   (`let post(dx) = …`).
// - It is set in the unit it is written in: `30mm` is 30, and its label says
//   mm. What a placement sets keeps that unit.
// - A comment after it on its line gives it a range, as OpenSCAD's Customizer
//   has it: `// [min:max]` or `// [min:step:max]`, in the same unit. One the
//   value itself isn't inside is not taken. Without one the number is free,
//   stepped by the precision it is written to.
// - A source that doesn't parse has none.
//
// Pure: no DOM. Nothing is evaluated: a placement's value reaches the
// language as a number literal this module writes, in the place of the
// source's own.

import { parse } from "./lang/parse.js";
import { tokenize } from "./lang/tokenize.js";

/** A parameter's key among a placement's params: apart from the provider's own (`resolution`…), whatever a source names its values. */
export const PARAM_PREFIX = "var.";

const NUMERIC = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const ANNOTATION = /^\/\/\s*\[(.*)\]\s*$/;

/** The step a number is written to: 1 for "40", 0.01 for "0.25"; none for an exponent. */
function precisionOf(text) {
  const m = /^\d*(?:\.(\d+))?$/.exec(text);
  if (!m) return undefined;
  return m[1] ? Number(`1e-${m[1].length}`) : 1;
}

/** What a `// [...]` comment says of a parameter's range, if its value is inside it. */
function ranged(p, inner) {
  const parts = inner.split(":").map((s) => s.trim());
  if ((parts.length !== 2 && parts.length !== 3) || !parts.every((s) => NUMERIC.test(s))) return p;
  const nums = parts.map(Number);
  const min = nums[0];
  const max = nums[nums.length - 1];
  if (!(min <= p.value && p.value <= max) || (nums.length === 3 && !(nums[1] > 0))) return p;
  const step = nums.length === 3 ? nums[1] : p.step;
  return { ...p, min, max, ...(step !== undefined ? { step } : {}) };
}

/**
 * The parameters a source declares, in its order (the header says which those are).
 * @param {string} source
 * @returns {{ name: string, value: number, unit?: string, min?: number, max?: number, step?: number, start: number, end: number }[]}
 *   value: as written, in its own unit; start, end: where the value is in the source
 */
export function parametersOf(source) {
  const src = String(source ?? "");
  let tokens;
  let program;
  try {
    tokens = tokenize(src, { comments: true });
    program = parse(tokens.filter((t) => t.type !== "comment"));
  } catch {
    return [];
  }
  const count = new Map();
  for (const b of program.bindings) count.set(b.name, (count.get(b.name) ?? 0) + 1);
  const out = [];
  for (const b of program.bindings) {
    if (b.params || b.value.kind !== "num" || count.get(b.name) !== 1) continue;
    // the literal itself (the value's span also holds its sign, and any parentheses)
    const at = tokens.findIndex((t) => t.type === "num" && t.start >= b.value.start && t.end <= b.value.end);
    const tok = tokens[at];
    if (!tok) continue;
    const digits = src.slice(tok.start, tok.end - (tok.unit?.length ?? 0));
    const written = Number(digits);
    if (!Number.isFinite(written)) continue;
    const step = precisionOf(digits);
    let param = {
      name: b.name,
      value: b.value.value < 0 ? -written : written,
      ...(tok.unit ? { unit: tok.unit } : {}),
      ...(step !== undefined ? { step } : {}),
      start: b.value.start,
      end: b.value.end,
    };
    // what the rest of its line says of it: a comment, after the value and any ";"
    const next = tokens.slice(at + 1).find((t) => t.start >= b.value.end && t.type !== ";");
    if (next?.type === "comment" && !src.slice(b.value.end, next.start).includes("\n")) {
      const says = ANNOTATION.exec(next.value.trim());
      if (says) param = ranged(param, says[1]);
    }
    out.push(param);
  }
  return out;
}

const specOf = (p) => ({
  key: PARAM_PREFIX + p.name,
  label: p.unit ? `${p.name} (${p.unit})` : p.name,
  kind: "number",
  default: p.value,
  ...(p.min !== undefined ? { min: p.min } : {}),
  ...(p.max !== undefined ? { max: p.max } : {}),
  ...(p.step !== undefined ? { step: p.step } : {}),
});

// read often for the same source (the scene asks again whenever it looks at a placement)
const lastSpecs = new Map();

/** A source's parameters as the scene's ParamSpecs, their defaults what the source says. */
export function parameterSpecs(source) {
  const src = String(source ?? "");
  let specs = lastSpecs.get(src);
  if (!specs) {
    specs = parametersOf(src).map(specOf);
    lastSpecs.set(src, specs);
    while (lastSpecs.size > 8) lastSpecs.delete(lastSpecs.keys().next().value);
  }
  return specs;
}

/**
 * A stored value as a parameter's number, held to it the way the scene holds
 * a param to its ParamSpec: into its range. Null when it isn't a number,
 * which leaves the source's own.
 */
function held(p, raw) {
  const n = Number(raw);
  if (raw === null || raw === "" || !Number.isFinite(n)) return null;
  return Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, n));
}

/**
 * The source as a placement has it: each parameter its params set to
 * something other than the source does, written in the source's place, in
 * the source's unit. `set` names those (`radius=45mm`); with none, `source`
 * is the source itself. Only the source's own parameters are read from
 * `params`, and each is written as a number.
 * @param {string} source
 * @param {Record<string, unknown> | null | undefined} params
 * @returns {{ source: string, set: string[] }}
 */
export function withParameters(source, params) {
  const src = String(source ?? "");
  const changes = [];
  for (const p of parametersOf(src)) {
    const raw = params?.[PARAM_PREFIX + p.name];
    if (raw === undefined) continue;
    const value = held(p, raw);
    if (value === null || value === p.value) continue;
    changes.push({ p, text: `${String(value)}${p.unit ?? ""}` });
  }
  if (!changes.length) return { source: src, set: [] };
  // last first, so the places before it stay where they are
  let out = src;
  for (const { p, text } of [...changes].sort((a, b) => b.p.start - a.p.start)) out = out.slice(0, p.start) + text + out.slice(p.end);
  return { source: out, set: changes.map(({ p, text }) => `${p.name}=${text}`) };
}
