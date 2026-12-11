// The dev harness with a stand-in for the Tasks package: `pnpm dev`, then /share.html.
//
// Sharing a sheet's work with other people needs Patchwork and the Tasks package
// (src/ui/sharing.ts). This page pretends they are there, so that what a person sees of
// sharing can be looked at (and photographed) on its own: the switch, how many machines
// are helping, and the credit for what they did. The "others" are this machine's other
// cores (ui/pool.ts), so the work done is real; only the people are made up.
//
//   ?example=N    start from the N-th example (as in main.ts)
//   &others=N     how many other machines join once sharing is on (2 by default)
//   &on           start with sharing already on
//   &before=N     how many others are already sharing it before this browser joins
//   &problem      turning it on fails, as it would with a broken queue

import { Repo } from '@automerge/automerge-repo';
import { createSignal } from 'solid-js';
import { AmbsheetDatatype, type AmbsheetDoc } from '../src/datatype';
import { examples } from '../src/examples';
import type { Sharing } from '../src/host';
import { posOf } from '../src/lang/values';
import { mount } from '../src/mount';
import { pagePool } from '../src/ui/pool';

const params = new URLSearchParams(location.search);
const repo = new Repo({ network: [] });
const handle = repo.create<AmbsheetDoc>();
handle.change((doc) => AmbsheetDatatype.init(doc));

const example = examples[Number(params.get('example') ?? -1)];
if (example) {
  handle.change((doc) => {
    for (const [addr, text] of Object.entries(example.cells)) {
      const { row, col } = posOf(addr);
      doc.data[row][col] = text;
    }
    if (example.filters) doc.filters = example.filters;
  });
}

const others = Number(params.get('others') ?? 2);

function standInSharing(): Sharing {
  const [on, setOn] = createSignal(params.has('on'));
  // (the others who are already at it, before this browser joins: `&before=N`)
  const before = Number(params.get('before') ?? 0);
  const [othersNow, setOthersNow] = createSignal(on() ? others : before);
  const [problem, setProblem] = createSignal<string | null>(null);
  let joining: ReturnType<typeof setTimeout> | undefined;
  const join = () => {
    const next = () => {
      if (othersNow() >= others) return;
      joining = setTimeout(() => {
        setOthersNow(othersNow() + 1);
        next();
      }, 1200);
    };
    next();
  };
  const cores = pagePool();
  return {
    // (while it is on, what the pool does stands for what other people's machines would)
    env: {
      slots: () => cores.slots(),
      ask: (piece) => {
        const asked = cores.ask(piece);
        if (!on()) return asked;
        return { ...asked, found: asked.found.then((found) => found && { ...found, by: 'others' as const }) };
      },
    },
    available: () => true,
    on,
    turnOn() {
      if (params.has('problem')) {
        setProblem('The task queue this sheet names could not be found.');
        return;
      }
      setProblem(null);
      setOn(true);
      join();
    },
    turnOff() {
      clearTimeout(joining);
      setOn(false);
      setOthersNow(before);
    },
    others: othersNow,
    problem,
  };
}

const cleanup = mount(handle as any, document.getElementById('root')!, { sharing: () => standInSharing() }, example?.opensAt);
Object.assign(window, { repo, handle, cleanup });
