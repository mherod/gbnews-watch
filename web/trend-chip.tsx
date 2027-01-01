import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef,
  type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type Touch,
} from "react";
import { createPortal } from "react-dom";
import type { ProgrammeHints } from "../src/programme-hints";
import type { CaptionMention, Trend } from "../src/trending";
import { ukClock, ukTime } from "./broadcast";
import { Icon } from "./icon";
import { MentionTimeline } from "./mention-timeline";
import { mentionIndex, swipeStep, type PreviewAction } from "./trend-preview";

interface Props {
  trend: Trend;
  active: boolean;
  open: boolean;
  mentions: CaptionMention[];
  coverageStart?: number;
  selectedAt?: number;
  dispatchPreview: Dispatch<PreviewAction>;
  move?: string;
  programme: ProgrammeHints;
  now: number;
  onToggle: (word: string) => void;
}

export function TrendChip({
  trend, active, open, mentions, coverageStart, selectedAt, dispatchPreview, move, programme, now, onToggle,
}: Props) {
  const { word, recent, hint } = trend;
  const programmeTitle = programme?.title;
  const caption = mentions.at(-1);
  const matched = trend.caption?.at === caption?.at ? trend.caption?.topic : undefined;
  const index = open ? mentionIndex(mentions, selectedAt) : -1;
  const shown = mentions[index] ?? caption;
  const excerpt = useMemo(() => shown?.excerpt, [shown]);
  const multiple = open && mentions.length > 1;
  const id = useId();
  const icon = useRef<HTMLButtonElement>(null);
  const filter = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timeline = useRef<HTMLInputElement>(null);
  const earlier = useRef<HTMLButtonElement>(null);
  const later = useRef<HTMLButtonElement>(null);
  const start = useRef<Touch | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const preview = useCallback((type: Exclude<PreviewAction["type"], "select">) => {
    clearTimeout(timer.current);
    dispatchPreview({ type, word });
  }, [word, dispatchPreview]);
  const hide = useCallback(() => preview("dismiss"), [preview]);
  const select = (position: number) => {
    const next = mentions[position];
    if (next) dispatchPreview({ type: "select", word, at: next.at });
  };
  const keys = (event: ReactKeyboardEvent) => {
    if (!multiple || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      select(index + (event.key === "ArrowLeft" ? -1 : 1));
    }
    // The portal sits at the end of the document. Tab through its controls
    // between the subtitle icon and the comment filter, in both directions.
    if (event.key !== "Tab") return;
    const order = [icon, timeline, earlier, later, filter].filter(ref => ref.current);
    const from = order.findIndex(ref => ref.current === event.target);
    if (from < 0) return;
    const next = order[from + (event.shiftKey ? -1 : 1)]?.current;
    if (next) {
      event.preventDefault();
      next.focus({ preventScroll: true });
    }
  };
  // Allow the pointer to travel from the icon to the quote.
  const leave = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => preview("leave"), 140);
  };
  useEffect(() => hide, [hide]);

  // The chip rail clips its children. Position the preview outside the rail
  // and keep its pointer aligned when the list reorders or scrolls.
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = icon.current, box = tip.current;
    if (!anchor || !box) { hide(); return; }
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const centre = rect.left + rect.width / 2;
      // Leave room for the pointer, the viewport margin and the two borders.
      const space = Math.max(rect.top, window.innerHeight - rect.bottom);
      box.style.setProperty("--available-height", `${space - 26}px`);
      const { width, height } = box.getBoundingClientRect();
      const left = Math.max(12, Math.min(centre - width / 2, window.innerWidth - width - 12));
      // Keep the controls against the icon as the quote changes height.
      const below = window.innerHeight - rect.bottom > rect.top;
      box.style.left = `${left}px`;
      box.style.top = `${below ? rect.bottom + 12 : rect.top - height - 12}px`;
      box.style.setProperty("--pointer", `${Math.max(16, Math.min(width - 16, centre - left))}px`);
      box.dataset.side = below ? "below" : "above";
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (box.contains(document.activeElement)) anchor.focus({ preventScroll: true });
      hide();
    };
    // Taps on non-focusable content don't reliably blur a button on iOS.
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!anchor.parentElement?.contains(target) && !box.contains(target)) hide();
    };
    position();
    const size = new ResizeObserver(position);
    size.observe(box);
    const visible = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) hide();
    });
    visible.observe(anchor);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("keydown", escape);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      size.disconnect();
      visible.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open, caption?.at, hide]);

  // A short landscape viewport may only fit part of a long quote.
  useLayoutEffect(() => {
    if (!open) return;
    const content = tip.current?.querySelector(".caption-tip__content");
    const mark = content?.querySelector("mark");
    if (!content || !mark) return;
    content.scrollTop = 0;
    const bounds = content.getBoundingClientRect(), match = mark.getBoundingClientRect();
    if (match.bottom > bounds.bottom) content.scrollTop = match.top - bounds.top - bounds.height / 2;
  }, [open, shown?.at, multiple]);

  const guide = hint && [hint, programmeTitle].filter(Boolean).join(" · ");
  const from = coverageStart !== undefined ? ukTime.format(coverageStart) : undefined;
  const scope = from ? ` since ${from} UK` : programmeTitle ? " this programme" : "";
  const captionLabel = from ? `Captions from ${from}` : programmeTitle ? "This programme" : "Live captions";
  const source = [
    caption && (!matched || matched.toLowerCase() === word.toLowerCase()
      ? `In live captions at ${ukTime.format(caption.at)}`
      : `Live captions matched “${matched}” at ${ukTime.format(caption.at)}`),
    guide,
  ].filter(Boolean).join(" · ");
  return (
    <>
      <span className="trends__item"
        onKeyDown={keys}
        onFocus={e => {
          if (!e.target.matches(":focus-visible")) return;
          // Honour the rail's scroll padding, including the space under its arrows.
          e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
          if (caption) preview("focus");
        }}
        onPointerLeave={open ? leave : undefined}
      >
        {caption && (
          <button className="trends__caption" ref={icon}
            aria-label={`Live caption for ${word}, ${mentions.length} on-air ${mentions.length === 1 ? "mention" : "mentions"}${scope}`}
            aria-controls={id} aria-expanded={open} aria-describedby={id + "-quote"}
            aria-keyshortcuts={multiple ? "ArrowLeft ArrowRight" : undefined}
            onPointerEnter={e => { if (e.pointerType === "mouse") preview("hover"); }}
            onClick={() => preview("toggle")}>
            <Icon name="captions" size={17} />
            <span>{mentions.length}</span>
          </button>
        )}
        <button
          ref={filter}
          className={hint ? "trends__chip trends__chip--host" : "trends__chip"}
          aria-pressed={active}
          aria-label={`${word}, ${recent} viewer ${recent === 1 ? "comment" : "comments"}${source ? ", " + source : ""}`}
          title={caption ? undefined : source || (trend.weak ? "One voice so far" : `Filter comments by ${word}`)}
          onClick={() => { hide(); onToggle(word); }}
        >
          {!caption && hint && <Icon name={hint === "Presenter" ? "mic" : "tv"} size={15} />}
          {word} <span>{move ?? recent}</span>
        </button>
      </span>
      {shown && excerpt && createPortal(
        <div className="caption-tip" ref={tip} role={multiple ? "group" : "tooltip"} id={id} hidden={!open}
          aria-label={multiple ? `On-air mentions of ${word}` : undefined} onKeyDown={keys}
          onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}>
          <div className="caption-tip__content" id={id + "-quote"} aria-live={multiple ? "polite" : "off"} aria-atomic="true"
            onTouchStart={e => { start.current = e.touches.length === 1 ? e.touches[0] : undefined; }}
            onTouchCancel={() => { start.current = undefined; }}
            onTouchEnd={e => {
              const from = start.current, to = e.changedTouches[0];
              start.current = undefined;
              if (from && to && multiple) {
                const direction = swipeStep(to.clientX - from.clientX, to.clientY - from.clientY);
                if (direction) select(index + direction);
              }
            }}>
            <div className="caption-tip__source">
              <Icon name="captions" size={16} /><span aria-hidden="true">{captionLabel}</span>
              {multiple && <span className="sr-only">Mention {index + 1} of {mentions.length} at </span>}
              <time dateTime={new Date(shown.at).toISOString()}>{ukClock.format(shown.at)} UK</time>
            </div>
            <p>“{excerpt.before}<mark>{excerpt.match}</mark>{excerpt.after}”</p>
            {guide && <small aria-hidden="true">{guide}</small>}
          </div>
          {open && programme && (
            <MentionTimeline word={word} programme={programme} now={now} coverageStart={coverageStart}
              mentions={mentions} index={index} control={timeline} onSelect={select} />
          )}
          {multiple && (
            <div className="caption-tip__steps">
              <button ref={earlier} aria-label="Earlier mention" aria-disabled={index === 0} onClick={() => select(index - 1)}>
                <Icon name="arrow" size={16} /> Earlier
              </button>
              <span aria-hidden="true">{index + 1} of {mentions.length}</span>
              <button ref={later} aria-label="Later mention" aria-disabled={index === mentions.length - 1} onClick={() => select(index + 1)}>
                Later <Icon name="arrow" size={16} />
              </button>
            </div>
          )}
        </div>, document.body,
      )}
    </>
  );
}
