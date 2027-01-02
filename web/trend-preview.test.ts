import { expect, test } from "bun:test";
import { mentionIndex, mentionTimeline, nearestMentionIndex, swipeStep, trendPreview } from "./trend-preview";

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
  expect(trendPreview(reading, { type: "hover", word: "NHS" })).toBe(reading);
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

const start = Date.parse("2026-12-31T23:00:00Z");
const minute = 60_000;
const programme = { start, end: start + 120 * minute };
const minutesIn = (...minutes: number[]) => minutes.map(m => ({ at: start + m * minute }));

test("timeline positions use the scheduled programme across midnight and stay put as time advances", () => {
  const mentions = minutesIn(0, 6, 30, 90);
  const first = mentionTimeline(mentions, programme, start + 96 * minute);
  expect(first).toEqual({ positions: [0, 5, 25, 75], available: 0, live: 80 });
  const next = mentionTimeline(minutesIn(0, 6, 30, 90, 114), programme, start + 117 * minute);
  expect(next?.positions.slice(0, 4)).toEqual(first?.positions);
  expect(next?.positions[4]).toBe(95);
  expect(next?.live).toBe(97.5);
});

test("a single mention and late captions keep their place on the full programme scale", () => {
  const when = start + 72 * minute;
  const late = mentionTimeline(minutesIn(60), programme, when, start + 30 * minute);
  expect(late).toEqual({ positions: [50], available: 25, live: 60 });
  expect(mentionTimeline(minutesIn(60), programme, when)?.positions).toEqual(late?.positions);
  expect(mentionTimeline(minutesIn(60), programme, start + 60 * minute - 500)?.live).toBe(50);
});

test("missing, expired and out-of-programme data cannot turn into a mark at either edge", () => {
  const live = start + minute;
  expect(mentionTimeline([], programme, live)).toBeUndefined();
  expect(mentionTimeline(minutesIn(0), programme, start - 1)).toBeUndefined();
  expect(mentionTimeline(minutesIn(0), programme, programme.end)).toBeUndefined();
  expect(mentionTimeline(minutesIn(0), { start, end: start }, start)).toBeUndefined();
  for (const m of [-1, 120, NaN]) expect(mentionTimeline(minutesIn(m), programme, live)).toBeUndefined();
});

test("scrubbing snaps to the nearest time, preserving distinct closely spaced mentions", () => {
  const mentions = minutesIn(10, 20, 20.05, 20.1, 80);
  const at = (m: number) => nearestMentionIndex(mentions, start + m * minute);
  expect([0, 10, 15, 16, 20.04, 20.07, 20.1, 26, 51, 120].map(at)).toEqual([0, 0, 0, 1, 2, 2, 3, 3, 4, 4]);
  const chart = mentionTimeline(mentions, programme, start + 85 * minute)!;
  expect(chart.positions).toHaveLength(mentions.length);
  for (const [i, x] of chart.positions.entries()) expect(at(x / 100 * 120)).toBe(i);
  expect(nearestMentionIndex([], start)).toBe(-1);
  expect(nearestMentionIndex(minutesIn(20), start)).toBe(0);
});
