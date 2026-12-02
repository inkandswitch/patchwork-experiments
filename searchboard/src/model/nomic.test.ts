import { expect, it } from "vitest";
import { MAX_CHARS, modelInput } from "./nomic.ts";

it("gives the model the start of a long text, with its purpose's prefix", () => {
  const long = "x".repeat(MAX_CHARS * 30);
  const input = modelInput(long, "clustering");
  expect(input.startsWith("clustering: ")).toBe(true);
  expect(input.length).toBe("clustering: ".length + MAX_CHARS);
  expect(modelInput("short", "search")).toBe("search_query: short");
});
