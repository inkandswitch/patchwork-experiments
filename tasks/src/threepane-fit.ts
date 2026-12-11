import type { AutomergeUrl, Repo } from '@automerge/automerge-repo/slim';
import { startPoolHost } from './browser/pool-host';
import { TRAY_COMPONENT_ID } from './ids';
import { ownQueue } from './task-client.js';

// Threepane, unlike the tiling frame, mounts no `background` components and
// shows in its tray only what its config document lists (threepane/src in
// patchwork-base). So in threepane nothing of Tasks runs when a page loads:
// no pool serves the person's queues, and there is no badge to see what it
// does. This fits Tasks in until patchwork-base's branch
// threepane-background-and-tray is deployed. Run once per page when the
// package loads, it waits for the account and, in a threepane page only:
//
// - starts the pool, as the frame would by mounting the background component
//   (pool-starter.ts). The branch's first commit, which mounts `background`
//   components, retires this half. Holding the pool is counted, so a frame
//   that also mounts the component does no harm meanwhile.
// - puts the badge at the end of the tray, once per browser, and never when
//   the config's `trayRemoved` names it. (A browser with an older copy of
//   the config may still list it again; on that branch `trayRemoved` wins
//   over `tray`, so it stays out.) The branch's second commit, which shows
//   the registry's `system-tray` items and lets a person remove them
//   (recording that in `trayRemoved`), retires this half.
//
// Delete this file, and its import in index.ts, once that branch is deployed.

/** The frame tool ids an account names when its frame is threepane (its old id still loads it). */
const THREEPANE_FRAMES = ['threepane', 'patchwork-frame'];

/** Where this browser remembers that it put the badge on an account's tray. */
export const TRAY_ADDED_KEY = 'tasks-next:threepane-tray-added:';

/** How often, and how many times, the page is looked at for its account. */
const LOOK_MS = 250;
const LOOKS = 240;

type Slot = string | [string, string];
type ThreepaneConfig = { tray?: Slot[]; trayRemoved?: string[] };
type Account = { frameToolId?: string; tools?: Record<string, string> };

const slotId = (slot: Slot) => (Array.isArray(slot) ? slot[0] : slot);

/**
 * Fits Tasks into a threepane page, if this is one. Resolves once done or
 * once it is plain there is nothing to do; never throws.
 */
export async function fitIntoThreepane(
  page: any = globalThis,
  sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<'fitted' | 'not threepane' | 'no account'> {
  let accountHandle: any;
  for (let look = 0; look < LOOKS && !(accountHandle = page.accountDocHandle); look++) {
    await sleep(LOOK_MS);
  }
  const repo: Repo | undefined = page.repo;
  if (!accountHandle || !repo) {
    return 'no account';
  }
  await accountHandle.whenReady?.();
  const account: Account | undefined = accountHandle.doc?.();
  if (!account || !THREEPANE_FRAMES.includes(account.frameToolId ?? '')) {
    return 'not threepane';
  }

  // what the frame's background component would do (pool-starter.ts), for
  // as long as the page lives; asked with no element, the client finds the
  // page's tool-storage provider itself
  startPoolHost(repo);
  ownQueue(repo).catch((error: Error) =>
    console.warn(`tasks: no queue of your own could be had here: ${error?.message ?? error}`),
  );

  await putBadgeOnTray(repo, accountHandle.url, account.tools?.threepane, page.localStorage);
  return 'fitted';
}

/**
 * Adds the badge to the end of threepane's tray, unless it is there, the
 * person took it out (`trayRemoved`), or this browser has added it before.
 */
async function putBadgeOnTray(
  repo: Repo,
  accountUrl: string,
  configUrl: string | undefined,
  store?: Storage,
) {
  const remembered = TRAY_ADDED_KEY + accountUrl;
  if (!configUrl || store?.getItem(remembered)) {
    return;
  }
  try {
    const config = await repo.find<ThreepaneConfig>(configUrl as AutomergeUrl);
    config.change((doc) => {
      if (!Array.isArray(doc.tray)) {
        return; // threepane writes its defaults first
      }
      if (
        Array.isArray(doc.trayRemoved) &&
        doc.trayRemoved.some((id) => id === TRAY_COMPONENT_ID)
      ) {
        return; // the person took it out
      }
      if (!doc.tray.some((slot) => slotId(slot) === TRAY_COMPONENT_ID)) {
        doc.tray.push(TRAY_COMPONENT_ID);
      }
    });
    if (config.doc()?.tray?.some((slot) => slotId(slot) === TRAY_COMPONENT_ID)) {
      store?.setItem(remembered, '1');
    }
  } catch (error: any) {
    console.warn(
      `tasks: the badge could not be put on threepane's tray: ${error?.message ?? error}`,
    );
  }
}
