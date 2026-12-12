// Sharing an ambsheet's work through the Tasks package, proved on this machine without
// publishing anything: a throwaway Chrome profile opens a stand-in page (share-run/)
// that loads the BUILT ambsheets and the BUILT Tasks package (TASKS_HOST), and a sheet
// whose filter hardly any scenario satisfies is searched three ways:
//
//   1  with no Tasks package: the sheet works as it always did, and nothing offers to share
//   2  the Tasks package arrives: the tool offers to share; nothing is shared until asked
//   3  shared: the sheet's document names a queue, this browser's pool serves it, pieces
//      of the search are run by the pool's workers, and what they find is in the result,
//      credited to this computer (it is this browser's own pool that did them, not others)
//   4  the sheet is edited mid-search: the old search's pieces are stopped, and the new
//      sheet's search is shared in turn
//   5  the sheet is closed: nothing is left listed on the queue
//   6  another sheet, with 1.7 million scenarios: they are counted exactly, in blocks that
//      the pool's workers count (each block one line: a pattern), and the answer is kept
//      in the document, so that asking again takes no counting
//   7  what the Tasks package's pages are told: the queue is for the sheet, each piece's
//      task has a title that says what it does, and says how far along it is as it goes
//   8  what the sharing switch says: that the sheet's sampling is quick enough to do here,
//      and, once the search's pieces are handed out, that work is; and through the edit
//      (4), only that, with nothing else said for a moment in between
//
// It prints how long the search took alone and shared. One browser stands in for
// several people here: its pool has as many workers as the machine has cores to spare,
// which is what a second and third person's browsers would add.
//
//   (in ambsheets/, after `pnpm build` here)
//   TASKS_HOST=…/tasks/dist-node/host.mjs node probes/share-run.mjs [--show] [--example "Poker hands"]
// TASKS_HOST names the Node host of a built checkout of the Tasks package that has its
// probes: this one borrows that package's CDP driver and its copies of the site's modules.
// patchwork-base's tasks/ carries no probes; patchwork-experiments' aw-tasks branch does.
//
// With --example the sheet is one of the examples that ask about something rare
// (src/examples.ts), filtered on its rare question.
//
// With --count it measures instead of checking: how long an exact count takes with the
// help of this machine's other cores, and then through the Tasks package.
//   node probes/share-run.mjs --count [dice] [--cores n] [--d5]
// counts a sheet of that many dice (9 by default: ten million scenarios). --cores has the
// page take the machine for one of n cores (2 leaves it no pool: the count is done alone),
// and --d5 adds a five-sided die (eight dice and one of those can still be counted alone).
//   (one browser probe at a time on a machine: each starts a Chrome of its own)

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = resolve(HERE, '..');
if (!process.env.TASKS_HOST) {
  console.error("set TASKS_HOST to …/tasks/dist-node/host.mjs of a built Tasks checkout that has probes/ (patchwork-experiments' aw-tasks branch; patchwork-base's copy has none)");
  process.exit(2);
}
const TASKS = resolve(dirname(process.env.TASKS_HOST), '..');
const { browser, sleep } = await import(pathToFileURL(join(TASKS, 'probes/cdp.mjs')).href);
const { build } = await import(join(TASKS, 'node_modules/esbuild/lib/main.js'));
const J = JSON.stringify;
const log = (...a) => console.error(new Date().toISOString().slice(11, 23), ...a);

for (const [name, dir] of [['ambsheets', PKG], ['tasks', TASKS]]) {
  if (!existsSync(join(dir, 'dist/index.js'))) {
    console.error(`build ${name} first: pnpm build (in ${dir})`);
    process.exit(2);
  }
}

// ── what is served (as the Tasks package's probes/browser-run.mjs serves it) ──

const root = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'ambsheets-share-run-'));
const modules = join(TASKS, 'node_modules');
const siteModules = resolve(realpathSync(join(modules, 'site-automerge-repo')), '../..');
symlinkSync(join(TASKS, 'dist'), join(root, 'dist'));
symlinkSync(join(PKG, 'dist'), join(root, 'ambsheets'));
symlinkSync(join(HERE, 'share-run'), join(root, 'probe'));
symlinkSync(join(siteModules, '@automerge/automerge/dist/automerge.wasm'), join(root, 'automerge.wasm'));
symlinkSync(join(siteModules, '@automerge/automerge-subduction/dist/automerge-subduction.wasm'), join(root, 'subduction.wasm'));

