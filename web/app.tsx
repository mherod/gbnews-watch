import {
  StrictMode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { createRoot } from "react-dom/client";

import type { WireProgramme } from "../src/schedule";
import { broadcastsAt } from "../src/airtime";
import { discussedGuests, programmeHints, type ProgrammeHints } from "../src/programme-hints";
import { CAPTION_LIMIT, recentCaptions, type CaptionLine, type ServerMessage, type Stats, type WireComment } from "../src/wire";
import { computeTrends, mergeStickyTrends, termRegex, trendKey, type StickyEntry, type Trend } from "../src/trending";
import { roomMood, type Mood } from "../src/sentiment";
import { isEmoji, topEmoji, type EmojiCount } from "../src/emoji";
import type { TopicGraph } from "../src/graph";
import {
  canonicalizeTrends,
  deserializeMemory,
  emptyMemory,
  memoryToGraph,
  type TopicMemory,
} from "../src/memory";
import { canonicalTopic, entityPattern, registerPresenterEntities } from "../src/entities";
import { Captions } from "./captions";
import { TrendChip } from "./trend-chip";
import { trendPreview } from "./trend-preview";
import { useCaptionHistory, useCaptionMentions } from "./use-caption-mentions";
import type { HlTerm } from "./comment";
import { ConversationThread } from "./thread";
import { groupThreads, matchesFilter, relatedTopics, threadMatches, topicIndex, usefulTopic } from "./threads";
import { Constellation } from "./constellation";
import { Icon } from "./icon";
import { Masthead, OnAir } from "./broadcast";
import { ukTime } from "./uk-time";
import { PlaybackProvider } from "./playback";
import { useReadingFeed } from "./use-reading-feed";

/** How often the shared server-side memory is re-fetched. */
const ROOM_POLL_MS = 8_000;

/**
 * How often the broadcast grid is re-fetched. The route serves a 30-minute
 * server-side cache behind Cache-Control max-age=60, so polling faster than
 * this buys nothing; programme handovers are computed client-side between
 * polls, so they still flip on the second.
 */
const SCHEDULE_POLL_MS = 5 * 60_000;

const FEED_LIMIT = 150;
/** Rolling window the activity sparkline covers. */
const SPARK_WINDOW_MS = 90_000;
const SPARK_BUCKETS = 30;

// ---------------------------------------------------------------- helpers

/** Keep the first occurrence of each comment uuid, preserving order. */
function dedupe(comments: WireComment[]): WireComment[] {
  const seen = new Set<string>();
  return comments.filter((c) => (seen.has(c.uuid) ? false : (seen.add(c.uuid), true)));
}

// ---------------------------------------------------------------- data hook

interface FeedState {
  comments: WireComment[];
  captions: CaptionLine[];
  stats: Stats;
  connected: boolean;
  postedAt: number[];
  peakPerMinute: number;
}

function useCommentFeed(): FeedState {
  const [comments, setComments] = useState<WireComment[]>([]);
  const [captions, setCaptions] = useState<CaptionLine[]>([]);
  const [stats, setStats] = useState<Stats>({ total: 0, perMinute: 0, upstream: "connecting", clients: 0 });
  const [connected, setConnected] = useState(false);
  const postedAt = useMemo(() => comments.map(c => Date.parse(c.postedAt)), [comments]);
  const [peakPerMinute, setPeak] = useState(0);
  const retries = useRef(0);

  useEffect(() => {
    setPeak((p) => Math.max(p, stats.perMinute));
  }, [stats.perMinute]);

  useEffect(() => {
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let pollInterval: ReturnType<typeof setInterval> | undefined;
    let closed = false;

    const pollHealth = async () => {
      try {
        const res = await fetch("/api/health");
        if (!res.ok) return;
        const data = await res.json();
        if (closed || socket?.readyState === WebSocket.OPEN) return;
        if (data.comments) setComments(dedupe(data.comments).slice(0, FEED_LIMIT));
        if (data.captions) setCaptions(data.captions);
        setStats({
          total: data.total ?? 0,
          perMinute: data.perMinute ?? 0,
          upstream: data.upstream ?? "live",
          clients: data.clients ?? 1,
        });
        setConnected(true);
      } catch {
        // network error during poll
      }
    };

    const connect = () => {
      if (closed) return;
      const protocol = location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${protocol}://${location.host}/ws`);

      socket.onopen = () => {
        retries.current = 0;
        setConnected(true);
        clearInterval(pollInterval);
        pollInterval = undefined;
      };

      socket.onmessage = (event) => {
        const message: ServerMessage = JSON.parse(event.data);
        setStats(message.stats);
        if (message.type === "snapshot") {
          setComments(dedupe(message.comments).slice(0, FEED_LIMIT));
          setCaptions(message.captions);
        }
        if (message.type === "caption") {
          setCaptions(current => [...current, message.caption].slice(-CAPTION_LIMIT));
        }
        if (message.type === "comment") {
          const incoming = message.comment;
          setComments((current) => {
            // The same comment can arrive twice (socket + poll, or a re-broadcast);
            // keep one copy so React keys stay unique and the feed doesn't repeat.
            if (current.some((c) => c.uuid === incoming.uuid)) return current;
            return [incoming, ...current].slice(0, FEED_LIMIT);
          });
        }
      };

      socket.onclose = () => {
        setConnected(false);
        if (closed) return;
        if (!pollInterval) {
          pollHealth();
          pollInterval = setInterval(pollHealth, 3000);
        }
        retry = setTimeout(connect, Math.min(8000, 500 * 2 ** retries.current++));
      };

      socket.onerror = () => socket?.close();
    };

    connect();
    pollHealth();
    pollInterval = setInterval(pollHealth, 3000);

    return () => {
      closed = true;
      clearTimeout(retry);
      if (pollInterval) clearInterval(pollInterval);
      if (!socket) return;
      socket.onclose = null;
      const target = socket;
      if (target.readyState === WebSocket.CONNECTING) {
        target.addEventListener("open", () => target.close(), { once: true });
      } else if (target.readyState === WebSocket.OPEN) {
        target.close();
      }
    };
  }, []);

  return { comments, captions, stats, connected, postedAt, peakPerMinute };
}

/** Shared 1s clock so relative times stay fresh without per-comment timers. */
function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * Recomputes trending words every few seconds, off the render/time path. A
 * topic stays in the row for a dwell time after it stops trending (so the bar
 * doesn't flicker) while fresh topics still lead — via a sticky map kept in a
 * ref across ticks.
 */
/**
 * News-cycle vocabulary from the server's cached RSS parse. Detection weight
 * only — nothing from the feed is rendered. Refreshed on the feed's own cadence;
 * failures leave the empty corpus and the detector simply works unaided.
 */
function useCorpus() {
  const corpus = useRef<{ stems: Set<string>; phrases: Set<string> }>({
    stems: new Set(),
    phrases: new Set(),
  });
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/corpus");
        if (!res.ok) return;
        const json = await res.json();
        if (cancelled) return;
        corpus.current = {
          stems: new Set(Array.isArray(json.stems) ? json.stems : []),
          phrases: new Set(Array.isArray(json.phrases) ? json.phrases : []),
        };
      } catch {
        /* offline or blocked — trends work without the corpus */
      }
    };
    load();
    const timer = setInterval(load, 10 * 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);
  return corpus;
}

