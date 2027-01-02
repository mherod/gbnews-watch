import type { CaptionWindow, ProgrammeStream } from "../src/wire";

export interface Clip {
  word: string;
  at: number;
  start: number;
  end: number;
}

type Live = { kind: "live"; radioOnly?: boolean };
export type Replay = {
  kind: "replay";
  clip: Clip;
  videoId: string;
  resume: Live | null;
  continuing: boolean;
  failed?: boolean;
};
export type PlaybackRequest = Live | Replay | null;

export function startReplay(current: PlaybackRequest, clip: Clip, videoId: string, radioActive: boolean): Replay {
  const resume: Live | null = current?.kind === "replay" ? current.resume
    : radioActive ? { kind: "live", radioOnly: true } : current;
  return {
    kind: "replay", clip, videoId, resume,
    continuing: current?.kind === "replay" && current.continuing,
  };
}

/** Keep the same clip object and video ID so the iframe never reloads.
 * Once detached from the quote, only the listener or the player can end it. */
export function keepListening(current: PlaybackRequest): PlaybackRequest {
  if (current?.kind !== "replay" || current.failed) return current;
  return { ...current, continuing: true };
}

export function dismissClip(current: PlaybackRequest, word: string): PlaybackRequest {
  return current?.kind === "replay" && !current.continuing && current.clip.word === word
    ? current.resume : current;
}

/** Ignore a late end event from a previous selection. When a full programme
 * ends, stop there. Only short previews return to the previous live source. */
export function endReplay(current: PlaybackRequest, replay: Replay): PlaybackRequest {
  if (current !== replay) return current;
  return replay.continuing ? null : replay.resume;
}

/** The guide defines the show, but the player's zero is the actual stream start.
 * Leave enough lead-in for the speech recogniser and multi-line phrases. */
export function mentionClip(
  word: string, at: number, slot: CaptionWindow, source: ProgrammeStream | null,
): Clip | null {
  if (!source || source.programmeStart !== slot.start || !(at >= slot.start && at < slot.end)) return null;
  const zero = source.startedAt;
  if (!(at >= zero)) return null;
  return {
    word, at,
    start: Math.max(0, Math.floor((Math.max(slot.start, at - 9_000) - zero) / 1000)),
    end: Math.ceil((Math.min(slot.end, at + 12_000) - zero) / 1000),
  };
}

/** A source may silently join live if DVR is restricted. Never label that a replay.
 * A keyframe just before the requested start is normal. */
export function clipPosition(clip: Clip, time: number, started: boolean, continuing = false) {
  if (!started && (time < clip.start - 5 || time >= clip.end)) return "unavailable";
  return !continuing && time >= clip.end ? "finished" : "playing";
}
