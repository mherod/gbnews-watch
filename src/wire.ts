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
