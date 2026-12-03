// Tasks on Cloudflare, through the real sync server: this process makes a
// queue, adds it to the settings document of a pool's Durable Object
// (src/cloudflare/host.ts, run by `wrangler dev` or deployed), as a person
// would in Patchwork, and asks that queue for work from a Repo of its own through dist-node/task-client.mjs, the way a tool on any
// machine would ask. Each task's code runs in a Dynamic Worker facet.
//
//   (in tasks/) pnpm build:node && pnpm build:cloudflare
//   (in tasks/cloudflare/) wrangler dev --port 8787
//   (in tasks/) node probes/cloudflare-run.mjs [--url http://localhost:8787] [--key dev-key] [--pool probe]
//
// The task code is in data: URLs and in a scratch package made here in
// automerge (a pushwork-shaped folder doc), whose entry imports a neighbour.
// Nothing is published. Each check prints one line with what was observed.
import { Repo, initSubduction } from "@automerge/automerge-repo-node";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n, d = null) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : d;
};
const URL_ = arg("--url", "http://localhost:8787");
const KEY = arg("--key", process.env.POOL_KEY ?? "dev-key");
const SYNC = arg("--sync", "wss://subduction.sync.inkandswitch.com");
const { run, ask, cancel, watch, findWhenThere, QUEUE_DATATYPE_ID } = await import(join(ROOT, "dist-node/task-client.mjs"));

