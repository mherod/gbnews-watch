import { useRef, type CSSProperties } from "react";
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
  replaying: boolean;
  onSelect: (index: number, listen?: boolean) => void;
  onPlay?: (index: number) => void;
}

/** One time-based scrubber for the whole strip, so closely spaced ticks
 * don't become tiny adjacent buttons or dozens of separate tab stops. */
export function MentionTimeline({ word, programme, now, coverageStart, mentions, index, replaying, onSelect, onPlay }: Props) {
  const press = useRef<{ x: number; y: number } | null>(null);
  const plot = mentionTimeline(mentions, programme, now, coverageStart);
  const selected = mentions[index];
  if (!plot || !selected) return null;
  const { start, end } = programme;
  const from = ukTime.format(start), to = ukTime.format(end);
  const label = `On-air timeline for ${word}, ${from} to ${to} UK`;
  const value = `Mention ${index + 1} of ${mentions.length} at ${ukClock.format(selected.at)} UK`;
  const multiple = mentions.length > 1;
  const interactive = multiple || !!onPlay;
  const release = (input: HTMLInputElement, x: number, y: number) => {
    const from = press.current;
    press.current = null;
    // Dragging browses silently. If already playing, change clips once at the end.
    if (!from || (!replaying && Math.hypot(x - from.x, y - from.y) >= 10)) return;
    const rect = input.getBoundingClientRect();
    const at = start + (x - rect.left) / rect.width * (end - start);
    onPlay?.(nearestMentionIndex(mentions, at));
  };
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
      {!multiple && onPlay && (
        <button type="button" aria-label={`Play ${label}. ${value}`} onClick={() => onPlay(index)} />
      )}
      {multiple && (
        <input type="range" min={0} max={end - start} step={1} value={selected.at - start}
          aria-label={label} aria-valuetext={value}
          aria-keyshortcuts={onPlay ? "Enter Space" : undefined}
          aria-description={onPlay ? "Tap to play a mention, or select with the arrow keys and press Enter." : undefined}
          title={onPlay ? "Play the nearest mention" : undefined}
          onChange={event => onSelect(nearestMentionIndex(mentions, start + event.currentTarget.valueAsNumber), false)}
          onTouchStart={event => {
            const first = event.touches[0];
            press.current = event.touches.length === 1 && first ? { x: first.clientX, y: first.clientY } : null;
          }}
          onTouchCancel={() => { press.current = null; }}
          onTouchEnd={event => {
            // A native range may consume the tap without dispatching a click.
            const to = event.changedTouches[0];
            if (to && !event.touches.length) release(event.currentTarget, to.clientX, to.clientY);
          }}
          onPointerDown={event => {
            if (event.pointerType !== "touch") press.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerUp={event => {
            if (event.pointerType !== "touch" && event.button === 0) release(event.currentTarget, event.clientX, event.clientY);
          }}
          onClick={event => { if (!event.detail) onPlay?.(index); }}
          onKeyDown={event => {
            if (onPlay && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              if (!event.repeat) onPlay(index);
              return;
            }
            // Left and right are also available on the preview's other buttons.
            const target = { ArrowUp: index + 1, ArrowDown: index - 1, Home: 0, End: mentions.length - 1,
              PageUp: Math.min(mentions.length - 1, index + 5), PageDown: Math.max(0, index - 5) };
            if (!Object.hasOwn(target, event.key)) return;
            event.preventDefault();
            onSelect(target[event.key as keyof typeof target]);
          }} />
      )}
    </div>
  );
}
