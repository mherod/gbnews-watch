import { expect, test } from "bun:test";
import { mentionIndex, swipeStep, trendPreview } from "./trend-preview";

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

test("browsing pins a particular broadcast time until the reader dismisses or changes topic", () => {
  const hovered = trendPreview(null, { type: "hover", word: "EU" });
  const select = { type: "select", word: "EU", at: 120 } as const;
  const reading = trendPreview(hovered, select);
  expect(reading).toEqual({ word: "EU", pinned: true, at: 120 });
  for (const type of ["leave", "hover", "focus"] as const) {
    expect(trendPreview(reading, { type, word: "EU" })).toBe(reading);
  }
  const switched = trendPreview(reading, { type: "toggle", word: "NHS" });
  expect(switched?.at).toBeUndefined();
  expect(trendPreview(switched, select)).toBe(switched);
  expect(trendPreview(reading, { type: "toggle", word: "EU" })).toBeNull();
  expect(trendPreview(null, select)).toBeNull();
});

test("new matches and older history leave a selected quote in place, then advance on expiry", () => {
  const initial = [{ at: 120 }, { at: 180 }];
  expect(mentionIndex(initial)).toBe(1);
  const updated = [{ at: 60 }, ...initial, { at: 220 }];
  expect(mentionIndex(updated, 120)).toBe(1);
  expect(mentionIndex(updated)).toBe(3);
  expect(mentionIndex(updated.slice(2), 120)).toBe(0);
  expect(mentionIndex([], 120)).toBe(-1);
});

test("a horizontal flick goes back or forward, a tap or vertical drag stays put", () => {
  expect(swipeStep(92, -5)).toBe(-1);
  expect(swipeStep(-80, 16)).toBe(1);
  for (const [dx, dy] of [[0, 0], [15, -1], [60, 80], [-40, -35]] as const) {
    expect(swipeStep(dx, dy)).toBe(0);
  }
});
