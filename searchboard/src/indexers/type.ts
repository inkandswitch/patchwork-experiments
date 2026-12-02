import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import { ImmutableString } from "@automerge/automerge/slim";
import type { Indexer, DocMeta, ParsedQuery } from "../search/types.ts";

type TypeState = {
  byType: Map<string, Set<AutomergeUrl>>;
  byDoc: Map<AutomergeUrl, string>;
};

export const typeIndexer: Indexer<ImmutableString, TypeState> = {
  version: 4,

  async extract(_doc: unknown, meta: DocMeta): Promise<ImmutableString> {
    return new ImmutableString(meta.type);
  },

  init(): TypeState {
    return { byType: new Map(), byDoc: new Map() };
  },

  apply(state: TypeState, docUrl: AutomergeUrl, data: ImmutableString | null): TypeState {
    const old = state.byDoc.get(docUrl);
    if (old !== undefined) {
      state.byDoc.delete(docUrl);
      const set = state.byType.get(old);
      if (set) {
        set.delete(docUrl);
        if (set.size === 0) state.byType.delete(old);
      }
    }
    if (data) {
      const t = String(data);
      state.byDoc.set(docUrl, t);
      let set = state.byType.get(t);
      if (!set) { set = new Set(); state.byType.set(t, set); }
      set.add(docUrl);
    }
    return state;
  },

  filter(query: ParsedQuery, state: TypeState): Set<AutomergeUrl> | null {
    const t = query.filters["type"];
    if (!t) return null;
    return state.byType.get(t) ?? new Set();
  },
};