const stubs = join(root, 'stubs');
mkdirSync(stubs);
const vendor = {
  'automerge-slim': '@automerge/automerge/slim',
  'automerge-repo-slim': 'site-automerge-repo/slim',
  'automerge-repo-storage-indexeddb': 'site-automerge-repo-storage-indexeddb',
  'automerge-repo-network-messagechannel': '@automerge/automerge-repo-network-messagechannel',
  'automerge-subduction-slim': '@automerge/automerge-subduction/slim',
  'solid-js': 'solid-js',
  'solid-js-web': 'solid-js/web',
  'solid-js-store': 'solid-js/store',
  'patchwork-plugins': '@inkandswitch/patchwork-plugins',
  'patchwork-filesystem': '@inkandswitch/patchwork-filesystem',
};
const entryPoints = {};
for (const [name, spec] of Object.entries(vendor)) {
  writeFileSync(join(stubs, `${name}.js`), `export * from ${J(spec)};\n`);
  entryPoints[name] = join(stubs, `${name}.js`);
}
await build({
  entryPoints,
  outdir: join(root, 'vendor'),
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  nodePaths: [siteModules, modules],
  logLevel: 'warning',
  plugins: [
    {
      name: 'leave-the-full-builds-out',
      setup(b) {
        b.onResolve({ filter: /^@automerge\/automerge(-subduction)?$/ }, ({ path }) => ({ path, external: true }));
      },
    },
    {
      name: 'one-repo-for-the-adapter',
      setup(b) {
        b.onResolve({ filter: /^@automerge\/automerge-repo\/slim$/ }, (args) =>
          /automerge-repo-network-messagechannel|patchwork-(plugins|filesystem)/.test(args.importer)
            ? b.resolve('site-automerge-repo/slim', { resolveDir: TASKS, kind: args.kind })
            : undefined,
        );
      },
    },
  ],
});

// ── the sheet ──
//
// Ten line items, each a quantity that is uncertain times a price that is uncertain, and
// their total. A total over 12,000 happens in about one scenario in 10^12.
let cells = { F1: 'total = SUM(C1:C10)' };
for (let r = 1; r <= 10; r++) {
  cells[`A${r}`] = '=normal(100, 15)';
  cells[`B${r}`] = '=triangular(2, 5, 12)';
  cells[`C${r}`] = `=A${r} * B${r}`;
}
let FILTERS = { F1: { kind: 'range', min: 12_000, max: 1e9 } };
/** An edit that leaves the sheet meaning what it did, and is an edit all the same. */
let EDIT = ['A1', '=normal(101, 15)'];

/** The cell that holds each example's rare question. */
const RARE = { 'Poker hands': 'B19', 'Will the money last?': 'B6', 'Kitchen renovation': 'D24' };
const named = process.argv.indexOf('--example');
if (named > 0) {
  // (the examples are TypeScript that imports nothing: vite's esbuild makes JavaScript of it)
  const esbuild = createRequire(createRequire(join(PKG, 'package.json')).resolve('vite'))('esbuild');
  const { code } = esbuild.transformSync(readFileSync(join(PKG, 'src/examples.ts'), 'utf8'), { loader: 'ts', format: 'esm' });
  const file = join(mkdtempSync(join(tmpdir(), 'ambsheets-examples-')), 'examples.mjs');
  writeFileSync(file, code);
  const { examples } = await import(pathToFileURL(file).href);
  const example = examples.find((e) => e.name === process.argv[named + 1]);
  if (!example || !RARE[example.name]) {
    console.log(`--example takes one of: ${Object.keys(RARE).join(', ')}`);
    process.exit(2);
  }
  cells = example.cells;
  FILTERS = { [RARE[example.name]]: { kind: 'values', keys: ['true'] } };
  EDIT = ['A1', example.cells.A1 + ' (edited)'];
}

// ── the checks ──

