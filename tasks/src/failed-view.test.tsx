// What a view of this package shows when something in it throws: what went
// wrong, said once while it stays, and again if it comes back after the view
// has recovered; and it tries again every RETRY_MS.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSignal, ErrorBoundary } from 'solid-js';
import { render } from 'solid-js/web';
import { failedView, RETRY_MS } from './failed-view';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a view that threw', () => {
  it('says so once while the failure stays, tries again, shows itself once mended, and says a new failure of the same kind again', async () => {
    vi.useFakeTimers();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const [broken, setBroken] = createSignal(true);
    // (read where it is shown, so that it can break again while shown, as a document can go)
    const words = () => {
      if (broken()) throw new Error('doc not here');
      return 'fine';
    };
    const Child = () => <p class="fine">{words()}</p>;
    const element = document.createElement('div');
    const failed = failedView('this queue');
    const dispose = render(() => <ErrorBoundary fallback={failed}>{<Child />}</ErrorBoundary>, element);
    const seen = () => ({
      errors: errors.mock.calls.length,
      alerts: element.querySelectorAll('[role="alert"]').length,
      text: element.textContent,
    });

    expect(seen()).toMatchObject({ errors: 1, alerts: 1 });
    expect(seen().text).toMatch(/^Something went wrong showing this queue\.doc not hereTrying again in a moment\.$/);
    // tried again, and failed the same way: shown, not said again
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(seen()).toMatchObject({ errors: 1, alerts: 0 });
    expect(seen().text).toMatch(/^Something went wrong/);

    // mended: the view, at the next try
    setBroken(false);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(seen()).toMatchObject({ errors: 1, text: 'fine' });

    // and broken again, later, the same way: said again
    setBroken(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen()).toMatchObject({ errors: 2, alerts: 1 });
    dispose();
  });
});
