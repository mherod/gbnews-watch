import { scaleLinear } from "d3-scale";
import type { CaptionWindow } from "../src/wire";

type Preview = { word: string; pinned: boolean; at?: number } | null;
export type PreviewAction =
  | { type: "hover" | "focus" | "toggle" | "leave" | "dismiss"; word: string }
  | { type: "select"; word: string; at: number };

/** One quote for the whole row. Only a hover ends when the pointer leaves. */
export function trendPreview(current: Preview, action: PreviewAction): Preview {
  const { type, word } = action;
  const same = current?.word === word;
  switch (type) {
    // A new chip can move under a stationary pointer as the studio changes
    // subject. Only an explicit choice should replace a pinned quote.
    case "hover": return same || current?.pinned ? current : { word, pinned: false };
    case "focus": return same && current.pinned ? current : { word, pinned: true };
    case "select": return same ? { word, pinned: true, at: action.at } : current;
    case "toggle": return same && current.pinned ? null : { word, pinned: true };
    case "leave": return same && !current.pinned ? null : current;
    case "dismiss": return same ? null : current;
  }
}

/** Follow the newest mention until the reader navigates. A broadcast time
 * stays put as history fills in or new matches arrive at the other end. */
export function mentionIndex(mentions: readonly { at: number }[], at?: number) {
  const index = at === undefined ? -1 : mentions.findIndex(m => m.at >= at);
  return index < 0 ? mentions.length - 1 : index;
}

/** A tap in a gap picks the nearer broadcast, with ties going to the earlier one. */
export function nearestMentionIndex(mentions: readonly { at: number }[], at: number) {
  const next = mentionIndex(mentions, at);
  return next > 0 && at - mentions[next - 1]!.at <= mentions[next]!.at - at ? next - 1 : next;
}

/** The scale stays fixed as the programme advances or earlier captions arrive.
 * A late start changes the available section, never the position of a quote. */
export function mentionTimeline(
  mentions: readonly { at: number }[], { start, end }: CaptionWindow, now: number, coverageStart = start,
) {
  if (!mentions.length || !(start <= now && now < end)) return;
  if (mentions.some(({ at }) => !(start <= at && at < end))) return;
  const percent = scaleLinear([start, end], [0, 100]).clamp(true);
  return {
    positions: mentions.map(({ at }) => percent(at)),
    available: percent(Math.min(coverageStart, mentions[0]!.at)),
    live: percent(Math.max(now, mentions.at(-1)!.at)),
  };
}

/** Leave taps, scrolling and diagonal drags to the browser. */
export function swipeStep(dx: number, dy: number) {
  if (Math.abs(dx) < 36 || Math.abs(dx) < 1.5 * Math.abs(dy)) return 0;
  return dx > 0 ? -1 : 1;
}
