// The page's side of probes/page-load.mjs, imported into the stand-in page
// (browser-run/index.html?site) once its pool runs. It offers `window.load`:
//
//   load.start() / load.stop()   samplers of this page's main thread over a window
//   load.tasks(inputs)           one task per input, at once, through the site's Repo (doWork), run by the pool
//   load.here(inputs)            the same code once per input, at once, on this page: no worker, no pipe
//
// The samplers, none of which depends on another:
//   frames   gaps between requestAnimationFrame callbacks (a frame is 16.7 ms at 60 Hz)
//   lag      a 10 ms timer: how late each firing was
//   ping     a MessageChannel message posted at each firing: how long until it was delivered
//   long     PerformanceObserver 'longtask' entries (tasks of 50 ms or more)
//   loaf     PerformanceObserver 'long-animation-frame' entries, with the scripts Chrome blames
// and what moved meanwhile:
//   pipe     messages and bytes the site's Repo received from, and sent to, its
//            network adapters, which on this page are the pipes to the pool's workers and nothing else
//   saved    puts and bytes this page's Repos handed IndexedDB
import { parseAutomergeUrl } from '@automerge/automerge-repo/slim';
import { IndexedDBStorageAdapter } from '@automerge/automerge-repo-storage-indexeddb';

const probe = window.probe;
const site = probe.site;
const TASK = new URL('./task.js', import.meta.url).href;
const { default: taskHere } = await import(TASK);

// ── what moved: counted always, read as a difference over a window ──

const pipe = { inMessages: 0, inBytes: 0, outMessages: 0, outBytes: 0 };
site.networkSubsystem.on('message', (message) => {
  pipe.inMessages++;
  pipe.inBytes += message.data?.byteLength ?? 0;
});
const send = site.networkSubsystem.send.bind(site.networkSubsystem);
site.networkSubsystem.send = (message) => {
  pipe.outMessages++;
  pipe.outBytes += message.data?.byteLength ?? 0;
  return send(message);
};

const saved = {};
const counted = (database, binary) => {
  const at = (saved[database] ??= { puts: 0, bytes: 0 });
  at.puts++;
  at.bytes += binary?.byteLength ?? 0;
};
const { save, saveBatch } = IndexedDBStorageAdapter.prototype;
IndexedDBStorageAdapter.prototype.save = function (key, binary) {
  counted(this.database, binary);
  return save.call(this, key, binary);
};
IndexedDBStorageAdapter.prototype.saveBatch = function (entries) {
  for (const [, binary] of entries) counted(this.database, binary);
  return saveBatch.call(this, entries);
};

// ── the samplers ──

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
/** Of a list of durations in ms: how many, the median, 95th and 99th percentile, the worst, and how many (and how much in all) were over 50 and over 100 ms. */
function spread(xs) {
  const sorted = [...xs].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  const over = (ms) => {
    const those = sorted.filter((x) => x > ms);
    return { n: those.length, ms: sum(those) };
  };
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1) ?? 0, over50: over(50), over100: over(100) };
}

let sampling = null;

