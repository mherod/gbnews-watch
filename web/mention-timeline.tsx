import type { CSSProperties, Ref } from "react";
import type { CaptionMention } from "../src/trending";
import type { CaptionWindow } from "../src/wire";
import { ukClock, ukTime } from "./broadcast";
import { mentionTimeline, nearestMentionIndex } from "./trend-preview";

interface Props {
  word: string;
  programme: CaptionWindow;
  now: number;
  coverageStart?: number;
  mentions: readonly CaptionMention[];
  index: number;
  control: Ref<HTMLInputElement>;
  onSelect: (index: number) => void;
}

/** One time-based scrubber for the whole strip, so closely spaced ticks
 * don't become tiny adjacent buttons or dozens of separate tab stops. */
export function MentionTimeline({ word, programme, now, coverageStart, mentions, index, control, onSelect }: Props) {
  const plot = mentionTimeline(mentions, programme, now, coverageStart);
  const selected = mentions[index];
  if (!plot || !selected) return null;
  const { start, end } = programme;
  const from = ukTime.format(start), to = ukTime.format(end);
  const label = `On-air timeline for ${word}, ${from} to ${to} UK`;
  const value = `Mention ${index + 1} of ${mentions.length} at ${ukClock.format(selected.at)} UK`;
  const interactive = mentions.length > 1;
  const live = `${plot.live}%`;
  return (
    <div className="mention-timeline" role={interactive ? undefined : "img"}
      aria-label={interactive ? undefined : `${label}. ${value}`}>
      <svg width="100%" height="22" aria-hidden="true">
        {plot.available > 0 && <line className="mention-timeline__missing"
          x1="0" x2={`${plot.available}%`} y1="11" y2="11" />}
        <line className="mention-timeline__elapsed" x1={`${plot.available}%`} x2={live} y1="11" y2="11" />
        <line className="mention-timeline__future" x1={live} x2="100%" y1="11" y2="11" />
        {plot.positions.map((x, i) => (
          <line key={mentions[i]!.at} className="mention-timeline__tick"
            x1={`${x}%`} x2={`${x}%`} y1="6" y2="16" />
        ))}
        <circle cx={`${plot.positions[index]}%`} cy="11" r="8" fill="var(--panel)" />
        <circle className="mention-timeline__selected" cx={`${plot.positions[index]}%`} cy="11" r="5" />
      </svg>
      <div className="mention-timeline__labels" style={{ "--live": live } as CSSProperties} aria-hidden="true">
        <span>{from}</span>
        <span className="mention-timeline__now">Now</span>
        <span>{to}</span>
      </div>
      {interactive && (
        <input ref={control} type="range" min={0} max={end - start} step={1} value={selected.at - start}
          aria-label={label} aria-valuetext={value}
          onChange={event => onSelect(nearestMentionIndex(mentions, start + event.currentTarget.valueAsNumber))}
          onKeyDown={event => {
            // Native time steps would only move a millisecond. Left and right
            // are already handled by the preview, even on its other buttons.
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            onSelect(index + (event.key === "ArrowUp" ? 1 : -1));
          }} />
      )}
    </div>
  );
}