const b = await browser({ root, port: 47921, cdp: 47922, page: '/probe/index.html', show: process.argv.includes('--show'), timeout: 600_000 });
const probe = (expr) => b.js(`(async () => window.probe.${expr})()`);
const shown = () => probe('shown()');
/**
 * Waits until a search has come to its end (or a count, which an example's question can
 * have instead); how long that took, and what is shown. An answer counts once it has
 * stood for a second: a search, or a count, begins a moment after the question is asked.
 */
async function searched(since, ms = 120_000) {
  let last;
  let settled = null;
  /** What the sharing switch said along the way, in order (each once). */
  const said = [];
  while (Date.now() - since < ms) {
    last = await shown();
    if (said.at(-1) !== last.sharing) said.push(last.sharing);
    const answered = (last.kind === 'estimate' && last.answer?.startsWith('About')) || last.kind === 'exact';
    if (!answered || last.busy) settled = null;
    else if ((settled ??= Date.now()) <= Date.now() - 1_000) return { ms: settled - since, said, ...last };
    await sleep(50);
  }
  return { ms: null, said, ...last };
}
/** What the sharing switch said when the question was last asked: of the sample alone. */
let sampled = null;
/**
 * Has the sheet's question asked afresh, as someone would: the filter is taken off, and
 * once the sample is there, put on again. When it was put on. (A count that the document
 * keeps from before is forgotten, so that it is counted again.)
 */
async function ask() {
  await probe('setFilters({})');
  await probe('forget()');
  for (const until = Date.now() + 120_000; Date.now() < until; await sleep(100)) {
    const now = await shown();
    sampled = now.sharing;
    if (now.summary && !now.busy && !now.answer) break;
  }
  const t = Date.now();
  await probe(`setFilters(${J(FILTERS)})`);
  return t;
}
/** Shares the open sheet's work, as someone would: the switch, and yes to its question. Whether it is shared. */
async function share() {
  await b.waitFor(`document.querySelector('#sheet .sharing')?.textContent === 'Share the work'`, 20_000);
  await probe(`press('Share the work')`);
  await b.waitFor(`[...document.querySelectorAll('#sheet button')].some((b) => b.textContent.startsWith('Share while'))`, 5_000);
  await probe(`press('Share while')`);
  const on = await b.waitFor(`/^Sharing/.test(document.querySelector('#sheet .sharing')?.textContent ?? '')`, 30_000);
  // (and once this browser's pool serves the sheet's queue, there is someone to do pieces)
  return on && b.waitFor(`window.probe.serving().then((n) => n > 0)`, 30_000);
}
/** The answer an exact count came to, once it has. */
const exactly = `document.querySelector('#sheet .answer[data-kind="exact"] .answer-text')?.textContent.startsWith('Exactly')`;
/** What was done of the tasks watched (see page.js's watchTasks), in a line. */
const told = (seen) =>
  `${seen?.tasks.length} tasks, e.g. ${J(seen?.tasks[0]?.title)} saying ${seen?.tasks.find((t) => t.progress.length > 1)?.progress.slice(0, 3).join(' then ') ?? seen?.tasks[0]?.progress[0] ?? 'nothing'}`;
/** Whether every task watched has a title, and was done by this browser's own pool. */
const titledAndMine = (seen) =>
  !!seen && seen.tasks.length > 0 && seen.tasks.every((t) => t.title?.trim() && t.doneBy.every((pool) => pool === seen.here));
