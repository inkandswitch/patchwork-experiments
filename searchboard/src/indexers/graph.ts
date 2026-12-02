import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import type { Indexer, DocMeta } from "../search/types.ts";

export type GraphState = {
  outgoing: Map<AutomergeUrl, Set<AutomergeUrl>>;
  incoming: Map<AutomergeUrl, Set<AutomergeUrl>>;
};

const AM_URL_RE = /automerge:[1-9A-HJ-NP-Za-km-z]{20,100}/g;

export const graphIndexer: Indexer<AutomergeUrl[], GraphState> = {
  version: 1,

  async extract(doc: unknown, meta: DocMeta) {
    const links = new Set<AutomergeUrl>();
    (function walk(v: unknown) {
      if (typeof v === "string") {
        for (const m of v.matchAll(AM_URL_RE)) {
          const url = m[0] as AutomergeUrl;
          if (url !== meta.url) links.add(url);
        }
      } else if (Array.isArray(v)) {
        for (const item of v) walk(item);
      } else if (v && typeof v === "object") {
        for (const val of Object.values(v as Record<string, unknown>)) walk(val);
      }
    })(doc);
    return [...links];
  },

  init: () => ({ outgoing: new Map(), incoming: new Map() }),

  apply(state, docUrl, data) {
    const old = state.outgoing.get(docUrl);
    if (old) for (const t of old) state.incoming.get(t)?.delete(docUrl);

    if (data?.length) {
      const set = new Set(data);
      state.outgoing.set(docUrl, set);
      for (const t of set) {
        let inc = state.incoming.get(t);
        if (!inc) state.incoming.set(t, (inc = new Set()));
        inc.add(docUrl);
      }
    } else {
      state.outgoing.delete(docUrl);
    }
    return state;
  },
};
