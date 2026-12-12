// Two machines on one queue, through the REAL Patchwork and its sync server:
// two throwaway Chrome profiles (cdp.mjs), each its own account, each with a
// PUBLISHED copy of this package installed, as two people's browsers would
// be. No BroadcastChannel or Web Lock joins them; only the site's sync server
// does. One makes a queue, both lend their browsers to it, and this records
// what each hears of the other:
//
//   1  each page hears, through its site Repo alone (`served`, local: false),
//      the OTHER profile's pool serving the queue, and its own
//   2  a page's own ephemeral message on the queue reaches the other page (the
//      sync server relays ephemeral messages at all)
//   3  a task asked by one, needing the other's pool (`pool:<id>`), is run by
//      the other, and the asker hears its progress while it runs and its result
//
// 1 failing while 2 passes points at the pool's route out (worker Repo, pipe,
// page Repo, server); 2 failing too points at the server or the site's Repo.
//
// Nothing here is written anywhere a person would see: both accounts, their
// module settings and the queue belong to the throwaway profiles.
//
//   (in tasks/)
//     node probes/two-run.mjs <automerge:package url> [--shell https://…/] [--hear 30]
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { browser, checklist } from "./cdp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const [pkg] = process.argv.slice(2);
const arg = (n, d = null) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : d;
};
if (!/^automerge:\w+$/.test(pkg ?? "")) {
  console.error("usage: node probes/two-run.mjs <automerge:package url> [--shell https://…/] [--hear 30]");
  process.exit(2);
}
const SHELL = arg("--shell", "https://patchwork.inkandswitch.com/");
const HEAR_S = Number(arg("--hear", 30));
const J = JSON.stringify;
const REGISTRY = `(await import("@inkandswitch/patchwork-plugins"))`;

const CLIENT_URL = "probe-task-client.js";
const client =
  (
    await build({
      entryPoints: [resolve(HERE, "../src/client.js")],
      bundle: true,
      write: false,
      format: "iife",
      globalName: "taskClient",
      platform: "browser",
      target: "es2022",
    })
  ).outputFiles[0].text + `\n//# sourceURL=${CLIENT_URL}`;

