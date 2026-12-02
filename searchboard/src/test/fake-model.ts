// A stand-in for the embedding model (model/nomic.ts) in tests: the real one
// is a 137 MB download. Each text becomes a unit vector of its letter counts,
// so texts that share words point the same way and the maths downstream
// (cosine similarity, clustering) still means something.
import { vi } from "vitest";
import type { Purpose } from "../model/nomic.ts";

export function fakeVector(text: string): Float32Array {
  const v = new Float32Array(768);
  for (const ch of text.toLowerCase())
    if (ch >= "a" && ch <= "z") v[ch.charCodeAt(0) - 97] += 1;
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

export const embedTexts = vi.fn(async (texts: string[], _purpose: Purpose) => ({
  vectors: texts.map(fakeVector),
  device: "wasm" as const,
}));
