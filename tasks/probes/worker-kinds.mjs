// What a browser lets a shared worker do, of the things a pool that outlives
// its tab would need: start a dedicated worker of its own, end it while it
// spins, and pass ports to it. One line per check.
//
//   (in tasks/)
//   node probes/worker-kinds.mjs                 headless Chrome, a throwaway profile
//   node probes/worker-kinds.mjs --open Safari   opens the page in that app (a tab is left open)
//   node probes/worker-kinds.mjs --serve         only serves; open the printed url in any browser
//
// The page (worker-kinds/index.html) runs the checks and posts what it found
// back here. Nothing leaves this machine: the server listens on 127.0.0.1.
// Plain node, no dependencies.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), 'worker-kinds');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript' };
const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : null;
};
const SERVE = process.argv.includes('--serve');
const OPEN = arg('--open');
const WAIT_MS = SERVE ? 10 * 60_000 : 60_000;

let done;
const reported = new Promise((resolve) => (done = resolve));

const server = createServer(async (request, response) => {
  if (request.method === 'POST' && request.url === '/result') {
    let body = '';
    for await (const chunk of request) body += chunk;
    response.end('ok');
    done(JSON.parse(body));
    return;
  }
  const path = request.url === '/' ? '/index.html' : request.url.split('?')[0];
  try {
    const file = await readFile(join(ROOT, path));
    response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'text/plain', 'cache-control': 'no-store' });
    response.end(file);
  } catch {
    response.writeHead(404).end('not here');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

let chrome;
let profile;
if (SERVE) {
  console.log(`open ${url} in the browser to check; waiting ${WAIT_MS / 60_000} minutes for it`);
} else if (OPEN) {
  spawn('open', ['-a', OPEN, url], { stdio: 'ignore' });
} else {
  profile = mkdtempSync(join(tmpdir(), 'worker-kinds-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--remote-debugging-port=0', url], { stdio: 'ignore' });
}

const timer = setTimeout(() => done(null), WAIT_MS);
const result = await reported;
clearTimeout(timer);
chrome?.kill('SIGKILL');
server.close();
if (profile) {
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    // Chrome may still be letting go of it
  }
}

if (!result) {
  console.log(`no answer from the page within ${WAIT_MS / 1000} s`);
  process.exit(1);
}
console.log(result.browser);
for (const check of result.checks) {
  console.log(`${check.ok === true ? 'yes ' : check.ok === false ? 'NO  ' : '?   '} ${check.what}${check.note ? `: ${check.note}` : ''}`);
}
process.exit(0);
