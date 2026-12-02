// Loads the 2D map (MapView.tsx), and with it this package's deck.gl and
// luma.gl, beside whatever other copies the page already has.
//
// Both libraries mark the page as theirs when they load (globalThis.deck,
// globalThis.luma) and throw if a different version has marked it first:
// they assume one app per page. In Patchwork every package bundles its own,
// so another tool's deck.gl may well be here. Each copy works through its own
// modules, not through those globals, so the map's copy loads with the
// other's marks set aside, and they are put back after.

type Marks = { deck?: unknown; luma?: unknown };

let loading: Promise<typeof import("./MapView.tsx")> | null = null;

export function loadMapView(): Promise<typeof import("./MapView.tsx")> {
  loading ??= (async () => {
    const page = globalThis as Marks;
    const others: Marks = { deck: page.deck, luma: page.luma };
    delete page.deck;
    delete page.luma;
    try {
      return await import("./MapView.tsx");
    } finally {
      // the first copy here keeps the marks; ours, if it was the first
      if (others.deck !== undefined) page.deck = others.deck;
      if (others.luma !== undefined) page.luma = others.luma;
    }
  })();
  loading.catch(() => {
    loading = null;
  });
  return loading;
}
