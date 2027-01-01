import { useEffect, useMemo, useRef, useState } from "react";
import type { ProgrammeHints } from "../src/programme-hints";
import { captionMentionsByTrend, createCaptionSearch, type Trend } from "../src/trending";
import { CAPTION_WINDOW_MS, mergeCaptionHistory, type CaptionLine } from "../src/wire";

/** One backfill per programme serves the whole row. The live socket or health
 * poll supplies new speech. Recover missed cues after a long disconnection. */
export function useCaptionMentions(trends: Trend[], lines: CaptionLine[], programme: ProgrammeHints) {
  const [history, setHistory] = useState<CaptionLine[]>([]);
  const search = useMemo(createCaptionSearch, []);
  const start = programme?.start, end = programme?.end;
  const shouldLoad = !!programme || trends.some(t => t.caption);
  const lastCue = useRef<number>(0);
  const [reconnect, setReconnect] = useState(0);
  // An unlisted programme still uses the rolling fallback, even in silence.
  const fallbackTick = programme ? undefined : trends;

  useEffect(() => {
    const now = Date.now();
    const latest = lines.at(-1);
    const at = latest && Date.parse(latest.at);
    if (at && at > lastCue.current) {
      if (lastCue.current && at - lastCue.current > CAPTION_WINDOW_MS) setReconnect(n => n + 1);
      lastCue.current = at;
    }
    setHistory(previous => {
      const next = mergeCaptionHistory(previous, lines, now, programme);
      const unchanged = next.length === previous.length && next.every((line, i) =>
        line.at === previous[i]!.at && line.text === previous[i]!.text);
      return unchanged ? previous : next;
    });
  }, [lines, programme, fallbackTick]);

  useEffect(() => {
    if (!shouldLoad) return;
    const slot = start !== undefined && end !== undefined ? { start, end } : undefined;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        const response = await fetch("/api/captions", { signal });
        if (!response.ok) throw new Error("No caption history");
        const { captions, programmeStart, retry: incomplete } = await response.json();
        if (controller.signal.aborted) return;
        if (!Array.isArray(captions) || (slot && programmeStart != null && programmeStart !== start)) {
          throw new Error("Invalid or stale caption history");
        }
        const now = Date.now();
        setHistory(current => mergeCaptionHistory(captions, current, now, slot));
        if (incomplete || (slot && programmeStart === null)) retry = setTimeout(load, 30_000);
      } catch {
        // Continue counting the live feed while the archive recovers.
        if (!controller.signal.aborted) retry = setTimeout(load, 30_000);
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [shouldLoad, start, end, reconnect]);

  const mentions = useMemo(() => captionMentionsByTrend(trends, history, programme, search),
    [trends, history, programme, search]);
  // Allow for an opening sting or a short delay in the first subtitle.
  const first = history[0] && Date.parse(history[0].at);
  const coverageStart = first && programme && first - programme.start > CAPTION_WINDOW_MS ? first : undefined;
  return { mentions, coverageStart };
}