const results = [];
const check = (n, what, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${n} ${what}: ${detail}`);
};

/** How long an exact count takes: with the page's own pool, and then asked of the Tasks package. */
async function timeCounts() {
  const at = (flag) => process.argv.indexOf(flag);
  const n = Number(process.argv[at('--count') + 1]) || 9;
  const d5 = at('--d5') > 0;
  const dice = { B1: `total = SUM(A3:A${n + 2 + d5})`, C1: `=total >= ${n * 6 + 5 * d5 - 4}` };
  for (let r = 3; r <= n + 2; r++) dice[`A${r}`] = '{1 to 6}';
  if (d5) dice[`A${n + 3}`] = '{1 to 5}';
  if (at('--cores') > 0) await probe(`cores(${Number(process.argv[at('--cores') + 1])})`);
  await probe(`open(${J(await probe(`makeSheet(${J(dice)}, null)`))})`);
  const counted = async (how) => {
    await b.waitFor(`!!document.querySelector('#sheet footer.status .summary') && !document.querySelector('#sheet footer.status .story .progress')`, 60_000);
    const t = Date.now();
    await probe(`setFilters(${J({ C1: { kind: 'values', keys: ['true'] } })})`);
    const done = await b.waitFor(exactly, 300_000);
    const now = await shown();
    console.log(`${how}: ${done ? Date.now() - t + ' ms' : 'NOT COUNTED'}; ${J(now.answer)}; ${now.byCores ?? ''}${now.byOthers ? ' ' + now.byOthers : ''}${now.byCores || now.byOthers ? '' : 'no help'}`);
  };
  await counted(`${n} dice${d5 ? ' and a d5' : ''}, ${at('--cores') > 0 ? process.argv[at('--cores') + 1] + ' cores' : 'the page’s pool'}`);
  if (at('--cores') > 0) return;
  await probe('setFilters({})');
  await sleep(1_000);
  await probe('forget()');
  await probe('installTasks()');
  await share();
  await sleep(1_000);
  await probe('watchTasks()');
  await counted(`${n} dice${d5 ? ' and a d5' : ''}, through Tasks (${(await shown()).sharing})`);
  console.log(`  ${told(await probe('seenTasks()'))}`);
}

try {
  await b.waitFor('!!window.probe', 30_000);
  await probe('makeAccount()');
  if (process.argv.includes('--count')) {
    await timeCounts();
    b.stop(0);
  }
  const url = await probe(`makeSheet(${J(cells)}, ${J(named < 0 ? FILTERS : null)})`);

  // 1: no Tasks package
  await probe(`open(${J(url)})`);
  let t = await ask();
  const alone = await searched(t);
  check(1, 'with no Tasks package the sheet is searched as it always was, and nothing offers to share', alone.ms !== null && alone.sharing === null && alone.queue === null && alone.byOthers === null, `${alone.ms} ms; ${J(alone.answer)}; sharing ${J(alone.sharing)}`);

  // 2: the package arrives
  const installed = await probe('installTasks()');
  await b.waitFor(`document.querySelector('#sheet .sharing')?.textContent === 'Share the work'`, 20_000);
  const offered = await shown();
  check(2, 'once the Tasks package is installed the tool offers to share, and shares nothing until asked', installed && offered.sharing === 'Share the work' && offered.queue === null, `sharing ${J(offered.sharing)}; queue ${J(offered.queue)}`);

  // 3: shared
  const serving = await share();
  const on = await shown();
  await probe('watchTasks()');
  t = await ask();
  const shared = await searched(t);
  const pieces = await probe('seenTasks()');
  // (one browser stands in for several people here: every piece is done by its own pool, which is this computer)
  check(3, "shared: the sheet names a queue, this browser's pool serves it, and the search's result has scenarios its workers found, credited to this computer", !!serving && /^automerge:/.test(on.queue ?? '') && shared.ms !== null && /(found|checked) by this computer/.test(shared.byCores ?? '') && shared.byOthers === null && pieces?.tasks.length > 0, `${J(on.sharing)}; ${shared.ms} ms (alone: ${alone.ms} ms); ${J(shared.answer)}; ${J(shared.byCores)}; by others ${J(shared.byOthers)}`);

  // 8: what the switch says, of the sample and of the search
  const handedOut = 'Sharing · work handed out';
  check(8, "the switch says the sample was quick enough to do here, and that the search's work was handed out", sampled === 'Sharing · quick enough to do here' && shared.said.includes(handedOut) && shared.sharing === handedOut, `${J(sampled)}, then ${shared.said.map(J).join(' → ')}`);

  // 7 (of the search): what the Tasks package's pages are told
  check(7, "the queue is for the sheet, and each of the search's pieces is a task with a title, done by this browser's pool, that said how far along it was", pieces?.for === url && titledAndMine(pieces) && pieces.tasks.some((task) => task.progress.length > 0), `for ${pieces?.for === url ? 'the sheet' : J(pieces?.for)}; ${told(pieces)}`);

  // 4: an edit mid-search
  await ask();
  await sleep(1_500);
  const during = await probe('listed()');
  t = Date.now();
  await probe(`setCell(${J(EDIT[0])}, ${J(EDIT[1])})`);
  await sleep(300);
  const edited = await searched(t);
  const after = await probe('listed()');
  // (8, of the edit: what was handed out of the search before stands until the new one hands out its own)
  check(8, 'through the edit, and the search of the edited sheet, the switch said only that work was handed out', edited.said.length > 0 && edited.said.every((label) => label === handedOut), edited.said.map(J).join(' → '));
  check(4, "an edit mid-search: the old sheet's pieces were listed, and the new sheet's search is shared in turn, with none of the old left", during.length > 0 && edited.ms !== null && /(found|checked) by this computer/.test(edited.byCores ?? '') && !after.some((key) => during.includes(key)), `${during.length} listed before the edit; ${edited.ms} ms; ${J(edited.answer)}; ${J(edited.byCores)}; ${after.length} listed after`);

  // 5: closed
  await ask();
  await sleep(1_500);
  await probe('close()');
  let left = null;
  for (const until = Date.now() + 30_000; Date.now() < until; await sleep(250)) {
    left = await probe('listed()');
    if (left.length === 0) break;
  }
  check(5, 'the sheet closed mid-search: nothing is left listed on its queue', left?.length === 0, `${left?.length} listed`);

  // 6: an exact count, in blocks
  // (eight dice: few enough scenarios to count whatever help there is; 495 of them total 44 or more)
  const dice = { B1: 'total = SUM(A3:A10)', C1: '=total >= 44' };
  for (let r = 3; r <= 10; r++) dice[`A${r}`] = '{1 to 6}';
  const rare = { C1: { kind: 'values', keys: ['true'] } };
  const diceUrl = await probe(`makeSheet(${J(dice)}, null)`);
  await probe(`open(${J(diceUrl)})`);
  await share();
  await probe('watchTasks()');
  /** Puts the filter on, and waits for the exact count; how long that took, and what is shown. */
  const counted = async () => {
    const t = Date.now();
    await probe(`setFilters(${J(rare)})`);
    await b.waitFor(exactly, 180_000);
    return { ms: Date.now() - t, ...(await shown()) };
  };
  const first = await counted();
  const blocks = await probe('seenTasks()');
  await probe('setFilters({})');
  await sleep(1_000);
  const again = await counted();
  check(6, "a sheet's scenarios are counted exactly, some of them by the pool in blocks, and the answer is kept in the document for next time", /^Exactly 495 of 1\.7M/.test(first.answer ?? '') && /checked by this computer/.test(first.byCores ?? '') && first.byOthers === null && Object.keys(first.answers?.exact ?? {}).length === 1 && /^Exactly 495 of 1\.7M/.test(again.answer ?? '') && again.ms < 2_000, `${first.ms} ms; ${J(first.answer)}; ${J(first.byCores)}; kept ${J(first.answers?.exact)}; asked again: ${again.ms} ms`);

  // 7 (of the count)
  check(7, "the count's queue is for its sheet, and its blocks are tasks titled with which scenarios they count, done by this browser's pool", blocks?.for === diceUrl && titledAndMine(blocks) && blocks.tasks.some((task) => /^Count scenarios [\d,]+–[\d,]+ where C1 is true$/.test(task.title)), `for ${blocks?.for === diceUrl ? 'the sheet' : J(blocks?.for)}; ${told({ ...blocks, tasks: blocks?.tasks.filter((task) => task.title?.startsWith('Count')) ?? [] })}; besides: ${J([...new Set(blocks?.tasks.map((task) => task.title.replace(/[\d,]+/g, 'N')))])}`);
  await probe('close()');
} catch (error) {
  console.log('FAIL', error?.stack ?? error);
  results.push(false);
}
for (const line of b.logs.filter((l) => /^(error|exception)/.test(l)).slice(-20)) log('page:', line.slice(0, 400));
b.stop(results.every(Boolean) ? 0 : 1);
