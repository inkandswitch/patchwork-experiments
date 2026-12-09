import { describe, expect, it } from "vitest";
import { PARAM_PREFIX, parameterSpecs, parametersOf, withParameters } from "./parameters.js";
import { compile, makeEvaluator } from "./lang/index.js";

const peg = `// a pair of pegs
let radius = 30mm   // [10:60]
let height = 0.12
let tilt = -15deg; // [-45:5:45]
let gap = radius * 2
let post(dx) = translate(dx, 0, 0, capsule(radius, height))
rotateZ(tilt, union(post(-gap), post(gap)))`;

const plain = (source) => parametersOf(source).map(({ start, end, ...p }) => p);
const field = (source) => {
  const evaluator = makeEvaluator(compile(source).ir);
  return (x, y, z) => evaluator.at(x, y, z);
};

describe("parametersOf: the names a source gives plain numbers", () => {
  it("reads each in the unit it is written in, with its range and step; not a computed value or a function", () => {
    expect(plain(peg)).toEqual([
      { name: "radius", value: 30, unit: "mm", min: 10, max: 60, step: 1 },
      { name: "height", value: 0.12, step: 0.01 },
      { name: "tilt", value: -15, unit: "deg", min: -45, max: 45, step: 5 },
    ]);
  });

  it("says where each value is in the source: its sign and its parentheses with it", () => {
    expect(parametersOf(peg).map((p) => peg.slice(p.start, p.end))).toEqual(["30mm", "0.12", "-15deg"]);
    const odd = "let a = -(5)\nlet b = + 2.50cm\nlet c = (1e-3)\nsphere(a + b + c)";
    expect(parametersOf(odd).map((p) => odd.slice(p.start, p.end))).toEqual(["-(5)", "2.50cm", "(1e-3)"]);
    expect(plain(odd)).toEqual([
      { name: "a", value: -5, step: 1 },
      { name: "b", value: 2.5, unit: "cm", step: 0.01 },
      { name: "c", value: 0.001 },
    ]);
  });

  it("takes a range only from a comment on the value's own line, and only one the value is inside", () => {
    expect(plain("let r = 5 // [1:10]\nsphere(r)")).toEqual([{ name: "r", value: 5, min: 1, max: 10, step: 1 }]);
    expect(plain("let r = 5; // [1:0.5:10]\nsphere(r)")).toEqual([{ name: "r", value: 5, min: 1, max: 10, step: 0.5 }]);
    expect(plain("let r = 5 // [6:10]\nsphere(r)")).toEqual([{ name: "r", value: 5, step: 1 }]);
    expect(plain("let r = 5 // [1:0:10]\nsphere(r)")).toEqual([{ name: "r", value: 5, step: 1 }]);
    expect(plain("let r = 5 // about [1:10]\nsphere(r)")).toEqual([{ name: "r", value: 5, step: 1 }]);
    expect(plain("let r = 5\n// [1:10]\nsphere(r)")).toEqual([{ name: "r", value: 5, step: 1 }]);
    expect(plain("let r = 5 /* [1:10] */\nsphere(r)")).toEqual([{ name: "r", value: 5, step: 1 }]);
    // the next value's comment is the next value's
    expect(plain("let a = 5; let b = 2 // [1:3]\nsphere(a + b)")).toEqual([
      { name: "a", value: 5, step: 1 },
      { name: "b", value: 2, min: 1, max: 3, step: 1 },
    ]);
  });

  it("has none for a name bound twice, or a source that doesn't parse, or no source", () => {
    expect(plain("let a = 1\nlet a = 2\nlet b = 3\nsphere(a)")).toEqual([{ name: "b", value: 3, step: 1 }]);
    expect(plain("let a = 1\nsphere(")).toEqual([]);
    expect(plain("let a = 1 $\nsphere(a)")).toEqual([]);
    expect(plain("let a = 1 /* never closed\nsphere(a)")).toEqual([]);
    expect(plain("sphere(0.2)")).toEqual([]);
    for (const odd of ["", null, undefined, 5, {}]) expect(parametersOf(odd)).toEqual([]);
  });
});