function start() {
  const s = { t0: performance.now(), frames: [], lag: [], ping: [], long: [], loaf: [], pipe: { ...pipe }, saved: structuredClone(saved) };
  sampling = s;

  // A hidden page gets no animation frames and one timer a second: a window it was hidden in says nothing of a visible tab.
  s.hidden = document.visibilityState !== 'visible';
  s.seen = () => (s.hidden ||= document.visibilityState !== 'visible');
  document.addEventListener('visibilitychange', s.seen);

  let last = null;
  const frame = (now) => {
    if (sampling !== s) return;
    if (last !== null) s.frames.push(now - last);
    last = now;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  const channel = new MessageChannel();
  let posted = null;
  channel.port1.onmessage = () => {
    s.ping.push(performance.now() - posted);
    posted = null;
  };
  let due = performance.now() + 10;
  const tick = () => {
    if (sampling !== s) return void channel.port1.close();
    const now = performance.now();
    s.lag.push(Math.max(0, now - due));
    if (posted === null) {
      posted = now;
      channel.port2.postMessage(0);
    }
    due = now + 10;
    setTimeout(tick, 10);
  };
  setTimeout(tick, 10);

  s.observers = [];
  const observe = (type, keep) => {
    try {
      const observer = new PerformanceObserver((list) => list.getEntries().forEach(keep));
      observer.observe({ type });
      s.observers.push([observer, keep]);
    } catch {
      s[`no ${type}`] = true; // this browser does not report them
    }
  };
  observe('longtask', (entry) => entry.startTime >= s.t0 && s.long.push(entry.duration));
  observe('long-animation-frame', (entry) => {
    if (entry.startTime < s.t0) return;
    s.loaf.push({
      ms: entry.duration,
      blocking: entry.blockingDuration,
      scripts: entry.scripts.map((script) => ({ ms: script.duration, what: `${script.invoker} → ${script.sourceFunctionName || '(anonymous)'} ${script.sourceURL.split('/').at(-1)}` })),
    });
  });
  return true;
}

function stop() {
  const s = sampling;
  sampling = null;
  document.removeEventListener('visibilitychange', s.seen);
  for (const [observer, keep] of s.observers) {
    observer.takeRecords().forEach(keep);
    observer.disconnect();
  }
  // what Chrome blames for the long frames, summed by script, the five largest
  const blamed = {};
  for (const frame of s.loaf) for (const script of frame.scripts) blamed[script.what] = (blamed[script.what] ?? 0) + script.ms;
  const moved = Object.fromEntries(Object.keys(pipe).map((key) => [key, pipe[key] - s.pipe[key]]));
  const stored = { puts: 0, bytes: 0 };
  for (const [database, now] of Object.entries(saved)) {
    stored.puts += now.puts - (s.saved[database]?.puts ?? 0);
    stored.bytes += now.bytes - (s.saved[database]?.bytes ?? 0);
  }
  return {
    ms: performance.now() - s.t0,
    hidden: s.seen(), // at any moment of the window
    frames: spread(s.frames),
    lag: spread(s.lag),
    ping: spread(s.ping),
    long: s['no longtask'] ? null : { n: s.long.length, ms: sum(s.long), max: Math.max(0, ...s.long) },
    loaf: s['no long-animation-frame']
      ? null
      : { n: s.loaf.length, ms: sum(s.loaf.map((f) => f.ms)), blocking: sum(s.loaf.map((f) => f.blocking)), blamed: Object.entries(blamed).sort((a, b) => b[1] - a[1]).slice(0, 5) },
    pipe: moved,
    saved: stored,
  };
}

// ── the load ──

/** Resolves once the site's Repo has every document in `docs` whole (`n` as its writer left it), asking for one it has no handle of every 250 ms; false after `ms`. */
async function arrived(docs, ms = 120_000) {
  const t0 = performance.now();
  const asked = new Map();
  for (;;) {
    let missing = 0;
    for (const { url, n } of docs) {
      const handle = site.handles[parseAutomergeUrl(url).documentId];
      let ready = false;
      try {
        ready = !!handle?.isReady?.() && handle.doc().n === n;
      } catch {}
      if (ready) continue;
      missing++;
      if (!handle?.isReady?.() && performance.now() - (asked.get(url) ?? -Infinity) > 250) {
        asked.set(url, performance.now());
        site.find(url).catch(() => {});
      }
    }
    if (!missing) return true;
    if (performance.now() - t0 > ms) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** What `runs` (each `{ result, error, ms }`) came to, and how long after the last one ended this page had all they wrote. */
async function outcome(runs) {
  const done = performance.now();
  const docs = runs.flatMap((run) => run.result?.docs ?? []);
  const all = await arrived(docs);
  return {
    errors: runs.filter((run) => run.error).map((run) => run.error),
    where: [...new Set(runs.map((run) => run.result?.where))].join(),
    asked: runs.map((run) => run.ms), // from asking to the result, as the asker waited
    ran: runs.map((run) => run.result?.ms ?? null), // inside the task's code
    changes: sum(runs.map((run) => run.result?.changes ?? 0)),
    bytes: sum(runs.map((run) => run.result?.bytes ?? 0)),
    docs,
    arrived: all ? performance.now() - done : null,
  };
}

window.load = {
  start,
  stop,
  /** One task per input, all at once, asked through the site's Repo as a tool asks (doWork); the pool runs each in a run worker. */
  async tasks(inputs) {
    return outcome(await Promise.all(inputs.map((input) => probe.work(TASK, input))));
  },
  /** The same code once per input, all at once, on this page with the site's Repo: nothing in a worker, nothing through a pipe. */
  async here(inputs) {
    const one = async (input) => {
      const t0 = performance.now();
      const result = await taskHere(input, { repo: site });
      return { result, ms: performance.now() - t0 };
    };
    return outcome(await Promise.all(inputs.map(one)));
  },
};
