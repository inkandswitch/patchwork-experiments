import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import { ImmutableString } from "@automerge/automerge/slim";
import type {
  Indexer,
  DocMeta,
  ParsedQuery,
  SearchResult,
} from "../search/types.ts";

type TitleState = Map<AutomergeUrl, string>;

export const titleIndexer: Indexer<ImmutableString, TitleState> = {
  version: 4,

  async extract(_doc: unknown, meta: DocMeta): Promise<ImmutableString> {
    return new ImmutableString(meta.name);
  },

  init(): TitleState {
    return new Map();
  },

  apply(
    state: TitleState,
    docUrl: AutomergeUrl,
    data: ImmutableString | null,
  ): TitleState {
    if (data) state.set(docUrl, String(data).toLowerCase());
    else state.delete(docUrl);
    return state;
  },

  async query(
    q: ParsedQuery,
    state: TitleState,
    urlSet?: Set<AutomergeUrl> | null,
  ): Promise<SearchResult[]> {
    if (q.terms.length === 0) return [];

    const results: SearchResult[] = [];

    for (const [url, titleLower] of state) {
      if (urlSet && !urlSet.has(url)) continue;

      let score = 0;
      let hits = 0;
      for (const term of q.terms) {
        if (titleLower.includes(term)) {
          hits++;
          score += 0.5;
          if (titleLower.startsWith(term)) score += 0.3;
        }
      }

      if (hits === q.terms.length && score > 0) {
        results.push({ docUrl: url, score });
      }
    }

    return results;
  },
};
