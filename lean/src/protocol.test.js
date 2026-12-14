import { describe, it, expect } from "vitest";
import * as Automerge from "@automerge/automerge";
import {
  textOf,
  initLean,
  linksOf,
  setServer,
  setCheck,
  newCheck,
  sameHeads,
  freshness,
  markChecking,
  writeResult,
  markFailed,
  messageOf,
  offsetOf,
  formatMessages,
  goalsAt,
  newServer,
  subscribe,
  unsubscribe,
  subscriptions,
  daemonOnline,
  ONLINE_MS,
  idOf,
  setProject,
  newProject,
  subscribeProject,
  requestRebuild,
  projectSubscriptions,
  setOpen,
} from "./protocol.js";

// made-up urls: never real documents
const FILE = "automerge:2FakeFakeFakeFakeFakeFakeFak1";
const CHECK = "automerge:3FakeFakeFakeFakeFakeFakeFak2";
const SERVER = "automerge:4FakeFakeFakeFakeFakeFakeFak3";

describe("the text", () => {
  it("reads every way a file keeps its text", () => {
    expect(textOf({ content: "a" })).toBe("a");
    expect(textOf({ content: { val: "b" } })).toBe("b");
    expect(textOf({ content: new TextEncoder().encode("c") })).toBe("c");
    expect(textOf({})).toBe("");
    expect(textOf(undefined)).toBe("");
  });
  it("makes a new Lean file shaped like a file doc", () => {
    const d = {};
    initLean(d, { title: "A.lean", source: "x" });
    expect(d).toEqual({ name: "A.lean", extension: "lean", mimeType: "text/x-lean", content: "x" });
  });
});

describe("links", () => {
  it("keeps a server and a check, and refuses what isn't a url", () => {
    const d = {};
    expect(linksOf(d)).toEqual({ server: null, check: null, project: null });
    setServer(d, SERVER + "#heads");
    setCheck(d, CHECK);
    expect(linksOf(d)).toEqual({ server: SERVER, check: CHECK, project: null });
    expect(() => setServer(d, "nope")).toThrow();
    setServer(d, null);
    expect(linksOf(d).server).toBe(null);
  });
});

describe("a check", () => {
  it("compares heads as sets", () => {
    expect(sameHeads(["a", "b"], ["b", "a"])).toBe(true);
    expect(sameHeads(["a"], ["a", "b"])).toBe(false);
    expect(sameHeads([], [])).toBe(false); // nothing checked is never "the same"
  });

  it("goes waiting → checking → done, and every status has one meaning", () => {
    const c = newCheck(FILE);
    expect(freshness(c, ["h1"])).toBe("none");
    markChecking(c, { heads: ["h1"], now: 1 });
    expect(c.status).toBe("checking");
    expect(freshness(c, ["h1"])).toBe("none"); // checking, but nothing written for h1 yet

    // diagnostics while Lean is still at it: not done
    writeResult(c, { heads: ["h1"], messages: [], processing: [{ from: 3, to: 9 }], now: 2 });
    expect([c.status, freshness(c, ["h1"])]).toEqual(["checking", "current"]);

    // Lean finished but the goals aren't read yet: still not done
    writeResult(c, { heads: ["h1"], messages: [], processing: [], now: 3 });
    expect(c.status).toBe("checking");

    // goals written: done
    writeResult(c, { heads: ["h1"], messages: [], processing: [], goals: { 0: [] }, now: 4 });
    expect(c.status).toBe("done");
    expect(c.checking).toBeUndefined();

    // the text moved on
    expect(freshness(c, ["h2"])).toBe("stale");

    markFailed(c, { error: "boom", now: 5 });
    expect([c.status, c.error]).toEqual(["failed", "boom"]);
    writeResult(c, { heads: ["h2"], messages: [], processing: [], goals: {}, now: 6 });
    expect([c.status, c.error]).toEqual(["done", undefined]);
  });
});

describe("messages", () => {
  it("keeps Lean's full range when it gives one, and names severities", () => {
    const r = (a, b, c, d) => ({ start: { line: a, character: b }, end: { line: c, character: d } });
    expect(messageOf({ severity: 1, message: "e", range: r(1, 2, 1, 3), fullRange: r(1, 0, 2, 0) })).toEqual({ severity: "error", from: { line: 1, character: 0 }, to: { line: 2, character: 0 }, text: "e" });
    expect([2, 3, 4, undefined].map((s) => messageOf({ severity: s, range: r(0, 0, 0, 0) }).severity)).toEqual(["warning", "information", "hint", "information"]);
  });

  it("turns positions into offsets, clamped to the text", () => {
    const t = "ab\ncde\n\nf";
    expect(offsetOf(t, { line: 0, character: 0 })).toBe(0);
    expect(offsetOf(t, { line: 1, character: 2 })).toBe(5);
    expect(offsetOf(t, { line: 1, character: 99 })).toBe(6); // past the line's end: its end
    expect(offsetOf(t, { line: 2, character: 0 })).toBe(7);
    expect(offsetOf(t, { line: 3, character: 1 })).toBe(9);
    expect(offsetOf(t, { line: 99, character: 0 })).toBe(t.length); // past the text: its end
  });

  it("formats messages counting from 1", () => {
    expect(formatMessages([{ severity: "error", from: { line: 0, character: 4 }, to: { line: 0, character: 5 }, text: "x" }])).toBe("1:5 error: x");
  });
});