type CorpusRef = ReturnType<typeof useCorpus>;

/**
 * Retain the last usable TV guide across timeouts and empty refreshes.
 */
function useSchedule(): WireProgramme[] {
  const [programmes, setProgrammes] = useState<WireProgramme[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/schedule");
        if (!res.ok) return;
        const json = await res.json();
        if (cancelled) return;
        if (Array.isArray(json.programmes) && json.programmes.length) {
          // Register before rendering so the host machinery and trend
          // detector already know every billed presenter's aliases.
          registerPresenterEntities(
            json.programmes.flatMap((p: WireProgramme) => p.presenters ?? []),
          );
          setProgrammes(json.programmes);
        }
      } catch {
        /* offline — keep showing the last grid we fetched */
      }
    };
    load();
    const timer = setInterval(load, SCHEDULE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);
  return programmes;
}

function useTrends(
  comments: WireComment[],
  captions: CaptionLine[],
  corpus: CorpusRef,
  memory: MutableRefObject<TopicMemory | null>,
  programme: ProgrammeHints,
) {
  const [trends, setTrends] = useState<Trend[]>([]);
  const latest = useRef({ comments, captions });
  latest.current = { comments, captions };
  const sticky = useRef<Map<string, StickyEntry>>(new Map());
  const previousProgramme = useRef<ProgrammeHints>(undefined);
  const populated = comments.length > 0 || captions.length > 0;
  useEffect(() => {
    // A guest may be identified after the first-name chip appeared. Retire
    // the reverse mapping too when that temporary alias goes out of scope.
    const previous = previousProgramme.current;
    for (const [key, { trend }] of sticky.current) {
      const resolved = programme?.resolve(trend.word);
      if ((resolved && resolved !== trend.word) || (previous?.start !== programme?.start && trend.hint)
          || previous?.cues.get(trend.word)?.pattern !== programme?.cues.get(trend.word)?.pattern) {
        sticky.current.delete(key);
      }
    }
    previousProgramme.current = programme;
    const compute = () => {
      const now = Date.now();
      let fresh = computeTrends(latest.current.comments, now, {
        limit: 14, minTrends: 0, corpus: corpus.current, programme, captions: latest.current.captions,
      });
      // The memory has already consolidated identities ("Burnham" is "Andy
      // Burnham") — adopt them so the row and the map tell one story.
      if (memory.current) fresh = canonicalizeTrends(memory.current, fresh);
      setTrends(mergeStickyTrends(fresh.filter(t => usefulTopic(t.word)), sticky.current, now, { display: 6 }));
    };
    compute();
    const timer = setInterval(compute, 4000);
    return () => clearInterval(timer);
  }, [populated, programme]);
  return trends;
}

