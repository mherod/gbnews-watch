import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Post } from "./threads";
import { Icon } from "./icon";

function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  return (words[0]![0]! + (words[1]?.[0] ?? "")).toUpperCase();
}

/** A stable colour hint, derived from the author's name. */
const SWATCHES = ["#f69072", "#8aaaea", "#85c3b3", "#d5a0d8", "#d8ae72", "#a0abed", "#9fbd75", "#dc899d"];

function avatarStyle(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return { "--avatar": SWATCHES[h % SWATCHES.length] } as CSSProperties;
}

/** Compact, ticks-every-second relative time. */
function relativeTime(ms: number, now: number) {
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem ? `${hours}h ${rem}m` : `${hours}h`;
}

const stamp = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit", minute: "2-digit", second: "2-digit",
  day: "2-digit", month: "short", timeZone: "Europe/London",
});

type Span = { start: number; end: number; kind: "trend" | "filter"; text: string };
const SPAN_PRIORITY = { filter: 0, trend: 1 };
/** A term to highlight: its display word plus an optional alias-aware regex source. */
export type HlTerm = { word: string; pattern?: string };

/** Make the active filter and trending terms interactive inside the text. */
function highlightBody(
  text: string,
  terms: readonly HlTerm[],
  filterRe: RegExp | null,
  activeFilter: string | null,
  onTerm: (term: string) => void,
  hostRe: RegExp | null,
  exHostRe: RegExp | null,
): ReactNode {
  const spans: Span[] = [];

  // Trend terms — each matches its own word, or an alias-aware pattern for known
  // entities (so the "Conservative" chip lights up "Tory"). Longest source first
  // so multi-word/phrase forms win over their parts; entities with a pattern
  // bypass the length floor so short ones (EU) still highlight.
  const sources = terms
    .filter((t) => t.pattern !== undefined || t.word.length >= 3)
    .map((t) => t.pattern ?? t.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .sort((a, b) => b.length - a.length);
  if (sources.length > 0) {
    try {
      const re = new RegExp(`\\b(${sources.join("|")})\\b`, "gi");
      for (let m = re.exec(text); m !== null; m = re.exec(text)) {
        // A match on any alias clears the same active filter.
        const isFilter = filterRe !== null && filterRe.test(m[0]);
        spans.push({ start: m.index, end: m.index + m[0].length, kind: isFilter ? "filter" : "trend", text: m[0] });
        if (m.index === re.lastIndex) re.lastIndex++;
      }
    } catch {
      /* bad term → skip trend highlighting */
    }
  }

  if (spans.length === 0) return text;

  // Highest-priority spans first, then drop any that overlap an accepted one.
  spans.sort((a, b) => SPAN_PRIORITY[a.kind] - SPAN_PRIORITY[b.kind] || a.start - b.start);
  const chosen: Span[] = [];
  for (const s of spans) {
    if (!chosen.some((c) => s.start < c.end && c.start < s.end)) chosen.push(s);
  }
  chosen.sort((a, b) => a.start - b.start);

  const nodes: ReactNode[] = [];
  let last = 0;
  for (const s of chosen) {
    if (s.start > last) nodes.push(text.slice(last, s.start));
    const isFilter = s.kind === "filter";
    const isHost = !isFilter && hostRe !== null && hostRe.test(s.text);
    const isExHost = !isFilter && !isHost && exHostRe !== null && exHostRe.test(s.text);
    nodes.push(
      <button
        key={s.start}
        type="button"
        className={isFilter ? "hl hl--filter" : isHost ? "hl hl--host" : isExHost ? "hl hl--exhost" : "hl"}
        aria-pressed={isFilter}
        aria-label={isFilter ? `Clear filter “${s.text}”` : `Filter comments to “${s.text}”`}
        onClick={() => onTerm(isFilter && activeFilter ? activeFilter : s.text)}
      >
        {s.text}
      </button>,
    );
    last = s.end;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** Comment body clamped to a few lines, expandable when it overflows. */
function CommentBody({ text, terms, termsKey, filterLower, onTerm, hostRe, exHostRe, filterRe }: {
  text: string;
  terms: readonly HlTerm[];
  termsKey: string;
  filterLower: string | null;
  onTerm: (term: string) => void;
  hostRe: RegExp | null;
  exHostRe: RegExp | null;
  filterRe: RegExp | null;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (!expanded) setOverflows(el.scrollHeight - el.clientHeight > 4);
      // Clipping a long paragraph must not leave invisible keyboard targets.
      const bottom = el.getBoundingClientRect().bottom;
      for (const term of el.querySelectorAll("button")) {
        term.inert = !expanded && term.getBoundingClientRect().bottom > bottom + 1;
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded, termsKey, filterLower]);
  const content = useMemo(
    () => highlightBody(text, terms, filterRe, filterLower, onTerm, hostRe, exHostRe),
    // termsKey stands in for the terms array; onTerm is stable. filterLower
    // stays a dep because it changes with the filter even when the alias
    // pattern behind filterRe doesn't.
    [text, termsKey, filterLower, onTerm, hostRe, exHostRe, filterRe],
  );

  const clamped = !expanded;
  const className =
    "comment__body" +
    (clamped ? " comment__body--clamped" : "") +
    (clamped && overflows ? " comment__body--faded" : "");

  return (
    <>
      <p ref={ref} className={className}>
        {content}
      </p>
      {overflows && (
        <button
          type="button"
          className="comment__more"
          aria-expanded={expanded}
          title={expanded ? "Show fewer lines of this comment" : "Expand full comment body"}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}

const echoList = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

export interface CommentOptions {
  terms: readonly HlTerm[];
  termsKey: string;
  filterLower: string | null;
  onTerm: (term: string) => void;
  hostRe: RegExp | null;
  exHostRe: RegExp | null;
  filterRe: RegExp | null;
}

export const Comment = memo(function Comment({ c, now, options, parent, onJump }: {
  c: Post;
  now: number;
  options: CommentOptions;
  parent?: Post;
  onJump?: (id: string) => void;
}) {
  const { terms, termsKey, filterLower, onTerm, hostRe, exHostRe, filterRe } = options;
  const isReply = c.kind === "reply";
  const style = avatarStyle(c.author);

  const target = parent?.author ?? c.replyingTo;
  const showTarget = isReply && target && (!parent || parent.kind === "reply");

  return (
    <article
      id={`c-${c.uuid}`}
      tabIndex={-1}
      onAnimationEnd={e => e.currentTarget.classList.remove("comment--flash")}
      onBlur={e => e.currentTarget.classList.remove("comment--flash")}
      className={`comment${isReply ? " comment--reply" : ""}${c.isTopComment ? " comment--top" : ""}`}
    >
      <div className="avatar" style={style} aria-hidden="true">
        {initials(c.author)}
      </div>
      <div className="comment__main">
        <div className="comment__head">
          <span className="comment__author">{c.author}</span>
          {c.isTopComment && <span className="tag">Featured</span>}
          {c.chatty && (
            <span
              className="chatty"
              title={`${c.chatty} comments in the last 5 min`}
            >
              Regular
            </span>
          )}
          {c.isPinned && <span className="tag tag--pin">Pinned</span>}
          {c.isEdited && <span className="comment__edited">amended</span>}
          <time className="comment__time" dateTime={c.postedAt} title={stamp.format(c.timeMs) + " UK"}>
            {relativeTime(c.timeMs, now)}
          </time>
        </div>

        {showTarget && (
          <button
            type="button"
            className={`replyto${parent ? " replyto--linked" : ""}`}
            onClick={() => parent && onJump?.(parent.uuid)}
            disabled={!parent}
            title={
              parent
                ? "Jump to the reply this answers"
                : "The original comment has scrolled out of the recent feed"
            }
          >
            <Icon name="reply" size={15} />
            <span className="replyto__name">{target}</span>
            {parent && <span className="replyto__quote">{parent.body}</span>}
          </button>
        )}

        <CommentBody
          text={c.body.trim()}
          terms={terms}
          termsKey={termsKey}
          filterLower={filterLower}
          onTerm={onTerm}
          hostRe={hostRe}
          exHostRe={exHostRe}
          filterRe={filterRe}
        />

        {c.echoes && c.echoes.length > 0 && (
          <p
            className="echoes"
            title={c.echoes.map((e) => `${e.author} · ${relativeTime(e.timeMs, now)}`).join("\n")}
          >
            <Icon name="echo" size={15} />
            Word for word by {echoList.format(c.echoes.map((e) => e.author))} · {relativeTime(c.echoes[0]!.timeMs, now)}
          </p>
        )}

        {(c.likes > 0 || c.dislikes > 0) && (
          <div className="comment__foot">
            {c.likes > 0 && <span><Icon name="heart" size={15} />{c.likes} <span className="sr-only">likes</span></span>}
            {c.dislikes > 0 && <span><Icon name="dislike" size={15} />{c.dislikes} <span className="sr-only">dislikes</span></span>}
          </div>
        )}
      </div>
    </article>
  );
});
