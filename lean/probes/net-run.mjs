// End to end through the real sync server, as an agent would: a fresh peer
// (nothing stored) makes a Lean file, sends it to a running daemon's inbox,
// waits for Lean's answer, then edits the file and waits again.
//
//   node probes/net-run.mjs <inbox url> [--sync wss://…] [--wait 900]
//
// Start the daemon first (daemon/start.sh); it prints the inbox url.

import { checkTool } from "../src/agent-tools.js";

const args = process.argv.slice(2);
const inbox = args.find((a) => a.startsWith("automerge:"));
if (!inbox) {
  console.error("usage: node probes/net-run.mjs <inbox url> [--sync wss://…] [--wait seconds]");
  process.exit(2);
}
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const SYNC = opt("--sync", "wss://subduction.sync.inkandswitch.com");
const WAIT = Number(opt("--wait", 900));

const { Repo, initSubduction } = await import("@automerge/automerge-repo");
await initSubduction();
const repo = new Repo({ network: [], subductionWebsocketEndpoints: [SYNC] });
const ctx = { repo };
const t0 = Date.now();
const T = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
let failures = 0;
const expect = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const source = `import Mathlib

theorem two_add_two : (2 : ℕ) + 2 = 4 := by
  norm_num

example (p q : Prop) (hp : p) (hq : q) : p ∧ q := by
  constructor
  · exact hp
  · exact hq

#eval (List.range 5).map (· ^ 2)

example : (1 : ℕ) = 2 := by
  simp
`;

console.log(`${T()} making a Lean file and asking for a check (the first one loads Mathlib)…`);
const first = await checkTool.execute({ source, server: inbox, title: "Probe.lean", wait_seconds: WAIT }, ctx);
const text1 = typeof first === "string" ? first : first.text;
const file = typeof first === "string" ? null : first.doc.url;
console.log(`${T()}\n${text1}\n`);
expect(!/Still checking/.test(text1), "Lean finished within the wait");
expect(/11:1 information: \[0, 1, 4, 9, 16\]/.test(text1), "#eval's output came back as a message on line 11");
expect(/13:\d+ error:/.test(text1), "the false example is an error on line 13");
expect(/1 error\./.test(text1), "exactly one error");
expect(/after line 7 \(· exact hp\): case right/.test(text1) || /case right/.test(text1), "goals came back (case right after the first bullet)");

console.log(`${T()} fixing the false example (an edit: Lean keeps Mathlib loaded)…`);
const t1 = Date.now();
const second = await checkTool.execute({ file, source: source.replace("(1 : ℕ) = 2", "(1 : ℕ) = 1"), wait_seconds: 120 }, ctx);
console.log(`${T()}\n${second}\n`);
expect(/No errors\./.test(second), "no errors after the fix");
expect(Date.now() - t1 < 60_000, `the edit was checked in ${((Date.now() - t1) / 1000).toFixed(1)} s (under a minute)`);

console.log(`file: ${file}`);
console.log(failures ? `${failures} FAILED` : "all passed");
await new Promise((r) => setTimeout(r, 2000)); // let the last writes reach the server
process.exit(failures ? 1 : 0);