describe("goals", () => {
  it("are per line; an empty list means the proof is finished there", () => {
    const goals = { 2: ["⊢ p"], 3: [] };
    expect(goalsAt(goals, 2)).toEqual(["⊢ p"]);
    expect(goalsAt(goals, 3)).toEqual([]);
    expect(goalsAt(goals, 4)).toBe(null);
    expect(goalsAt(undefined, 0)).toBe(null);
  });
});

describe("the inbox", () => {
  it("subscribing is idempotent and keyed by the file's id", () => {
    const s = newServer({ title: "t", daemon: {} });
    expect(subscribe(s, { file: FILE, check: CHECK, now: 1 })).toBe(true);
    expect(subscribe(s, { file: FILE + "#x", check: CHECK, now: 2 })).toBe(false);
    expect(Object.keys(s.files)).toEqual([idOf(FILE)]);
    expect(subscriptions(s)).toEqual([{ id: idOf(FILE), file: FILE, check: CHECK, project: null, at: 1, by: null }]);
    unsubscribe(s, FILE);
    expect(subscriptions(s)).toEqual([]);
  });
  it("ignores entries that aren't a file and a check", () => {
    const s = { files: { a: { file: "x", check: CHECK }, b: null, c: { file: FILE } } };
    expect(subscriptions(s)).toEqual([]);
  });
  it("a daemon is online only if it beat recently", () => {
    expect(daemonOnline({ daemon: { heartbeat: 1000 } }, 1000 + ONLINE_MS - 1)).toBe(true);
    expect(daemonOnline({ daemon: { heartbeat: 1000 } }, 1000 + ONLINE_MS)).toBe(false);
    expect(daemonOnline({ daemon: { heartbeat: 0 } }, 1)).toBe(false);
  });
});

describe("the files open in Lean", () => {
  // The daemon writes this from inside its own listener on the inbox, so
  // writing what is already there must make no change, or it never stops.
  // Both key orders: Automerge sorts map keys; the daemon lists them in the
  // order files were opened.
  const A = "2Fake", B = "4Fake";
  const orders = [
    ["sorted", { [A]: { since: 1 }, [B]: { since: 2 } }],
    ["unsorted", { [B]: { since: 2 }, [A]: { since: 1 } }],
  ];
  for (const [name, open] of orders) {
    it(`writing the same files again is no change (${name})`, () => {
      let doc = Automerge.from(newServer({ title: "t", daemon: {} }));
      doc = Automerge.change(doc, (d) => expect(setOpen(d, open)).toBe(true));
      const heads = Automerge.getHeads(doc);
      doc = Automerge.change(doc, (d) => expect(setOpen(d, open)).toBe(false));
      expect(Automerge.getHeads(doc)).toEqual(heads);
      expect(doc.open).toEqual({ [A]: { since: 1 }, [B]: { since: 2 } });
    });
  }
  it("closing, opening and editing are each a change", () => {
    let doc = Automerge.from({ open: { [A]: { since: 1 }, [B]: { since: 2 } } });
    doc = Automerge.change(doc, (d) => expect(setOpen(d, { [B]: { since: 3 }, C: { since: 4 } })).toBe(true));
    expect(doc.open).toEqual({ [B]: { since: 3 }, C: { since: 4 } });
    doc = Automerge.change(doc, (d) => expect(setOpen(d, {})).toBe(true));
    expect(doc.open).toEqual({});
  });
});

describe("projects", () => {
  const FOLDER = "automerge:5FakeFakeFakeFakeFakeFakeFak4";
  it("a file can say which project's folder it is in", () => {
    const d = {};
    setProject(d, FOLDER);
    expect(linksOf(d).project).toBe(FOLDER);
    expect(() => setProject(d, "nope")).toThrow();
  });
  it("a file's inbox entry carries its project, and changing it is a change", () => {
    const s = newServer({ title: "t", daemon: {} });
    subscribe(s, { file: FILE, check: CHECK, now: 1 });
    expect(subscribe(s, { file: FILE, check: CHECK, project: FOLDER, now: 2 })).toBe(true);
    expect(subscriptions(s)[0].project).toBe(FOLDER);
    expect(subscribe(s, { file: FILE, check: CHECK, project: FOLDER, now: 3 })).toBe(false);
  });
  it("a project is asked for once, and asked to build again by a timestamp", () => {
    const s = newServer({ title: "t", daemon: {} });
    const p = newProject(FOLDER);
    expect(p).toMatchObject({ folder: FOLDER, status: "waiting", "@patchwork": { type: "lean-project" } });
    expect(subscribeProject(s, { folder: FOLDER, check: CHECK, now: 1 })).toBe(true);
    expect(subscribeProject(s, { folder: FOLDER + "#h", check: CHECK, now: 2 })).toBe(false);
    requestRebuild(s, FOLDER, 9);
    expect(projectSubscriptions(s)).toEqual([{ id: idOf(FOLDER), folder: FOLDER, check: CHECK, at: 1, rebuild: 9, by: null }]);
  });
});
