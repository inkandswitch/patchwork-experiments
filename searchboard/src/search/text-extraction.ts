const DEFAULT_RULES: Record<string, string> = {
  essay: "$.content",
  markdown: "$.content",
  tldraw: "$.store.*.props.text",
  file: "$.content",
  todo: "$.title, $.todos[*].description",
  chat: "$.title, $.messages[*].content.text",
};

/** The types whose text this knows where to find; others get every string they hold. */
export const TEXT_TYPES: ReadonlySet<string> = new Set(Object.keys(DEFAULT_RULES));

export function extractText(doc: unknown, docType: string): string {
  const rule = DEFAULT_RULES[docType];
  if (rule) {
    const parts = extractViaJsonPath(doc, rule);
    if (parts.length > 0) return parts.join("\n");
  }
  return extractAllStrings(doc).join("\n");
}

function extractViaJsonPath(doc: unknown, pathExpr: string): string[] {
  const exprs = pathExpr
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const results: string[] = [];

  for (const expr of exprs) {
    try {
      const values = evaluateSimpleJsonPath(doc, expr);
      for (const v of values) {
        if (typeof v === "string" && v.length > 0) results.push(v);
      }
    } catch {
      // invalid expression -- skip
    }
  }

  return results;
}

/**
 * Minimal JSONPath evaluator supporting $.field, $.field.nested,
 * $.field[*].child, and $.field.*.child patterns.
 * Avoids pulling in jsonpath-plus as a dependency.
 */
function evaluateSimpleJsonPath(obj: unknown, path: string): unknown[] {
  if (!path.startsWith("$")) return [];
  const parts = path.slice(1).split(/\./).filter(Boolean);

  let current: unknown[] = [obj];

  for (const part of parts) {
    const next: unknown[] = [];
    for (const node of current) {
      if (node == null || typeof node !== "object") continue;

      if (part === "*") {
        if (Array.isArray(node)) {
          next.push(...node);
        } else {
          next.push(...Object.values(node as Record<string, unknown>));
        }
      } else if (part.endsWith("[*]")) {
        const key = part.slice(0, -3);
        const val = (node as Record<string, unknown>)[key];
        if (Array.isArray(val)) {
          next.push(...val);
        }
      } else {
        const val = (node as Record<string, unknown>)[part];
        if (val !== undefined) next.push(val);
      }
    }
    current = next;
  }

  return current;
}

// Skip data URIs ("data:image/png;base64,...")
const DATA_URI_RE = /^data:/;
// Skip inline SVG markup ("<svg ..." or "<svg>...")
const SVG_RE = /^<svg[\s>]/i;

function isJunkString(s: string): boolean {
  if (s.length < 5) return true;
  if (DATA_URI_RE.test(s)) return true;
  if (SVG_RE.test(s)) return true;
  return false;
}

function extractAllStrings(obj: unknown): string[] {
  const results: string[] = [];

  function walk(val: unknown) {
    if (typeof val === "string") {
      if (!isJunkString(val)) results.push(val);
    } else if (Array.isArray(val)) {
      for (const item of val) walk(item);
    } else if (val && typeof val === "object") {
      for (const v of Object.values(val as Record<string, unknown>)) walk(v);
    }
  }

  walk(obj);
  return results;
}