describe("parameterSpecs: as the scene's ParamSpecs", () => {
  it("each a number under a key of its own, labelled with its unit, the source's value its default", () => {
    expect(parameterSpecs(peg)).toEqual([
      { key: "var.radius", label: "radius (mm)", kind: "number", default: 30, min: 10, max: 60, step: 1 },
      { key: "var.height", label: "height", kind: "number", default: 0.12, step: 0.01 },
      { key: "var.tilt", label: "tilt (deg)", kind: "number", default: -15, min: -45, max: 45, step: 5 },
    ]);
    expect(PARAM_PREFIX).toBe("var.");
  });

  it("is the same list for the same source", () => {
    expect(parameterSpecs(peg)).toBe(parameterSpecs(peg));
    expect(parameterSpecs(peg + " ")).not.toBe(parameterSpecs(peg));
    expect(parameterSpecs(undefined)).toEqual([]);
  });
});

describe("withParameters: the source as a placement has it", () => {
  const own = { "var.radius": 30, "var.height": 0.12, "var.tilt": -15 };

  it("is the source itself when every parameter is as the source says, or isn't said", () => {
    for (const params of [own, {}, undefined, null, { resolution: 64, "var.radius": null }]) expect(withParameters(peg, params)).toEqual({ source: peg, set: [] });
  });

  it("writes each changed value where the source's is, in the source's unit, and names it", () => {
    const { source, set } = withParameters(peg, { ...own, "var.tilt": 30, "var.radius": 45 });
    expect(set).toEqual(["radius=45mm", "tilt=30deg"]);
    expect(source).toBe(peg.replace("30mm", "45mm").replace("-15deg", "30deg"));
    // and nothing else moves: the same lines, the same comments
    expect(source.split("\n").length).toBe(peg.split("\n").length);
  });

  it("means what typing that number there would: the field is the same", () => {
    const set = field(withParameters(peg, { "var.radius": 45, "var.height": 0.2, "var.tilt": 0 }).source);
    const typed = field(peg.replace("30mm", "45mm").replace("0.12", "0.2").replace("-15deg", "0deg"));
    const asWritten = field(peg);
    for (const [x, y, z] of [[0, 0, 0], [0.09, 0.05, 0.01], [-0.2, 0.3, 0.1]]) {
      expect(set(x, y, z)).toBe(typed(x, y, z));
      expect(set(x, y, z)).not.toBe(asWritten(x, y, z));
    }
    // signs, parentheses and exponents too
    const odd = "let a = -(5)\nlet b = + 2.50cm\nsphere(a * a * b)";
    const out = withParameters(odd, { "var.a": -1e-7, "var.b": 1e21 });
    expect(out).toEqual({ source: "let a = -1e-7\nlet b = + 1e+21cm\nsphere(a * a * b)", set: ["a=-1e-7", "b=1e+21cm"] });
    expect(() => compile(out.source)).not.toThrow();
    expect(withParameters("let a = -(5)\nsphere(a)", { "var.a": 7 }).source).toBe("let a = 7\nsphere(a)");
  });

  it("holds a value to its parameter the way the scene holds a param to its spec", () => {
    expect(withParameters(peg, { "var.radius": 500 }).set).toEqual(["radius=60mm"]);
    expect(withParameters(peg, { "var.radius": 1 }).set).toEqual(["radius=10mm"]);
    expect(withParameters(peg, { "var.radius": "45" }).set).toEqual(["radius=45mm"]);
    expect(withParameters(peg, { "var.height": -3 }).set).toEqual(["height=-3"]);
    for (const not of [NaN, Infinity, -Infinity, "", "wide", null, {}, [1, 2]]) expect(withParameters(peg, { "var.radius": not })).toEqual({ source: peg, set: [] });
  });

  it("reads only the source's own parameters, and writes only numbers", () => {
    expect(withParameters(peg, { "var.gap": 1, "var.post": 1, "var.nope": 1, radius: 45, "var.": 1 })).toEqual({ source: peg, set: [] });
    const { source } = withParameters(peg, { "var.radius": "45; sphere(9)" });
    expect(source).toBe(peg);
  });
});
