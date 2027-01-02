import { expect, test } from "bun:test";
import { clipPosition, dismissClip, endReplay, keepListening, mentionClip, startReplay } from "./replay";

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
  expect(clipPosition(clip, 4120, false, true)).toBe("unavailable");
});

test("Keep listening preserves the player and stays with the programme beyond the clip", () => {
  const clip = mentionClip("budget", at, slot, stream)!;
  const preview = startReplay({ kind: "live" }, clip, stream.videoId, false);
  const kept = keepListening(preview);
  if (kept?.kind !== "replay") throw new Error("Expected a continuing replay");
  expect(kept.clip).toBe(clip);
  expect(kept.videoId).toBe(stream.videoId);
  expect(clipPosition(clip, clip.end, true, kept.continuing)).toBe("playing");
  expect(clipPosition(clip, clip.end + 600, true, kept.continuing)).toBe("playing");
  expect(dismissClip(kept, clip.word)).toBe(kept);
  expect(endReplay(kept, preview)).toBe(kept);
  expect(endReplay(kept, kept)).toBeNull();
});

test("another mention stays in continuous mode and Go live remembers the radio choice", () => {
  const first = startReplay(null, mentionClip("budget", at, slot, stream)!, stream.videoId, true);
  const next = startReplay(keepListening(first), mentionClip("rates", at + 90_000, slot, stream)!, stream.videoId, false);
  expect(next.continuing).toBe(true);
  expect(next.clip.word).toBe("rates");
  expect(next.resume).toEqual({ kind: "live", radioOnly: true });
  expect(dismissClip(next, "budget")).toBe(next);
  expect(endReplay(next, first)).toBe(next);
  expect(endReplay(null, next)).toBeNull();
});

test("short previews still stop or restore the original live source on dismissal or completion", () => {
  const clip = mentionClip("budget", at, slot, stream)!;
  for (const prior of [null, { kind: "live" }, { kind: "live", radioOnly: true }] as const) {
    const preview = startReplay(prior, clip, stream.videoId, false);
    expect(preview.continuing).toBe(false);
    expect(endReplay(preview, preview)).toBe(prior);
    expect(dismissClip(preview, clip.word)).toBe(prior);
    expect(dismissClip(preview, "rates")).toBe(preview);
    const failed = { ...preview, failed: true };
    expect(keepListening(failed)).toBe(failed);
    expect(keepListening(prior)).toBe(prior);
  }
});