const list = checklist();
const { check } = list;
const report = { package: pkg, shell: SHELL };
const within = (ms, p, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: no answer in ${ms} ms`)), ms))]);

/** One profile: its own Chrome, account and pool. */
async function profile(name, port, cdp) {
  const b = await browser({ root: HERE, port, cdp, page: "/cdp.mjs", timeout: 600_000 });
  const js = (expr, what = name, ms = 60_000) => within(ms, b.js(expr), `${name}: ${what}`);
  await b.send("Page.navigate", { url: SHELL });
  const booted = await b.waitFor("!!window.repo && !!window.accountDocHandle", 90_000, 500);
  const framed = booted && (await b.waitFor(`!!document.querySelector('#root patchwork-view[component="patchwork-tool-storage-provider"]')`, 60_000, 250));
  if (!framed) throw new Error(`${name}: the shell did not boot`);
  await js(client, "the client");
  await js(`(async () => {
    const ms = await window.repo.find(window.accountDocHandle.doc().moduleSettingsUrl);
    ms.change((d) => { if (!d.modules) d.modules = []; if (!d.modules.includes(${J(pkg)})) d.modules.push(${J(pkg)}); });
  })()`, "install");
  const registered = await b.waitFor(`(async () => { const P = ${REGISTRY}; return P.getRegistry("patchwork:component").all().some((p) => p.id === "task-pool-next"); })()`, 90_000, 500);
  if (!registered) throw new Error(`${name}: the package did not register`);
  const accountUrl = await js("window.accountDocHandle.url");
  // What a frame mounts of the package: its background component, which starts the pool host.
  await js(`(() => {
    const providers = document.createElement("patchwork-view");
    providers.setAttribute("component", "patchwork-tool-storage-provider");
    providers.setAttribute("doc-url", ${J(accountUrl)});
    providers.style.display = "contents";
    const pool = document.createElement("patchwork-view");
    pool.setAttribute("component", "task-pool-next");
    pool.style.display = "contents";
    providers.append(pool);
    (document.querySelector("repo-provider") ?? document.body).appendChild(providers);
  })()`, "mount");
  const running = await b.waitFor("Object.values(window.patchworkTasks?.poolHosts ?? {})[0]?.status().state === 'running'", 90_000, 250);
  if (!running) throw new Error(`${name}: its pool did not start`);
  const pool = await js("localStorage.getItem('patchwork-tasks-pool-id')");
  return { name, b, js, pool };
}

/** Runs `body` in a profile's page with C (the client), site (its Repo) and Q (the queue). */
const call = (p, body, what, ms = 60_000) =>
  p.js(`(async () => { const C = window.taskClient; const site = window.repo; const Q = window.__q; ${body} })()`, what, ms);

let A, B;
try {
  [A, B] = await Promise.all([profile("A", 4991, 9991), profile("B", 4992, 9992)]);
  report.pools = { A: A.pool, B: B.pool };
  check("two profiles boot the real site, each with the published package and a running pool of its own", !!A.pool && !!B.pool && A.pool !== B.pool, report.pools);

  // A makes the queue; B finds it by its url alone.
  const q = await call(A, `window.__q = await C.makeQueue(site, "two-run probe"); return window.__q;`, "make the queue");
  await B.js(`window.__q = ${J(q)}`);
  const found = await call(B, `const h = await C.findWhenThere(site, Q); return !!h.doc();`, "find the queue", 90_000);
  report.queue = q;
  check("the queue A made reaches B through the sync server", found === true, { q });

  // Both listen, from now on: what `served` lists (with and without this machine's own
  // BroadcastChannel), and every ephemeral message the page's handle hears on the queue.
  for (const p of [A, B]) {
    await call(p, `
      const h = await site.find(Q);
      window.__heard = { servedLocal: [], servedRepo: [], ephemeral: {}, probe: [] };
      C.served(site, Q, (pools) => window.__heard.servedLocal.push({ at: Date.now(), pools: pools.map((x) => x.pool) }));
      C.served(site, Q, (pools) => window.__heard.servedRepo.push({ at: Date.now(), pools: pools.map((x) => x.pool) }), { local: false });
      h.on("ephemeral-message", ({ message, senderId }) => {
        if (message?.probe) { window.__heard.probe.push({ from: message.probe, senderId: String(senderId).slice(0, 24) }); return; }
        const k = (message?.type ?? "?") + " from " + (message?.pool ?? "?") + " via " + String(senderId).slice(0, 24);
        window.__heard.ephemeral[k] = (window.__heard.ephemeral[k] ?? 0) + 1;
      });
      window.__stopLending = C.lend(Q);
      // the page's own word on the queue, once a second, for the other page to hear
      let n = 0;
      window.__say = setInterval(() => h.broadcast({ probe: ${J(p.name)}, n: n++ }), 1000);
    `, "listen and lend");
  }
  await new Promise((r) => setTimeout(r, HEAR_S * 1000));
  for (const p of [A, B]) await p.js("clearInterval(window.__say)");

  const heard = {};
  for (const p of [A, B]) {
    heard[p.name] = await p.js(`(() => {
      const h = window.__heard;
      const last = (xs) => xs.at(-1)?.pools ?? [];
      return {
        servedLocal: last(h.servedLocal), servedRepo: last(h.servedRepo),
        everRepo: [...new Set(h.servedRepo.flatMap((x) => x.pools))],
        ephemeral: h.ephemeral,
        probeHeardFrom: [...new Set(h.probe.map((x) => x.from))], probeCount: h.probe.length,
        host: Object.values(window.patchworkTasks?.poolHosts ?? {})[0]?.status() ?? null,
      };
    })()`);
  }
  report.heard = heard;
  check("a page's own ephemeral message on the queue reaches the other profile's page (the server relays them)", heard.A.probeHeardFrom.includes("B") && heard.B.probeHeardFrom.includes("A"), {
    A: heard.A.probeHeardFrom, B: heard.B.probeHeardFrom,
  });
  check("each page hears its own pool serving the queue, through its own Repo (the pipe)", heard.A.everRepo.includes(A.pool) && heard.B.everRepo.includes(B.pool), {
    A: heard.A.everRepo, B: heard.B.everRepo,
  });
  check("each page hears the OTHER profile's pool serving the queue, through the sync server", heard.A.everRepo.includes(B.pool) && heard.B.everRepo.includes(A.pool), {
    A: { last: heard.A.servedRepo, ever: heard.A.everRepo }, B: { last: heard.B.servedRepo, ever: heard.B.everRepo },
  });

  // A asks for work that only B's pool may do, and follows it.
  const TASK = J(`data:text/javascript,${encodeURIComponent("export default async (input, ctx) => { for (let i = 1; i <= 8; i++) { ctx.progress(i / 8); await new Promise((r) => setTimeout(r, 500)); } return 'done by ' + input.who; };")}`);
  const asked = await call(A, `
    const seen = [];
    const settle = (p, ms) => Promise.race([p.then((value) => ({ value }), (e) => ({ error: e.message })), new Promise((r) => setTimeout(() => r({ error: "no answer in " + ms + " ms" }), ms))]);
    const out = await settle(C.run(site, Q, { importUrl: ${TASK}, input: { who: "B" }, needs: [${J(`pool:${B.pool}`)}] }, (v) => seen.push([v.state, v.progress])), 120000);
    return { ...out, states: [...new Set(seen.map(([s]) => s))], progress: seen.filter(([s, p]) => s === "running" && typeof p === "number").length };
  `, "a task for B", 150_000);
  report.crossTask = asked;
  check("a task A asks that needs B's pool is run by B, and A has its result", asked.value === "done by B", asked);
  check("while B runs it, A hears its progress (B's pool's word on the task, through the server)", asked.progress > 0 && asked.states.includes("running"), asked);
} catch (err) {
  check("probe ran", false, String(err?.stack ?? err));
}
for (const p of [A, B]) {
  if (!p) continue;
  try {
    await p.js("window.__stopLending?.()");
  } catch {}
}
console.log(J({ ...report, checks: list.checks, details: list.details }, null, 2));
for (const p of [A, B]) p?.b.stop(list.failed ? 1 : 0);
