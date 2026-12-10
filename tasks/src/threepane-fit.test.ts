// In a threepane page Tasks starts the pool and puts its badge on the tray
// once, unless the person took it out (`trayRemoved`); anywhere else it does
// nothing.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TRAY_COMPONENT_ID } from './ids';

const started: unknown[] = [];
const asked: unknown[][] = [];
vi.mock('./browser/pool-host', () => ({
  startPoolHost: (repo: unknown) => {
    started.push(repo);
    return () => {};
  },
}));
vi.mock('./task-client.js', () => ({
  ownQueue: (...args: unknown[]) => {
    asked.push(args);
    return Promise.resolve('automerge:own');
  },
}));

const { fitIntoThreepane, TRAY_ADDED_KEY } = await import('./threepane-fit');

const CONFIG = 'automerge:config';
const ACCOUNT = 'automerge:account';

function page(
  account: object | undefined,
  tray: unknown[] | null = ['theme-tray', 'llm-config-tray'],
  trayRemoved?: unknown,
) {
  const config: { tray?: unknown[]; trayRemoved?: unknown } = {
    tray: tray ?? undefined,
    ...(trayRemoved !== undefined ? { trayRemoved } : {}),
  };
  const items = new Map<string, string>();
  const repo = {
    find: async (url: string) => {
      expect(url).toBe(CONFIG);
      return { change: (fn: (doc: typeof config) => void) => fn(config), doc: () => config };
    },
  };
  return {
    config,
    items,
    page: {
      repo,
      accountDocHandle: account && { url: ACCOUNT, whenReady: async () => {}, doc: () => account },
      localStorage: {
        getItem: (k: string) => items.get(k) ?? null,
        setItem: (k: string, v: string) => items.set(k, v),
      },
    },
  };
}

const noWait = async () => {};

describe('fitting into threepane', () => {
  beforeEach(() => {
    started.length = 0;
    asked.length = 0;
  });

  it('in a threepane page, starts the pool, asks for own with no element, and puts the badge at the end of the tray', async () => {
    const at = page({ frameToolId: 'threepane', tools: { threepane: CONFIG } });
    expect(await fitIntoThreepane(at.page, noWait)).toBe('fitted');
    expect(started).toEqual([at.page.repo]);
    expect(asked).toEqual([[at.page.repo]]);
    expect(at.config.tray).toEqual(['theme-tray', 'llm-config-tray', TRAY_COMPONENT_ID]);
    expect(at.items.get(TRAY_ADDED_KEY + ACCOUNT)).toBe('1');
  });

  it('knows threepane by its old frame id too', async () => {
    const at = page({ frameToolId: 'patchwork-frame', tools: { threepane: CONFIG } });
    expect(await fitIntoThreepane(at.page, noWait)).toBe('fitted');
  });

  it('puts the badge on once: taken off afterwards, it is not put back', async () => {
    const at = page({ frameToolId: 'threepane', tools: { threepane: CONFIG } });
    await fitIntoThreepane(at.page, noWait);
    at.config.tray = ['theme-tray'];
    await fitIntoThreepane(at.page, noWait);
    expect(at.config.tray).toEqual(['theme-tray']);
  });

  it('never puts the badge on a tray the person took it out of, in a browser that has not put it there before', async () => {
    const at = page({ frameToolId: 'threepane', tools: { threepane: CONFIG } }, ['theme-tray'], [
      'llm-config-tray',
      TRAY_COMPONENT_ID,
    ]);
    expect(await fitIntoThreepane(at.page, noWait)).toBe('fitted');
    expect(started).toEqual([at.page.repo]);
    expect(at.config.tray).toEqual(['theme-tray']);
    expect(at.items.size).toBe(0);
  });

  it('puts the badge on where `trayRemoved` names other items only, or is not a list', async () => {
    for (const removed of [['llm-config-tray'], [], 'task-tray', { [TRAY_COMPONENT_ID]: true }]) {
      const at = page({ frameToolId: 'threepane', tools: { threepane: CONFIG } }, ['theme-tray'], removed);
      await fitIntoThreepane(at.page, noWait);
      expect(at.config.tray, JSON.stringify(removed)).toEqual(['theme-tray', TRAY_COMPONENT_ID]);
    }
  });

  it('leaves a tray that has the badge already as it is, in either slot form', async () => {
    const at = page({ frameToolId: 'threepane', tools: { threepane: CONFIG } }, [
      [TRAY_COMPONENT_ID, 'automerge:x'],
      'theme-tray',
    ]);
    await fitIntoThreepane(at.page, noWait);
    expect(at.config.tray).toEqual([[TRAY_COMPONENT_ID, 'automerge:x'], 'theme-tray']);
  });

  it('writes no tray where threepane has not made one yet', async () => {
    const at = page({ frameToolId: 'threepane', tools: { threepane: CONFIG } }, null);
    await fitIntoThreepane(at.page, noWait);
    expect(at.config.tray).toBeUndefined();
    expect(at.items.size).toBe(0);
  });

  it('does nothing in another frame', async () => {
    const at = page({ frameToolId: 'patchwork-frame-tiling', tools: { threepane: CONFIG } });
    expect(await fitIntoThreepane(at.page, noWait)).toBe('not threepane');
    expect(started).toEqual([]);
    expect(asked).toEqual([]);
    expect(at.config.tray).toEqual(['theme-tray', 'llm-config-tray']);
  });

  it('does nothing in a page with no account, after looking for a while', async () => {
    const at = page(undefined);
    let looks = 0;
    expect(await fitIntoThreepane(at.page, async () => void looks++)).toBe('no account');
    expect(looks).toBeGreaterThan(10);
    expect(started).toEqual([]);
  });
});
