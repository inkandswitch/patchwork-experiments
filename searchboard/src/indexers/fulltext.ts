import type { AutomergeUrl } from "@automerge/automerge-repo/slim";
import MiniSearch from "../minisearch/index.ts";
import type {
  Indexer,
  DocMeta,
  ParsedQuery,
  SearchResult,
} from "../search/types.ts";
import { extractText } from "../search/text-extraction.ts";

const MAX_TEXT_BYTES = 100_000;
const MAX_UNIQUE_TERMS = 1000;
const MAX_TOKEN_LENGTH = 25;

type FulltextData = Record<string, number>;

const msTokenize = MiniSearch.getDefault("tokenize") as (text: string) => string[];
const msProcessTerm = MiniSearch.getDefault("processTerm") as (term: string) => string | null;

// Pure digit strings over 8 chars are almost certainly IDs/timestamps, not
// search-worthy prose. Short numbers ("2024", "404") are kept.
const LONG_DIGITS_RE = /^\d{9,}$/;

function isJunkTerm(t: string): boolean {
  if (LONG_DIGITS_RE.test(t)) return true;
  return false;
}

function buildTermCounts(text: string): FulltextData {
  const raw = msTokenize(text);
  const counts: FulltextData = Object.create(null);
  let unique = 0;
  for (const rawTerm of raw) {
    const term = msProcessTerm(rawTerm);
    if (!term || term.length < 2 || term.length > MAX_TOKEN_LENGTH) continue;
    if (isJunkTerm(term)) continue;
    if (counts[term]) {
      counts[term]++;
    } else {
      if (unique >= MAX_UNIQUE_TERMS) continue;
      counts[term] = 1;
      unique++;
    }
  }
  // Automerge rejects null-prototype objects; spreading copies the terms
  // (even one named "__proto__") onto a plain object.
  return { ...counts };
}

function createMiniSearch(): MiniSearch {
  return new MiniSearch({
    fields: ["text"],
    storeFields: [],
    searchOptions: {
      prefix: true,
      combineWith: "AND",
      fuzzy: 0.2,
    },
  });
}

export const fulltextIndexer: Indexer<FulltextData, MiniSearch> = {
  version: 8,

  async extract(doc: unknown, meta: DocMeta): Promise<FulltextData> {
    let text = extractText(doc, meta.type);
    if (text.length > MAX_TEXT_BYTES) text = text.slice(0, MAX_TEXT_BYTES);
    return buildTermCounts(text);
  },

  init(): MiniSearch {
    return createMiniSearch();
  },

  apply(
    ms: MiniSearch,
    docUrl: AutomergeUrl,
    data: FulltextData | null,
  ): MiniSearch {
    if (ms.has(docUrl)) ms.discard(docUrl);
    if (data) {
      ms.addTerms(docUrl, data);
    }
    return ms;
  },

  async query(
    q: ParsedQuery,
    ms: MiniSearch,
    urlSet?: Set<AutomergeUrl> | null,
  ): Promise<SearchResult[]> {
    if (q.terms.length === 0) return [];

    const results = ms.search(q.terms.join(" "));
    if (results.length === 0) return [];

    const maxScore = Math.max(results[0].score, 0.001);
    const out: SearchResult[] = [];
    for (const r of results) {
      const url = r.id as AutomergeUrl;
      if (urlSet && !urlSet.has(url)) continue;
      out.push({ docUrl: url, score: r.score / maxScore });
    }
    return out;
  },
};
