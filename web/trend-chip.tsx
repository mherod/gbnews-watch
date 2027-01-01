import { useCallback, useEffect, useId, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import type { Trend } from "../src/trending";
import { ukClock, ukTime } from "./broadcast";
import { Icon } from "./icon";

interface Props {
  trend: Trend;
  active: boolean;
  open: boolean;
  setPreview: Dispatch<SetStateAction<string | null>>;
  move?: string;
  programmeTitle?: string;
  onToggle: (word: string) => void;
}

export function TrendChip({ trend, active, open, setPreview, move, programmeTitle, onToggle }: Props) {
  const { word, recent, caption, hint } = trend;
  const id = useId();
  const icon = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = () => {
    clearTimeout(timer.current);
    setPreview(word);
  };
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    // A delayed pointer leave must never close a different chip's preview.
    setPreview(current => current === word ? null : current);
  }, [word, setPreview]);
  // Allow the pointer to travel from the icon to the quote.
  const leave = () => {
    clearTimeout(timer.current);
    if (icon.current?.closest("button")?.matches(":focus-visible")) return;
    timer.current = setTimeout(hide, 140);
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
      const { width, height } = box.getBoundingClientRect();
      const left = Math.max(12, Math.min(centre - width / 2, window.innerWidth - width - 12));
      const below = rect.top < height + 24 && window.innerHeight - rect.bottom > rect.top;
      box.style.left = `${left}px`;
      box.style.top = `${below ? rect.bottom + 12 : rect.top - height - 12}px`;
      box.style.setProperty("--pointer", `${Math.max(16, Math.min(width - 16, centre - left))}px`);
      box.dataset.side = below ? "below" : "above";
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    position();
    const visible = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) hide();
    });
    visible.observe(anchor);
    window.addEventListener("keydown", escape);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      visible.disconnect();
      window.removeEventListener("keydown", escape);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open, caption, programmeTitle, hide]);

  const guide = hint && [hint, programmeTitle].filter(Boolean).join(" · ");
  const source = [
    caption && (caption.topic.toLowerCase() === word.toLowerCase()
      ? `In live captions at ${ukTime.format(caption.at)}`
      : `Live captions matched “${caption.topic}” at ${ukTime.format(caption.at)}`),
    guide,
  ].filter(Boolean).join(" · ");
  return (
    <>
      <button
        className={source ? "trends__chip trends__chip--host" : "trends__chip"}
        aria-pressed={active}
        aria-label={`${word}, ${recent} ${recent === 1 ? "mention" : "mentions"}${source ? ", " + source : ""}`}
        aria-describedby={caption ? id : undefined}
        title={caption ? undefined : source || (trend.weak ? "One voice so far" : `Filter comments by ${word}`)}
        onFocus={e => {
          if (!e.currentTarget.matches(":focus-visible")) return;
          // Honour the rail's scroll padding, including the space under its arrows.
          e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
          if (caption) show();
        }}
        onBlur={hide}
        onPointerLeave={open ? leave : undefined}
        onClick={() => { hide(); onToggle(word); }}
      >
        {caption ? (
          <span className="trends__caption" ref={icon} onPointerEnter={e => { if (e.pointerType !== "touch") show(); }}>
            <Icon name="captions" size={15} />
          </span>
        ) : hint && <Icon name={hint === "Presenter" ? "mic" : "tv"} size={15} />}
        {word}
        <span>{move ?? recent}</span>
      </button>
      {caption && createPortal(
        <div className="caption-tip" ref={tip} role="tooltip" id={id} hidden={!open}
          onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}>
          <div className="caption-tip__source" aria-hidden="true">
            <Icon name="captions" size={16} />Live captions
            <time dateTime={new Date(caption.at).toISOString()}>{ukClock.format(caption.at)} UK</time>
          </div>
          <p>“{caption.excerpt.before}<mark>{caption.excerpt.match}</mark>{caption.excerpt.after}”</p>
          {guide && <small aria-hidden="true">{guide}</small>}
        </div>, document.body,
      )}
    </>
  );
}
