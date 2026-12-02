// The load probes/page-load.mjs puts on a pool: one task, `input.kind` says
// which work. A pool's run worker runs it as any task's code (default export,
// `(input, ctx)`), and the page runs the very same function with its own Repo
// as `ctx.repo` for the "on the page" reference rows.
//
// Every byte written is random, so nothing compresses and the bytes that move
// are the bytes asked for. Bytes go in as Uint8Arrays: one Automerge op each.
// Each kind returns what it did: `{ ms, changes, bytes, docs: [{ url, n }] }`,
// `n` being what the document's `n` is once all of it has arrived.

const random = (bytes) => {
  const out = new Uint8Array(bytes);
  // getRandomValues takes at most 64 KB at a time
  for (let at = 0; at < bytes; at += 65536) crypto.getRandomValues(out.subarray(at, Math.min(bytes, at + 65536)));
  return out;
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const kinds = {
  /** Nothing, for `ms`: only what the task system itself does for a run. */
  async wait({ ms }) {
    await pause(ms);
    return {};
  },

  /** Burns CPU for `ms`, in slices so the worker still hears its pool; touches no document. */
  async burn({ ms }) {
    const until = performance.now() + ms;
    let x = 0;
    while (performance.now() < until) {
      const slice = performance.now() + 200;
      while (performance.now() < slice) for (let i = 0; i < 100_000; i++) x += Math.sqrt(i);
      await pause(0);
    }
    return { burned: x > 0 };
  },

  /** `docs` documents, each given `changes` changes of `bytes` bytes, `everyMs` apart. */
  async changes({ docs, changes, bytes, everyMs }, ctx) {
    const made = [];
    for (let d = 0; d < docs; d++) {
      const handle = ctx.repo.create({ n: 0, chunks: [] });
      for (let i = 1; i <= changes; i++) {
        const chunk = random(bytes);
        handle.change((doc) => {
          doc.chunks.push(chunk);
          doc.n = i;
        });
        await pause(everyMs);
      }
      made.push({ url: handle.url, n: changes });
    }
    return { changes: docs * changes, bytes: docs * changes * bytes, docs: made };
  },

  /** `docs` documents, each made with `bytes` bytes in it in one change, one every `everyMs`. */
  async big({ docs, bytes, everyMs }, ctx) {
    const made = [];
    for (let d = 0; d < docs; d++) {
      if (d) await pause(everyMs);
      made.push({ url: ctx.repo.create({ n: 1, blob: random(bytes) }).url, n: 1 });
    }
    return { changes: docs, bytes: docs * bytes, docs: made };
  },

  /** Finds the documents in `urls`, one every `everyMs`, and reads the bytes in each. */
  async read({ urls, everyMs }, ctx) {
    let bytes = 0;
    for (const [i, url] of urls.entries()) {
      if (i) await pause(everyMs);
      bytes += (await ctx.repo.find(url)).doc().blob.byteLength;
    }
    return { bytes, found: urls.length };
  },
};

export default async function (input, ctx) {
  const t0 = performance.now();
  const did = await kinds[input.kind](input, ctx);
  return { ...did, ms: performance.now() - t0, where: typeof window === 'undefined' ? 'worker' : 'page' };
}
