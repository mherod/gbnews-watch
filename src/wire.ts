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
