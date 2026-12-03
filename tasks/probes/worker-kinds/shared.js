// The shared worker of worker-kinds: tries what a pool living here would
// need, and tells the page that asked. Written to run as a module and as a
// classic script alike (no imports, no top-level await).

const checks = [];
const note = (what, ok, more) => checks.push({ what, ok, note: more === undefined ? undefined : String(more) });
const within = (ms, promise, otherwise) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(otherwise), ms))]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function look(through) {
  note('Worker is there to construct', typeof Worker === 'function');
  note('navigator.locks is there', !!self.navigator?.locks);
  note('BroadcastChannel is there', typeof BroadcastChannel === 'function');
  note('indexedDB is there', typeof indexedDB === 'object' && indexedDB !== null);
  note('MessageChannel is there', typeof MessageChannel === 'function');
  try {
    // what es-module-shims and a task's code need
    const module = await import('data:text/javascript,export default 42');
    note('import() of a data: url works', module.default === 42);
  } catch (error) {
    note('import() of a data: url works', false, error?.message ?? error);
  }
  if (typeof Worker !== 'function') {
    return;
  }

  for (const type of ['module', 'classic']) {
    // 1. start one, and hear from it
    let worker;
    try {
      worker = new Worker('./nested.js', { type, name: `nested-${type}` });
    } catch (error) {
      note(`starts a ${type} dedicated worker of its own`, false, error?.message ?? error);
      continue;
    }
    const hello = await within(5_000, new Promise((resolve) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = (event) => resolve({ failed: event.message || 'its script failed' });
    }), { failed: 'nothing heard in 5 s' });
    note(`starts a ${type} dedicated worker of its own`, hello === 'up', hello?.failed);
    if (hello !== 'up') {
      continue;
    }

    // 2. it takes a lock and spins for ever; ended, the lock must come free.
    // A lock passes only once its holder has really gone, so this shows the
    // spinning code was stopped, not merely forgotten.
    if (self.navigator?.locks) {
      const lock = `kinds-${type}-${Math.random()}`;
      const spinning = new Promise((resolve) => (worker.onmessage = ({ data }) => data === 'spinning' && resolve(true)));
      worker.postMessage({ type: 'spin', lock });
      const spun = await within(5_000, spinning, false);
      await sleep(200);
      const heldWhileSpinning = !(await navigator.locks.request(lock, { ifAvailable: true }, (held) => !!held));
      const at = Date.now();
      worker.terminate();
      const freed = await within(10_000, navigator.locks.request(lock, () => true), false);
      note(`ends a ${type} dedicated worker that is spinning in a loop (terminate), and its lock comes free`, spun && heldWhileSpinning && freed === true,
        !spun ? 'it never said it was spinning' : !heldWhileSpinning ? 'it did not hold the lock while spinning' : freed ? `${Date.now() - at} ms after terminate` : 'the lock was not free 10 s after terminate');
    } else {
      worker.terminate();
      note(`ends a ${type} dedicated worker that is spinning in a loop (terminate)`, null, 'no locks here to tell by');
    }
  }

  // 3. a port from the page, handed on to a dedicated worker
  try {
    const worker = new Worker('./nested.js', { type: 'module', name: 'nested-port' });
    await within(5_000, new Promise((resolve) => (worker.onmessage = () => resolve())), null);
    worker.postMessage({ type: 'port', port: through }, [through]);
  } catch {
    // said by the page, which hears nothing on its end
  }
}

// The other way round: workers that a page starts and owns, which this
// shared worker talks to directly and watches.

/** Pings a dedicated worker over a port its page handed here. */
async function adopt(port) {
  const answered = new Promise((resolve) => (port.onmessage = ({ data }) => resolve(data)));
  port.start?.();
  port.postMessage('ping');
  return within(3_000, answered, null);
}

/** How long until the lock a worker holds comes free (its worker has gone), and whether its port said so. */
async function watch(lock, port) {
  let closed = false;
  port?.addEventListener?.('close', () => (closed = true));
  port?.start?.();
  const at = Date.now();
  const freed = await within(10_000, navigator.locks.request(lock, () => true), false);
  await sleep(100);
  return { freed: freed === true, ms: Date.now() - at, closed };
}

self.onconnect = (event) => {
  const port = event.ports[0];
  port.onmessage = async ({ data }) => {
    try {
      if (data?.type === 'go') {
        await look(data.through);
        port.postMessage({ checks });
      } else if (data?.type === 'adopt') {
        port.postMessage({ id: data.id, answered: await adopt(data.port) });
      } else if (data?.type === 'watch') {
        port.postMessage({ id: data.id, ...(await watch(data.lock, data.port)) });
      }
    } catch (error) {
      port.postMessage({ id: data?.id, failed: String(error?.message ?? error), checks });
    }
  };
  port.start?.();
};