// ---------------------------------------------------------------- sparkline

function Sparkline({ postedAt, now }: { postedAt: number[]; now: number }) {
  const bars = useMemo(() => {
    const buckets = new Array(SPARK_BUCKETS).fill(0);
    const size = SPARK_WINDOW_MS / SPARK_BUCKETS;
    for (const t of postedAt) {
      const idx = SPARK_BUCKETS - 1 - Math.floor((now - t) / size);
      if (idx >= 0 && idx < SPARK_BUCKETS) buckets[idx]++;
    }
    return buckets;
  }, [postedAt, now]);

  const max = Math.max(1, ...bars);
  const w = 3;
  const gap = 1.5;
  const height = 22;
  const width = SPARK_BUCKETS * (w + gap);

  return (
    <svg className="spark" viewBox={`0 0 ${width} ${height}`} width={width} height={height}
      preserveAspectRatio="none" role="img" aria-label={`${bars.reduce((a, b) => a + b, 0)} recent comments in the last 90 seconds`}>
      {bars.map((v, i) => {
        const h = v === 0 ? 1.5 : Math.max(2, (v / max) * height);
        return (
          <rect
            key={i}
            x={i * (w + gap)}
            y={height - h}
            width={w}
            height={h}
            rx={1}
            className="spark__bar"
            opacity={v > 0 ? 1 : 0.4}
          />
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------- header
function Trends({ trends: live, filter, onToggle, emoji, programme, captions, now }: {
  trends: Trend[];
  filter: string | null;
  onToggle: (word: string) => void;
  emoji: EmojiCount[];
  now: number;
  programme: ProgrammeHints;
  captions: CaptionLine[];
}) {
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const lastRank = useRef(new Map<string, number>());
  const [moves, setMoves] = useState(new Map<string, string>());
  const [preview, dispatchPreview] = useReducer(trendPreview, null);
  // The short speech window can expire halfway through reading or playing
  // a quote. Keep only the chosen chip in place until the reader closes it.
  const [held, setHeld] = useState<{ trend: Trend; index: number; start?: number }>();
  const selected = preview?.pinned ? preview.word : undefined;
  const start = programme?.start;
  useLayoutEffect(() => {
    if (held && held.trend.word === selected) {
      if (held.start !== start) dispatchPreview({ type: "dismiss", word: selected });
      return;
    }
    const index = live.findIndex(t => t.word === selected);
    const trend = live[index];
    setHeld(trend?.source === "captions" ? { trend, index, start } : undefined);
  }, [selected, start, live, held]);
  const trends = useMemo(() => {
    if (!held || held.start !== start || held.trend.word !== selected) return live;
    const same = (t: Trend) => trendKey(t.word) === trendKey(held.trend.word);
    const row = live.filter(t => !same(t));
    const current = live.find(same) ?? held.trend;
    row.splice(held.index, 0, { ...current, word: selected });
    return row;
  }, [live, held, selected, start]);
  const { mentions, coverageStart } = useCaptionMentions(trends, captions, programme);
  const order = trends.map(t => t.word).join("|");

  // A rank change gets a small arrow in the count's space. Never push its
  // neighbours around just to make room for a temporary indicator.
  useEffect(() => {
    const changes = new Map<string, string>();
    trends.forEach(({ word }, i) => {
      const was = lastRank.current.get(word);
      if (was !== undefined && was !== i) changes.set(word, i < was ? "↑" : "↓");
    });
    lastRank.current = new Map(trends.map((t, i) => [t.word, i]));
    setMoves(changes);
    const timer = setTimeout(() => setMoves(new Map()), 2600);
    return () => clearTimeout(timer);
  }, [order]);

  useLayoutEffect(() => {
    const strip = row.current!;
    const update = () => {
      const left = strip.scrollLeft > 1;
      const right = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      setEdges(prev => prev.left === left && prev.right === right ? prev : { left, right });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(strip);
    observer.observe(strip.firstElementChild!);
    strip.addEventListener("scroll", update, { passive: true });
    return () => {
      strip.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);

  const step = (direction: number) => {
    const strip = row.current!;
    strip.scrollBy({ left: direction * strip.clientWidth * 0.75 });
  };
  return (
    <nav className="trends" aria-label="Trending topics">
      <span className="trends__label"><Icon name="trend" size={19} />Trending</span>
      <div className="trends__rail">
        {edges.left && <button className="step step--back" aria-label="Previous topics" title="Previous topics" onClick={() => step(-1)}><Icon name="arrow" /></button>}
        <div className="trends__chips" ref={row}>
          <div className="trends__track">
            {trends.map(t => (
              <TrendChip key={t.word} trend={t} move={moves.get(t.word)} programme={programme} now={now}
                open={preview?.word === t.word} dispatchPreview={dispatchPreview}
                mentions={mentions.get(t.word) ?? []} coverageStart={coverageStart} selectedAt={preview?.at}
                active={filter?.toLowerCase() === t.word.toLowerCase()} onToggle={onToggle} />
            ))}
            {emoji.map(e => (
              <button key={e.emoji} className="trends__chip emoji-chip" aria-pressed={filter === e.emoji}
                onClick={() => onToggle(e.emoji)} title={`Filter comments by ${e.emoji}`}>
                {e.emoji}<span>{e.count}</span>
              </button>
            ))}
            {!trends.length && !emoji.length && <span className="quiet">Listening for topics…</span>}
          </div>
        </div>
        {edges.right && <button className="step step--next" aria-label="More topics" title="More topics" onClick={() => step(1)}><Icon name="arrow" /></button>}
      </div>
    </nav>
  );
}

function RoomStats({ stats, postedAt, now, peak, mood, host, verdict, share }: {
  stats: Stats;
  postedAt: number[];
  now: number;
  peak: number;
  mood: Mood | null;
  host?: string;
  verdict?: Mood | null;
  share?: number;
}) {
  const negative = Math.round((mood?.negFrac ?? 0) * 100);
  const positive = Math.round((mood?.posFrac ?? 0) * 100);
  return (
    <section className="pulse panel" aria-labelledby="pulse-title">
      <div className="panel__head">
        <h2 id="pulse-title"><Icon name="pulse" size={21} />Room pulse</h2>
        <span className="readers" title="Connected tabs"><Icon name="users" size={16} />{stats.clients} {stats.clients === 1 ? "reader" : "readers"}</span>
      </div>
      <dl className="meters">
        <div title="Comments since the server started">
          <dt>Comments</dt>
          <dd>{stats.total.toLocaleString("en-GB")}</dd>
        </div>
        <div title={`Peak this visit: ${peak} per minute`}>
          <dt>Per minute</dt>
          <dd>{stats.perMinute}</dd>
        </div>
        <div className="activity" title="Recent comments by posting time, in three-second intervals">
          <dt>Last 90s</dt>
          <dd><Sparkline postedAt={postedAt} now={now} /></dd>
        </div>
      </dl>
      <div className="mood">
        <div className="mood__line">
          <span>Room mood</span>
          <strong className={`tone--${mood?.tone ?? "idle"}`}>{mood?.label ?? "Listening…"}</strong>
        </div>
        {mood && negative + positive > 0 ? (
          <div title={`Balance of positive and negative comments over the last 5 minutes`}>
            <div className="mood__bar" aria-hidden="true"><i style={{ width: negative + "%" }} /></div>
            <div className="mood__split">
              <span>{negative}% negative</span><span>{positive}% positive</span>
            </div>
          </div>
        ) : <p className="quiet">Waiting for more reactions.</p>}
        {host && verdict && (
          <p className="verdict">{share}% mention {host} · <b>{verdict.label}</b></p>
        )}
      </div>
    </section>
  );
}
// ---------------------------------------------------------------- app

function App() {
  const { comments: live, captions, stats, connected, postedAt, peakPerMinute } = useCommentFeed();
  const [mobileRoom, setMobileRoom] = useState(false);
  const now = useNow(1000);
  const corpus = useCorpus();
  const programmes = useSchedule();
  // Cheap enough to run on the 1s clock — this is what makes a handover flip
  // on time even though the grid itself is only polled every few minutes.
  const { onAir, nextUp } = useMemo(() => broadcastsAt(programmes, now), [programmes, now]);
  const transcript = useCaptionHistory(captions, onAir, now);

  // Use the same shared room evidence for first names and the map.
  const memoryRef = useRef<TopicMemory | null>(null);
  if (memoryRef.current === null) {
    memoryRef.current = emptyMemory(Date.now());
    // The graph no longer lives per-browser; clear the orphaned local copies.
    try {
      localStorage.removeItem("gbnews-watch:topic-memory:v2");
      localStorage.removeItem("gbnews-watch:topic-memory:v3");
    } catch {
      /* storage blocked — nothing to clean */
    }
  }
  const room = memoryRef.current;
  // Keep the caption index warm while new posts mention the same people.
  const guestKey = useMemo(() => discussedGuests(onAir, room, live, recentCaptions(transcript, Date.now())).join("\n"),
    [onAir, room, live, transcript]);
  const programme = useMemo(() => programmeHints(onAir, programmes, guestKey ? guestKey.split("\n") : []),
    [onAir, programmes, guestKey]);
  // The verdict belongs only to the lead presenter, even on broadcasts with multiple co-hosts.
  const host = programme?.presenters[0] ?? null;
  // How the room is taking the host: share of recent dispatches that mention
  // them, and the mood across just those dispatches. The verdict gets the same
  // hysteresis as the room pill — declared here so it precedes its use.
  const hostToneRef = useRef<Mood["tone"] | undefined>(undefined);
  const hostStats = useMemo(() => {
    if (!host || !onAir || live.length === 0) return null;
    const startMs = Date.parse(onAir.start);
    const during = Number.isFinite(startMs)
      ? live.filter((c) => new Date(c.postedAt).getTime() >= startMs)
      : live;
    if (during.length === 0) return null;
    const mentioning = during.filter((c) => host.re.test(c.body));
    const share = Math.round((mentioning.length / during.length) * 100);
    const mood = roomMood(mentioning, Date.now(), {
      windowMs: 600_000,
      minScored: 3,
      previousTone: hostToneRef.current,
    });
    if (mood) hostToneRef.current = mood.tone;
    return { share, mood };
  }, [live, host, onAir]);
  // Handovers observed while this tab was open — each becomes an
  // edition-change rule in the feed at the second the billing flipped.
  const [handovers, setHandovers] = useState<{ at: number; title: string; presenter?: string }[]>([]);
  const prevProgrammeRef = useRef<string | null>(null);
  useEffect(() => {
    const title = onAir?.title ?? null;
    if (title !== null && prevProgrammeRef.current !== null && title !== prevProgrammeRef.current && onAir) {
      const at = Date.parse(onAir.start);
      setHandovers((h) =>
        [...h, { at: Number.isFinite(at) ? at : Date.now(), title, presenter: onAir.presenters[0] }].slice(-4),
      );
    }
    if (title !== null) prevProgrammeRef.current = title;
  }, [onAir]);

  // The previous host keeps a dimmed highlight for a while after handover, so
  // the subject of half the thread doesn't vanish mid-conversation.
  const prevHostRef = useRef<typeof host>(null);
  const [exHost, setExHost] = useState<{ h: NonNullable<typeof host>; until: number } | null>(null);
  useEffect(() => {
    const prev = prevHostRef.current;
    if (prev && host && prev.display !== host.display) {
      setExHost({ h: prev, until: Date.now() + 15 * 60_000 });
    }
    prevHostRef.current = host;
  }, [host]);
  const exHostActive = exHost && exHost.until > now && (!host || exHost.h.display !== host.display) ? exHost.h : null;

  const trends = useTrends(live, transcript, corpus, memoryRef, programme);
  const [graph, setGraph] = useState<TopicGraph>({ nodes: [], links: [] });
  const { reader, conversation, hold, arrivals, pause, read, resume, goToFeed } = useReadingFeed(live, trends, graph);
  const comments = hold?.comments ?? live;
  const feedTrends = hold?.trends ?? trends;
  const feedGraph = hold?.graph ?? graph;
  // The filter arrives from the URL so a shared or reloaded link reopens the
  // same slice of the room; every toggle is folded back into ?f= below.
  const [selected, setFilter] = useState<string | null>(
    () => canonicalTopic(new URLSearchParams(location.search).get("f") ?? "") || null,
  );
  const filter = selected && (programme?.resolve(selected) ?? selected);
  const toggleFilter = useCallback((word: string) => {
    goToFeed();
    setMobileRoom(false);
    const label = programme?.resolve(word) ?? canonicalTopic(word);
    setFilter(filter?.toLowerCase() === label.toLowerCase() ? null : label);
  }, [goToFeed, filter, programme]);
  // replaceState, not pushState: chip toggles are rapid-fire, and a back
  // button that unwinds twelve filters one by one would read as broken.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (filter) params.set("f", filter);
    else params.delete("f");
    const qs = params.toString();
    history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
  }, [filter]);

  // Terms to highlight inside comment bodies: the current trends (with their
  // alias-aware entity patterns) plus the active filter. termsKey is a stable
  // string so the per-comment highlight memo only recomputes when the set
  // actually changes.
  const highlightTerms = useMemo<HlTerm[]>(() => {
    const map = new Map<string, HlTerm>();
    for (const t of feedTrends) map.set(t.word.toLowerCase(), { word: t.word, pattern: t.pattern });
    // The host is always a highlight term while on air, alias-aware; the
    // previous host stays a (dimmed) term through the handover cooldown.
    for (const p of programme?.presenters ?? []) map.set(p.display.toLowerCase(), { word: p.display, pattern: p.pattern });
    if (exHostActive && !map.has(exHostActive.display.toLowerCase())) {
      map.set(exHostActive.display.toLowerCase(), { word: exHostActive.display, pattern: exHostActive.pattern });
    }
    // Word filters join the highlight set; an emoji filter doesn't (it's tinted already).
    if (filter && !isEmoji(filter) && !map.has(filter.toLowerCase())) {
      map.set(filter.toLowerCase(), { word: filter, pattern: programme?.cues.get(filter)?.pattern ?? entityPattern(filter) });
    }
    return [...map.values()];
  }, [feedTrends, filter, programme, exHostActive]);
  const termsKey = highlightTerms.map((t) => t.pattern ?? t.word).join("|").toLowerCase();
  const filterLower = filter?.toLowerCase() ?? null;
  // Resolve an active filter to its entity pattern so filtering by "Conservative"
  // also catches "Tory".
  const filterPattern = useMemo(() => {
    if (!filterLower) return undefined;
    const fromTrends = feedTrends.find((t) => t.word.toLowerCase() === filterLower)?.pattern;
    if (fromTrends) return fromTrends;
    if (filter && programme?.cues.has(filter)) return programme.cues.get(filter)!.pattern;
    if (exHostActive && exHostActive.re.test(filterLower)) return exHostActive.pattern;
    return filter ? entityPattern(filter) : undefined;
  }, [feedTrends, filter, filterLower, programme, exHostActive]);

  // Use the same alias-aware matcher for highlighting and filtering.
  const filterRe = useMemo(
    () => (filter && !isEmoji(filter) ? termRegex(filter, filterPattern) : null),
    [filter, filterPattern],
  );

  // The tab strip is a surface too: name the slice being watched, else the
  // programme being reacted to, so the tab is findable across a wall of tabs.
  useEffect(() => {
    document.title = filter
      ? `“${filter}” — Have Your Say`
      : onAir
        ? `${onAir.title} — Have Your Say`
        : "Have Your Say — live";
  }, [filter, onAir?.title]);

  // Room mood — recompute when the comment set changes (not every second tick).
  // The last tone shown is fed back in so a balance hovering on a boundary
  // holds its label instead of flapping between two readings.
  const moodToneRef = useRef<Mood["tone"] | undefined>(undefined);
  const mood = useMemo(() => {
    const next = roomMood(live, Date.now(), {
      windowMs: 300_000,
      minScored: 4,
      previousTone: moodToneRef.current,
    });
    if (next) moodToneRef.current = next.tone;
    return next;
  }, [live]);
  const emoji = useMemo(() => topEmoji(live, Date.now(), { limit: 3 }), [live]);
  const [showRoom, setShowRoom] = useState(true);

  // Latest values for the poll loop, which must not restart on every tick.
  const trendsRef = useRef(trends);
  trendsRef.current = trends;

  const rebuildGraph = useCallback(() => {
    const mem = memoryRef.current;
    if (!mem) return;
    // The map takes the highest-ranked nodes. Related topics can reach
    // beyond that small set, including when the reader has hidden the map.
    const next = memoryToGraph(mem, { maxNodes: 60, live: new Set(trendsRef.current.map(t => t.word.toLowerCase())) });
    setGraph({ nodes: next.nodes.filter(n => usefulTopic(n.label)), links: next.links });
  }, []);

  // Poll the shared memory the server is learning. Reinforcement no longer
  // happens here — the server sees every comment whether or not a tab is open,
  // and every visitor renders this same graph.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/room");
        if (!res.ok || cancelled) return;
        memoryRef.current = deserializeMemory(JSON.stringify(await res.json()), Date.now());
        rebuildGraph();
      } catch {
        /* offline — keep showing the last graph we fetched */
      }
    };
    load();
    const timer = setInterval(load, ROOM_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [rebuildGraph]);

  // Between polls, keep the live-topic emphasis fresh.
  useEffect(() => {
    rebuildGraph();
  }, [trends, rebuildGraph]);

  const threads = useMemo(
    () => groupThreads(comments, hold?.at ?? Date.now()),
    [comments, hold],
  );
  const topics = useMemo(() => topicIndex(feedTrends, feedGraph, threads, programme), [feedTrends, feedGraph, threads, programme]);
  const filtered = useMemo(
    () => threads.filter(thread => threadMatches(thread, filter, filterRe)),
    [threads, filter, filterRe],
  );
  const related = useMemo(() => filter ? relatedTopics(filter, threads, filtered, topics, feedGraph) : [],
    [filter, threads, filtered, topics, feedGraph]);
  const pending = arrivals.filter(c => matchesFilter(c, filter, filterRe)).length;
  const options = {
    terms: highlightTerms, termsKey, filterLower, onTerm: toggleFilter,
    hostRe: host?.re ?? null, exHostRe: exHostActive?.re ?? null, filterRe,
  };
  const replyShare = live.length
    ? Math.round((live.filter(c => c.kind === "reply").length / live.length) * 100)
    : 0;

  // A thread follows its latest live reply. Reading older history never bumps it.
  const feedItems = useMemo(() => {
    const oldest = filtered.at(-1)?.at ?? Infinity;
    const conversations = filtered.map(thread => ({ kind: "thread" as const, at: thread.at, thread }));
    const changes = handovers
      .filter(h => h.at >= oldest && (!hold || h.at <= hold.at))
      .map(h => ({ kind: "handover" as const, ...h }));
    return [...conversations, ...changes].sort((a, b) => b.at - a.at);
  }, [filtered, handovers, hold]);

  const online = connected && stats.upstream === "live";
  const status = !connected && live.length ? "Offline" : stats.upstream === "reconnecting" ? "Reconnecting"
    : !online ? "Connecting" : hold ? "Paused" : "Live";
  const control = hold?.manual ? "Resume" : hold ? "Back to live" : "Pause";
  return (
    <PlaybackProvider programme={programme}>
      <Masthead now={now} />
      <main className="reader" ref={reader}>
        <div className="wrap">
          <OnAir programme={onAir} next={nextUp} now={now} />
          <Captions lines={captions} now={now} />
          <Trends trends={trends} filter={filter} onToggle={toggleFilter} emoji={emoji}
            now={now} programme={programme} captions={transcript} />
          <div ref={conversation} className="conversation" data-view={mobileRoom ? "room" : "feed"}>
            <div className="feed-tools">
              <div className="feed-tools__row">
                <h2>Conversation</h2>
                <div className="views" role="group" aria-label="View">
                  <button aria-pressed={!mobileRoom} onClick={() => { goToFeed(); setMobileRoom(false); }}>Feed</button>
                  <button aria-pressed={mobileRoom} onClick={() => { goToFeed(); setMobileRoom(true); }}>Taproom</button>
                </div>
                <span className={`status ${online ? hold ? "status--held" : "status--live" : ""}`} role="status" title={status}>{status}</span>
                <button type="button" className="pause" data-held={!!hold} disabled={!hold && !live.length}
                  title={hold ? "Show the latest comments" : "Pause incoming comments"} onClick={hold ? resume : pause}>
                  <Icon name={hold?.manual ? "play" : hold ? "up" : "pause"} size={15} />
                  {hold && pending ? `${pending} new` : control}
                </button>
              </div>
              {filter && (
                <div className="selection">
                  <div className="filter">
                    <span role="status">{filtered.length} {filtered.length === 1 ? "thread" : "threads"} for <b>“{filter}”</b></span>
                    <button type="button" className="feed__clear" onClick={() => toggleFilter(filter)}>
                      Clear <Icon name="close" size={15} />
                    </button>
                  </div>
                  {related.length > 0 && (
                    <nav className="related" aria-label="Related topics">
                      <span>Related</span>
                      {related.map(topic => (
                        <button key={topic.id} type="button" onClick={() => toggleFilter(topic.label)}>{topic.label}</button>
                      ))}
                    </nav>
                  )}
                </div>
              )}
            </div>
            <section className="results" aria-label="Comments">
              {comments.length === 0 ? (
                <div className="waiting" role="status">
                  <Icon name="comments" size={30} />
                  <p>{connected ? "Waiting for the first comment…" : "Connecting to the live feed…"}</p>
                </div>
              ) : filtered.length === 0 ? (
                <div className="waiting">
                  <Icon name="comments" size={30} />
                  <p>No recent comments match “{filter}”.</p>
                  <button type="button" className="feed__clear" onClick={() => toggleFilter(filter!)}>Show all comments</button>
                </div>
              ) : (
                <ul className="feed">
                  {feedItems.map(item => item.kind === "handover" ? (
                    <li key={`h-${item.at}`} className="handover">
                      <span>{ukTime.format(item.at)} · Now on air</span> {item.title}
                      {item.presenter ? ` with ${item.presenter}` : ""}
                    </li>
                  ) : (
                    <ConversationThread key={item.thread.id} thread={item.thread} options={options}
                      topics={topics} now={now} onRead={read} />
                  ))}
                </ul>
              )}
            </section>
            <aside className="insights" aria-label="Live discussion insights">
              <RoomStats stats={stats} postedAt={postedAt} now={now} peak={peakPerMinute} mood={mood}
                host={host?.first} verdict={hostStats?.mood} share={hostStats?.share} />
              <section className="room-panel panel">
                <div className="panel__head">
                  <h2><Icon name="map" size={20} />The Taproom</h2>
                  <button type="button" className="room-panel__toggle" aria-expanded={showRoom}
                    aria-controls="topic-map" onClick={() => setShowRoom(!showRoom)}>
                    {showRoom ? "Hide map" : "Show map"}<Icon name="down" size={15} />
                  </button>
                </div>
                <div id="topic-map" hidden={!showRoom}>
                  <p>Linked topics came up together. Select one to filter the feed.</p>
                  <Constellation graph={graph} filter={filter} onToggle={toggleFilter} hostRe={host?.re} />
                </div>
              </section>
              <p className="feed-summary">{live.length} recent comments · {replyShare}% replies</p>
            </aside>
          </div>
        </div>
      </main>
    </PlaybackProvider>
  );
}

// Reuse the root across HMR module re-evaluations so dev doesn't warn about
// calling createRoot twice on the same container.
const container = document.getElementById("root")!;
const store = window as unknown as { __feedRoot?: ReturnType<typeof createRoot> };
const root = store.__feedRoot ?? (store.__feedRoot = createRoot(container));
root.render(
  <StrictMode>
    <App />
  </StrictMode>,
);
