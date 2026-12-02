// Values crossing the worker boundary. Structured cloning keeps Maps, Sets and
// bytes but drops classes, so an ImmutableString (how title/type are stored) is
// tagged on the way across and rebuilt with the receiving side's Automerge.

export const IMMUTABLE_TAG = "@searchboard/immutable";

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== "object") return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

export function encodeValue(
  v: unknown,
  isImmutable: (v: unknown) => boolean
): unknown {
  if (isImmutable(v)) return { [IMMUTABLE_TAG]: String(v) };
  if (Array.isArray(v)) return v.map((x) => encodeValue(x, isImmutable));
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v))
      out[k] = encodeValue(x, isImmutable);
    return out;
  }
  return v;
}

export function decodeValue(
  v: unknown,
  makeImmutable: (s: string) => unknown
): unknown {
  if (Array.isArray(v)) return v.map((x) => decodeValue(x, makeImmutable));
  if (isPlainObject(v)) {
    if (typeof v[IMMUTABLE_TAG] === "string" && Object.keys(v).length === 1)
      return makeImmutable(v[IMMUTABLE_TAG] as string);
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v))
      out[k] = decodeValue(x, makeImmutable);
    return out;
  }
  return v;
}
