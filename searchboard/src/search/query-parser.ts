import type { ParsedQuery } from "./types.ts";

export type QuerySpan = {
  start: number;
  end: number;
  type: "filter-key" | "filter-value" | "phrase" | "term";
};

/**
 * Parse a search string into terms and filters.
 *
 * Syntax:
 *   bare words       -> terms (split on whitespace, lowercased)
 *   "quoted strings"  -> tokenized into terms (quotes are visual-only)
 *   key:value         -> filters (e.g. type:markdown)
 */
export function parseQuery(input: string): ParsedQuery {
  const terms: string[] = [];
  const filters: Record<string, string> = {};

  let i = 0;
  const len = input.length;

  while (i < len) {
    if (input[i] === " " || input[i] === "\t") {
      i++;
      continue;
    }

    if (input[i] === '"') {
      i++;
      let phrase = "";
      while (i < len && input[i] !== '"') {
        phrase += input[i];
        i++;
      }
      if (i < len) i++;
      for (const w of phrase.toLowerCase().split(/\s+/)) {
        if (w) terms.push(w);
      }
      continue;
    }

    let token = "";
    while (i < len && input[i] !== " " && input[i] !== "\t") {
      if (input[i] === '"') {
        i++;
        while (i < len && input[i] !== '"') {
          token += input[i];
          i++;
        }
        if (i < len) i++;
      } else {
        token += input[i];
        i++;
      }
    }

    if (!token) continue;

    const colonIdx = token.indexOf(":");
    if (colonIdx > 0 && colonIdx < token.length - 1) {
      const key = token.slice(0, colonIdx);
      const value = token.slice(colonIdx + 1);
      filters[key] = value;
    } else {
      terms.push(token.toLowerCase());
    }
  }

  return { terms, filters };
}

/**
 * Return character-offset spans for each token in the input, tagged by type.
 * Used by the UI to overlay DSL highlighting on the search input.
 */
export function getQuerySpans(input: string): QuerySpan[] {
  const spans: QuerySpan[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    if (input[i] === " " || input[i] === "\t") {
      i++;
      continue;
    }

    // quoted phrase: "..."
    if (input[i] === '"') {
      const start = i;
      i++;
      while (i < len && input[i] !== '"') i++;
      if (i < len) i++; // closing quote
      spans.push({ start, end: i, type: "phrase" });
      continue;
    }

    // token (non-whitespace run, may contain key:"value")
    const tokenStart = i;
    while (i < len && input[i] !== " " && input[i] !== "\t") {
      if (input[i] === '"') {
        i++;
        while (i < len && input[i] !== '"') i++;
        if (i < len) i++;
      } else {
        i++;
      }
    }

    const raw = input.slice(tokenStart, i);
    const colonIdx = raw.indexOf(":");
    if (colonIdx > 0) {
      // key + colon in one span (colon shares key color)
      spans.push({
        start: tokenStart,
        end: tokenStart + colonIdx + 1,
        type: "filter-key",
      });
      // value span only if there's text after the colon
      if (colonIdx < raw.length - 1) {
        spans.push({
          start: tokenStart + colonIdx + 1,
          end: i,
          type: "filter-value",
        });
      }
    } else {
      spans.push({ start: tokenStart, end: i, type: "term" });
    }
  }

  return spans;
}