const code = (text) => `data:text/javascript,${encodeURIComponent(text)}`;
const within = (ms, promise, what) =>
  Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: nothing in ${ms / 1000} s`)), ms))]);

let failed = 0;
const check = async (n, what, fn) => {
  const t = Date.now();
  try {
    const seen = await fn();
    console.log(`ok   ${n} ${what} (${Date.now() - t} ms): ${seen}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${n} ${what} (${Date.now() - t} ms): ${error?.message ?? error}`);
  }
};

await initSubduction();
const repo = new Repo({ network: [], subductionWebsocketEndpoints: [SYNC] });
// one name, forgotten at the end: a pool wakes every 30 s until it is forgotten
const pool = arg("--pool", "probe");
const status = async () => {
  const response = await fetch(`${URL_}/pools/${pool}`, { headers: { authorization: `Bearer ${KEY}` } });
  if (!response.ok) throw new Error(`status: ${response.status} ${await response.text()}`);
  return response.json();
};
const until = async (ms, test, what) => {
  const t = Date.now();
  for (;;) {
    const seen = await status();
    if (test(seen)) return seen;
    if (Date.now() - t > ms) throw new Error(`${what}: not in ${ms / 1000} s (it serves ${JSON.stringify(seen.queues)})`);
    await new Promise((r) => setTimeout(r, 500));
  }
};

const first = await status();
const settings = await within(30000, findWhenThere(repo, first.settings), "the pool's settings reaching this machine");
const Q = repo.create({ "@patchwork": { type: QUEUE_DATATYPE_ID }, title: `probe ${pool}`, jobs: {} }).url;
settings.change((doc) => (doc.queues[Q] = true));
const serving = await until(30000, (seen) => seen.queues.includes(Q), "the pool serving the queue added to its settings");
console.log(`pool ${serving.id} (${serving.has.join(", ")}), settings ${first.settings}, serves ${Q}`);
const said = settings.doc().pool;
console.log(`it says of itself: ${said ? `${said.where}, ${said.slots} slots, has ${said.has.join(", ")}` : "nothing yet"}`);

await check(1, "a value comes back", async () => {
  const got = await within(60000, run(repo, Q, { importUrl: code("export default (input) => input.a + input.b"), input: { a: 2, b: 3 } }), "the sum");
  if (got !== 5) throw new Error(`got ${JSON.stringify(got)}`);
  return `2 + 3 = ${got}`;
});

await check(2, "it writes through its pipe, with Automerge by bare name", async () => {
  const doc = repo.create({ text: "" });
  const appender = code(`
    import { splice } from '@automerge/automerge';
    export default async ({ doc, pieces }, ctx) => {
      const handle = await ctx.repo.find(doc);
      for (const piece of pieces) handle.change((d) => splice(d, ['text'], d.text.length, 0, piece));
      return pieces.length;
    };`);
  const n = await within(60000, run(repo, Q, { importUrl: appender, input: { doc: doc.url, pieces: ["one ", "two ", "three"] } }), "the appender");
  const t = Date.now();
  while (doc.doc().text !== "one two three" && Date.now() - t < 20000) await new Promise((r) => setTimeout(r, 200));
  if (doc.doc().text !== "one two three") throw new Error(`the doc says ${JSON.stringify(doc.doc().text)}`);
  return `${n} pieces, the doc reads "${doc.doc().text}" ${Date.now() - t} ms after the result`;
});

await check(3, "logs and progress are heard", async () => {
  const seen = { logs: 0, progress: [] };
  await within(
    60000,
    run(
      repo,
      Q,
      { importUrl: code("export default async (n, ctx) => { for (let i = 1; i <= n; i++) { ctx.log('step', i); ctx.progress(i / n); await new Promise(r => setTimeout(r, 300)); } return n; }"), input: 4 },
      (view) => {
        seen.logs = view.logs.length;
        if (view.progress != null && seen.progress.at(-1) !== view.progress) seen.progress.push(view.progress);
      },
    ),
    "the logging task",
  );
  if (seen.logs !== 4) throw new Error(`${seen.logs} log lines`);
  return `${seen.logs} log lines, progress heard ${seen.progress.join(" → ")}`;
});

await check(4, "a throw fails the task", async () => {
  const error = await within(60000, run(repo, Q, { importUrl: code("export default () => { throw new Error('no thanks') }") }).then(() => null, (e) => e.message), "the throwing task");
  if (!/no thanks/.test(error ?? "")) throw new Error(`it ended with ${error}`);
  return error;
});

await check(5, "its code has no network", async () => {
  const said = await within(60000, run(repo, Q, { importUrl: code("export default async () => { try { await fetch('https://example.com'); return 'fetched'; } catch (e) { return e.message; } }") }), "the fetching task");
  if (said === "fetched") throw new Error("it fetched");
  return said.slice(0, 90);
});

await check(6, "code kept in automerge, importing its neighbour", async () => {
  const file = (content) => repo.create({ content }).url;
  const pkg = repo.create({
    "package.json": file('{ "name": "scratch", "type": "module" }'),
    "dist/tasks/greet.js": file("import { who } from '../who.js';\nexport default (input) => `hello ${input} from ${who}`;\n"),
    "dist/who.js": file("export const who = 'a package in automerge';\n"),
  });
  const importUrl = `/${encodeURIComponent(pkg.url)}/dist/tasks/greet.js`;
  const got = await within(60000, run(repo, Q, { importUrl, input: "cloudflare" }), "the package task");
  if (!/a package in automerge/.test(got)) throw new Error(`got ${got}`);
  return got;
});

await check(7, "ctx.settled resolves", async () => {
  const got = await within(60000, run(repo, Q, { importUrl: code("export default async (_, ctx) => { await ctx.settled; return 'settled'; }") }), "the settling task");
  return got;
});

await check(8, "a cancel stops it", async () => {
  const key = `wait-${Date.now()}`;
  await ask(repo, Q, { importUrl: code("export default (_, ctx) => new Promise((_, no) => ctx.signal.addEventListener('abort', () => no(new Error('stopped: ' + ctx.signal.reason))))"), key });
  const states = [];
  const ended = new Promise((resolve) => {
    const stop = watch(repo, Q, key, (view) => {
      if (states.at(-1) !== view.state) states.push(view.state);
      if (view.state === "running") cancel(repo, Q, key);
      if (["cancelled", "failed", "succeeded"].includes(view.state)) {
        stop();
        resolve(view.state);
      }
    });
  });
  const state = await within(60000, ended, "the cancelled task");
  if (state !== "cancelled") throw new Error(`it ended ${state} (${states.join(" → ")})`);
  return states.join(" → ");
});

await check(9, "code importing another package's file is linked with it", async () => {
  const file = (content) => repo.create({ content }).url;
  const lib = repo.create({
    "package.json": file('{ "name": "scratch-lib", "type": "module" }'),
    "lib/index.js": file("export { shout } from './shout.js';\n"),
    "lib/shout.js": file("export const shout = (text) => text.toUpperCase() + '!';\n"),
  });
  const app = repo.create({
    "package.json": file('{ "name": "scratch-app", "type": "module" }'),
    "dist/task.js": file(`import { shout } from '/${encodeURIComponent(lib.url)}/lib/index.js';\nexport default (input) => shout(input);\n`),
  });
  const got = await within(60000, run(repo, Q, { importUrl: `/${encodeURIComponent(app.url)}/dist/task.js`, input: "linked" }), "the two-package task");
  if (got !== "LINKED!") throw new Error(`got ${JSON.stringify(got)}`);
  return `${got} (shout() came from a second package)`;
});

await check(10, "code naming what only a page's import map has is declined, not failed", async () => {
  const { taskUrl } = await ask(repo, Q, { importUrl: code("import { render } from 'solid-js/web'; export default () => typeof render;") });
  const task = await findWhenThere(repo, taskUrl);
  const t = Date.now();
  for (;;) {
    const runs = task.doc()?.runs ?? [];
    const declined = runs.find((record) => record.status === "declined");
    if (declined) return `run by ${String(declined.pool).slice(0, 8)} declined; the task waits for a pool that can load it`;
    const ended = runs.find((record) => ["failed", "succeeded"].includes(record.status));
    if (ended) throw new Error(`it ${ended.status}`);
    if (Date.now() - t > 30000) throw new Error(`no declined run in 30 s (runs: ${JSON.stringify(runs.map((r) => r.status))})`);
    await new Promise((r) => setTimeout(r, 300));
  }
});

await check(11, "a queue taken out of its settings is no longer served", async () => {
  settings.change((doc) => delete doc.queues[Q]);
  const seen = await until(30000, (seen) => !seen.queues.includes(Q), "the pool letting the queue go");
  return `${seen.busy} busy of ${seen.slots}, serving ${seen.queues.length} queues`;
});

const forgot = await fetch(`${URL_}/pools/${pool}`, { method: "DELETE", headers: { authorization: `Bearer ${KEY}` } });
console.log(`pool ${pool} forgotten: ${forgot.status}`);
console.log(failed ? `${failed} failed` : "all passed");
await new Promise((r) => setTimeout(r, 1000));
await repo.shutdown?.();
process.exit(failed ? 1 : 0);
