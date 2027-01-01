import { expect, test } from "bun:test";
import { trendPreview } from "./trend-preview";

test("tapping a subtitle keeps it open until a second tap or dismissal", () => {
  const tap = { type: "toggle", word: "EU" } as const;
  const open = trendPreview(null, tap);
  expect(open?.word).toBe("EU");
  expect(trendPreview(open, { type: "leave", word: "EU" })).toBe(open);
  expect(trendPreview(open, tap)).toBeNull();
  expect(trendPreview(open, { type: "dismiss", word: "EU" })).toBeNull();
});

test("a click pins a hover preview even if a delayed pointer leave fires", () => {
  const hover = { type: "hover", word: "BBC" } as const;
  const leave = { type: "leave", word: "BBC" } as const;
  const preview = trendPreview(null, hover);
  expect(trendPreview(preview, leave)).toBeNull();
  const pinned = trendPreview(preview, { type: "toggle", word: "BBC" });
  expect(pinned?.word).toBe("BBC");
  expect(trendPreview(pinned, hover)).toBe(pinned);
  expect(trendPreview(pinned, leave)).toBe(pinned);
});

test("switching icons replaces the quote and ignores late events from the old chip", () => {
  const first = trendPreview(null, { type: "toggle", word: "EU" });
  const next = trendPreview(first, { type: "toggle", word: "NHS" });
  expect(next?.word).toBe("NHS");
  expect(trendPreview(next, { type: "dismiss", word: "EU" })).toBe(next);
  const focused = trendPreview(next, { type: "focus", word: "BBC" });
  expect(focused?.word).toBe("BBC");
  expect(trendPreview(focused, { type: "leave", word: "BBC" })).toBe(focused);
  expect(trendPreview(focused, { type: "toggle", word: "BBC" })).toBeNull();
});
