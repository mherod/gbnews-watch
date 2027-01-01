import { useCallback, useEffect, useId, useLayoutEffect, useRef, type Dispatch, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { Trend } from "../src/trending";
import { ukClock, ukTime } from "./broadcast";
import { Icon } from "./icon";
import type { PreviewAction } from "./trend-preview";

interface Props {
  trend: Trend;
  active: boolean;
  open: boolean;
  dispatchPreview: Dispatch<PreviewAction>;
  move?: string;
  programmeTitle?: string;
  onToggle: (word: string) => void;
}

export function TrendChip({ trend, active, open, dispatchPreview, move, programmeTitle, onToggle }: Props) {
  const { word, recent, caption, hint } = trend;
  const id = useId();
  const icon = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const preview = useCallback((type: PreviewAction["type"]) => {
    clearTimeout(timer.current);
    dispatchPreview({ type, word });
  }, [word, dispatchPreview]);
  const hide = useCallback(() => preview("dismiss"), [preview]);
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
      const below = rect.top < height + 24 && window.innerHeight - rect.bottom > rect.top;
      box.style.left = `${left}px`;
      box.style.top = `${below ? rect.bottom + 12 : rect.top - height - 12}px`;
      box.style.setProperty("--pointer", `${Math.max(16, Math.min(width - 16, centre - left))}px`);
      box.dataset.side = below ? "below" : "above";
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    // Taps on non-focusable content don't reliably blur a button on iOS.
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!anchor.parentElement?.contains(target) && !box.contains(target)) hide();
    };
    position();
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
      visible.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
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
      <span className="trends__item"
        onFocus={e => {
          if (!e.target.matches(":focus-visible")) return;
          // Honour the rail's scroll padding, including the space under its arrows.
          e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
          if (caption) preview("focus");
        }}
        onPointerLeave={open ? leave : undefined}
      >
        {caption && (
          <button className="trends__caption" ref={icon} aria-label={`Live caption for ${word}`}
            aria-controls={id} aria-expanded={open} aria-describedby={id}
            onPointerEnter={e => { if (e.pointerType === "mouse") preview("hover"); }}
            onClick={() => preview("toggle")}>
            <Icon name="captions" size={17} />
          </button>
        )}
        <button
          className={hint ? "trends__chip trends__chip--host" : "trends__chip"}
          aria-pressed={active}
          aria-label={`${word} ${recent} ${recent === 1 ? "mention" : "mentions"}${source ? ", " + source : ""}`}
          title={caption ? undefined : source || (trend.weak ? "One voice so far" : `Filter comments by ${word}`)}
          onClick={() => { hide(); onToggle(word); }}
        >
          {!caption && hint && <Icon name={hint === "Presenter" ? "mic" : "tv"} size={15} />}
          {word} <span>{move ?? recent}</span>
        </button>
      </span>
      {caption && createPortal(
        <div className="caption-tip" ref={tip} role="tooltip" id={id} hidden={!open}
          onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}>
          <div className="caption-tip__content">
            <div className="caption-tip__source">
              <Icon name="captions" size={16} /><span aria-hidden="true">Live captions</span>
              <time dateTime={new Date(caption.at).toISOString()}>{ukClock.format(caption.at)} UK</time>
            </div>
            <p>“{caption.excerpt.before}<mark>{caption.excerpt.match}</mark>{caption.excerpt.after}”</p>
            {guide && <small aria-hidden="true">{guide}</small>}
          </div>
        </div>, document.body,
      )}
    </>
  );
}
