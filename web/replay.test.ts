import { expect, test } from "bun:test";
import { clipPosition, mentionClip } from "./replay";

const start = Date.parse("2027-01-01T21:00:00Z");
const slot = { start, end: start + 7_200_000 };
const stream = { videoId: "LiveTalk_01", programmeStart: start, startedAt: start - 10_000 };
const at = start + 314_618;

test("replay uses the actual stream clock and includes speech either side of the caption", () => {
  expect(mentionClip("budget", at, slot, stream)).toEqual({ word: "budget", at, start: 315, end: 337 });
  expect(mentionClip("budget", start, slot, stream)).toMatchObject({ start: 10, end: 22 });
  expect(mentionClip("budget", slot.end - 1000, slot, stream)?.end).toBe(7210);
  expect(mentionClip("budget", at, slot, { ...stream, startedAt: at - 1000 })?.start).toBe(0);
});

test("mentions outside the programme or before playback coverage stay caption-only", () => {
  expect(mentionClip("budget", at, slot, null)).toBeNull();
  expect(mentionClip("budget", at, slot, { ...stream, programmeStart: start - 1 })).toBeNull();
  expect(mentionClip("budget", at, slot, { ...stream, startedAt: at + 1 })).toBeNull();
  for (const invalid of [start - 1, slot.end, NaN]) expect(mentionClip("budget", invalid, slot, stream)).toBeNull();
});

test("a player that joins live instead of seeking cannot be mistaken for the requested quote", () => {
  const clip = mentionClip("budget", at, slot, stream)!;
  expect(clipPosition(clip, 0, false)).toBe("unavailable");
  expect(clipPosition(clip, 4120, false)).toBe("unavailable");
  expect(clipPosition(clip, 313.5, false)).toBe("playing");
  expect(clipPosition(clip, 336.9, true)).toBe("playing");
  expect(clipPosition(clip, 337, true)).toBe("finished");
});
