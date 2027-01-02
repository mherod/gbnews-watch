import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef,
  type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type Touch,
} from "react";
import { createPortal } from "react-dom";
import type { ProgrammeHints } from "../src/programme-hints";
import type { CaptionMention, Trend } from "../src/trending";
import { ukClock, ukTime } from "./uk-time";
import { Icon } from "./icon";
import { MentionTimeline } from "./mention-timeline";
import { ReplayControls, usePlayback } from "./playback";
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
  const speechOnly = trend.source === "captions" && recent === 0;
  const programmeTitle = programme?.title;
  const caption = mentions.at(-1);
  const matched = trend.caption?.at === caption?.at ? trend.caption?.topic : undefined;
  const index = open ? mentionIndex(mentions, selectedAt) : -1;
  const shown = mentions[index] ?? caption;
  const excerpt = useMemo(() => shown?.excerpt, [shown]);
  const multiple = open && mentions.length > 1;
  const { request, source: stream, replayFrame, play, finish, stop } = usePlayback();
  const hasReplay = open && programme && stream && caption && caption.at >= stream.startedAt;
  const canReplay = !!(hasReplay && shown && shown.at >= stream.startedAt);
  const continuing = request?.kind === "replay" && request.continuing;
  const replaying = open && request?.kind === "replay" && !continuing && request.clip.word === word;
  const wasReplaying = useRef(false);
  const interactive = multiple || canReplay;
  const id = useId();
  const icon = useRef<HTMLButtonElement>(null);
  const filter = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const start = useRef<Touch | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const preview = useCallback((type: Exclude<PreviewAction["type"], "select">) => {
    clearTimeout(timer.current);
    dispatchPreview({ type, word });
  }, [word, dispatchPreview]);
  const hide = useCallback(() => preview("dismiss"), [preview]);
  const select = (position: number, listen = replaying && !request.failed) => {
    const next = mentions[position];
    if (!next) return;
    dispatchPreview({ type: "select", word, at: next.at });
    if (listen && stream && next.at >= stream.startedAt) {
      play(word, next.at);
      if (continuing) hide();
    } else if (listen && replaying) stop();
  };
  const keys = (event: ReactKeyboardEvent) => {
    if (!interactive || event.altKey || event.ctrlKey || event.metaKey) return;
    if (multiple && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      select(index + (event.key === "ArrowLeft" ? -1 : 1));
    }
    // The portal sits at the end of the document. Tab through its controls
    // between the subtitle icon and the comment filter, in both directions.
    if (event.key !== "Tab") return;
    const controls = Array.from(tip.current?.querySelectorAll<HTMLElement>("input, button, .broadcast-video") ?? [])
      .flatMap(item => item.matches(".broadcast-video") ? replayFrame.current?.querySelector("iframe") ?? [] : item);
    const nextChip = icon.current?.parentElement?.nextElementSibling;
    const order = [icon.current, ...controls, filter.current ??
      (nextChip instanceof HTMLButtonElement ? nextChip : nextChip?.querySelector("button"))];
    const from = order.findIndex(element => element === event.target);
    if (from < 0) return;
    const next = order[from + (event.shiftKey ? -1 : 1)];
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
  useEffect(() => {
    if (open) return () => finish(word);
  }, [open, word, finish]);
  useLayoutEffect(() => {
    if (wasReplaying.current && (request?.kind === "live" || continuing)) hide();
    wasReplaying.current = replaying;
  }, [hide, replaying, request?.kind, continuing]);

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
      const space = replaying ? window.innerHeight : Math.max(rect.top, window.innerHeight - rect.bottom);
      box.style.setProperty("--available-height", `${space - 26}px`);
      const { width, height } = box.getBoundingClientRect();
      const left = Math.max(12, Math.min(centre - width / 2, window.innerWidth - width - 12));
      // Keep the controls against the icon as the quote changes height.
      const below = window.innerHeight - rect.bottom > rect.top;
      box.style.left = `${left}px`;
      const target = below ? rect.bottom + 12 : rect.top - height - 12;
      const top = Math.max(12, Math.min(target, window.innerHeight - height - 12));
      box.style.top = `${top}px`;
      box.toggleAttribute("data-floating", top !== target);
      box.style.setProperty("--pointer", `${Math.max(16, Math.min(width - 16, centre - left))}px`);
      box.dataset.side = below ? "below" : "above";
      // Moving an iframe between DOM parents reloads it. Align the persistent
      // player with the quote's reserved space until the listener docks it.
      const frame = replaying && replayFrame.current;
      const slot = frame && box.querySelector(".broadcast-video")?.getBoundingClientRect();
      if (frame && slot) {
        frame.style.setProperty("--frame-left", `${slot.left}px`);
        frame.style.setProperty("--frame-top", `${slot.top}px`);
        frame.style.setProperty("--frame-width", `${slot.width}px`);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (box.contains(document.activeElement)) anchor.focus({ preventScroll: true });
      hide();
    };
    // Taps on non-focusable content don't reliably blur a button on iOS.
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (replaying && target instanceof Element && target.closest(".listen, .inline-replay")) return;
      if (!anchor.parentElement?.contains(target) && !box.contains(target)) hide();
    };
    position();
    const size = new ResizeObserver(position);
    size.observe(box);
    size.observe(anchor);
    // Removing a neighbouring topic can move the anchor without resizing it.
    const track = anchor.closest(".trends__track");
    if (track) size.observe(track);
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
  }, [open, caption?.at, hide, replaying, replayFrame]);

  // A short landscape viewport may only fit part of a long quote.
  useLayoutEffect(() => {
    if (!open) return;
    const content = tip.current?.querySelector(".caption-tip__content");
    const mark = content?.querySelector("mark");
    if (!content || !mark) return;
    content.scrollTop = 0;
    const bounds = content.getBoundingClientRect(), match = mark.getBoundingClientRect();
    if (match.bottom > bounds.bottom) content.scrollTop = match.top - bounds.top - bounds.height / 2;
  }, [open, shown?.at, multiple, replaying]);

  const guide = hint && [hint, programmeTitle].filter(Boolean).join(" · ");
  const from = coverageStart !== undefined ? ukTime.format(coverageStart) : undefined;
  const scope = from ? ` since ${from} UK` : programmeTitle ? " this programme" : "";
  const captionLabel = from ? `Captions from ${from}`
    : !programmeTitle ? "Live captions" : stream !== undefined && !canReplay ? "Captions only" : "This programme";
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
          <button className="trends__caption" ref={icon} data-speech-only={speechOnly || undefined}
            aria-label={`Live caption for ${word}, ${mentions.length} on-air ${mentions.length === 1 ? "mention" : "mentions"}${scope}${speechOnly ? ", show quotes" : ""}`}
            aria-controls={id} aria-expanded={open} aria-describedby={id + "-quote"}
            aria-keyshortcuts={multiple ? "ArrowLeft ArrowRight" : undefined}
            onPointerEnter={e => { if (e.pointerType === "mouse") preview("hover"); }}
            onClick={() => preview("toggle")}>
            <Icon name="captions" size={17} />
            <span>{mentions.length}</span>
            {speechOnly && <>
              <span className="trends__subject">{word}</span>
              <span className="trends__origin">On air</span>
            </>}
          </button>
        )}
        {!speechOnly && <button
          ref={filter}
          className={hint ? "trends__chip trends__chip--host" : "trends__chip"}
          aria-pressed={active}
          aria-label={`${word}, ${recent} viewer ${recent === 1 ? "comment" : "comments"}${source ? ", " + source : ""}`}
          title={caption ? undefined : source || (trend.weak ? "One voice so far" : `Filter comments by ${word}`)}
          onClick={() => { hide(); onToggle(word); }}
        >
          {!caption && hint && <Icon name={hint === "Presenter" ? "mic" : "tv"} size={15} />}
          {word} <span>{move ?? recent}</span>
        </button>}
      </span>
      {shown && excerpt && createPortal(
        <div className="caption-tip" ref={tip} role={interactive ? "group" : "tooltip"} id={id} hidden={!open}
          data-replay={replaying || undefined}
          aria-label={interactive ? `On-air mentions of ${word}` : undefined} onKeyDown={keys}
          onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}>
          {replaying && <ReplayControls />}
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
              {canReplay && !replaying ? (
                <button type="button" className="caption-tip__play" onClick={event => {
                  if (!event.detail) tip.current?.querySelector<HTMLElement>(".mention-timeline :is(input, button)")?.focus({ preventScroll: true });
                  select(index, true);
                }}
                  aria-label={`${continuing ? "Listen from here," : "Play clip of"} ${word} at ${ukClock.format(shown.at)} UK`}>
                  <Icon name="play" size={13} /> {continuing ? "Listen from here" : "Play clip"}
                </button>
              ) : <Icon name="captions" size={16} />}
              {!(continuing && canReplay && !from) && <span aria-hidden="true">{captionLabel}</span>}
              {multiple && <span className="sr-only">Mention {index + 1} of {mentions.length} at </span>}
              <time dateTime={new Date(shown.at).toISOString()}>{ukClock.format(shown.at)} UK</time>
            </div>
            <p>“{excerpt.before}<mark>{excerpt.match}</mark>{excerpt.after}”</p>
            {guide && <small aria-hidden="true">{guide}</small>}
          </div>
          {open && programme && (
            <MentionTimeline word={word} programme={programme} now={now} coverageStart={coverageStart}
              mentions={mentions} index={index} onSelect={select} replaying={replaying}
              onPlay={hasReplay ? i => select(i, true) : undefined} />
          )}
          {multiple && (
            <div className="caption-tip__steps">
              <button aria-label="Earlier mention" aria-disabled={index === 0} onClick={() => select(index - 1)}>
                <Icon name="arrow" size={16} /> Earlier
              </button>
              <span aria-hidden="true">{index + 1} of {mentions.length}</span>
              <button aria-label="Later mention" aria-disabled={index === mentions.length - 1} onClick={() => select(index + 1)}>
                Later <Icon name="arrow" size={16} />
              </button>
            </div>
          )}
        </div>, document.body,
      )}
    </>
  );
}
