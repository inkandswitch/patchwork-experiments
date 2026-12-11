// A Worker that can start from a script on another origin.
//
// A browser starts no worker from a script on another origin than the page's,
// and Patchwork's static tools bundle is served from one (a tools host, not
// the site). So a worker whose script is elsewhere is started from a blob on
// this origin that imports it. Its relative imports still resolve against the
// script; `self.location` is the blob's (this origin's).
//
// Imported as `Worker`, because vite builds a worker only where it reads
// `new Worker(new URL('./x.ts', import.meta.url))`. `Worker` is read when one
// is made, not when this module loads.
export const CrossOriginWorker = function (url: string | URL, options?: WorkerOptions): Worker {
  return new Worker(sameOrigin(url, options?.type), options);
} as unknown as typeof Worker;

function sameOrigin(url: string | URL, type?: WorkerType): string | URL {
  const here: { href: string; origin: string } | undefined = (globalThis as any).location;
  if (!here) {
    return url;
  }
  const href = new URL(url, (globalThis as any).document?.baseURI ?? here.href);
  if (href.origin === here.origin) {
    return href;
  }
  const src = JSON.stringify(href.href);
  const boot = type === 'module' ? `import ${src};` : `importScripts(${src});`;
  // not revoked: the worker may not have fetched it yet
  return URL.createObjectURL(new Blob([boot], { type: 'text/javascript' }));
}
