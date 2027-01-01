import type { CommentRecord } from "./stream";

/** A comment as it arrives over the browser socket — `postedAt` is JSON, so a string. */
export type WireRecord = Omit<CommentRecord, "postedAt"> & { postedAt: string };
export interface WireComment extends WireRecord {
  context?: WireRecord[];
}

/** One subtitle line. `at` is when it was broadcast, and is unique per line. */
export interface CaptionLine {
  at: string;
  text: string;
}

/** Send enough speech for a newly connected tab to rank the same topics as
 * the server. The subtitle panel still displays only the last three lines. */
export const CAPTION_WINDOW_MS = 120_000;
export const CAPTION_LIMIT = 64;
/** Bound the live relay tail and the fallback when there is no listing. */
export const CAPTION_BUFFER = 200;
const FALLBACK_HISTORY_MS = 10 * 60_000;
export interface CaptionWindow {
  start: number;
  end: number;
}

/** The programme's own rewindable broadcast may start before its listed time. */
export interface ProgrammeStream {
  videoId: string;
  startedAt: number;
  programmeStart: number;
}

/** A snapshot, a delayed /api/captions response and live updates can overlap.
 * Keep one line per broadcast time, in air order, preferring the newer feed. */
export function mergeCaptionHistory(
  older: readonly CaptionLine[], newer: readonly CaptionLine[], now: number, programme?: CaptionWindow,
) {
  const lines = new Map<number, CaptionLine>();
  for (const line of [...older, ...newer]) {
    if (!line || typeof line.text !== "string" || !line.text.trim()) continue;
    const at = Date.parse(line.at);
    const inWindow = programme ? at >= programme.start && at < programme.end : at > now - FALLBACK_HISTORY_MS;
    if (inWindow && at <= now) lines.set(at, line);
  }
  const sorted = [...lines].sort(([a], [b]) => a - b);
  // After a restart the playlist can date the same cue a fraction of a
  // second differently. Cues themselves are timed in whole seconds.
  const distinct = sorted.filter(([at, line], i) => {
    const previous = sorted[i - 1];
    return !previous || at - previous[0] >= 1000 || line.text !== previous[1].text;
  });
  return (programme ? distinct : distinct.slice(-CAPTION_BUFFER)).map(([, line]) => line);
}

export function recentCaptions(lines: readonly CaptionLine[], now: number, start = -Infinity) {
  return lines.slice(-CAPTION_LIMIT).filter(line => {
    if (!line || typeof line.text !== "string" || !line.text.trim()) return false;
    const at = Date.parse(line.at);
    return at >= start && at <= now && now - at < CAPTION_WINDOW_MS;
  });
}

export interface Stats {
  /** Comments seen since the server started. */
  total: number;
  perMinute: number;
  upstream: "connecting" | "live" | "reconnecting";
  clients: number;
}

export type ServerMessage =
  | { type: "snapshot"; comments: WireComment[]; captions: CaptionLine[]; stats: Stats }
  | { type: "caption"; caption: CaptionLine; stats: Stats }
  | { type: "comment"; comment: WireComment; stats: Stats }
  | { type: "status"; text?: string; stats: Stats };
