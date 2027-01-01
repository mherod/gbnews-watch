import { useEffect, useMemo, useRef, useState } from "react";
import type { ProgrammeHints } from "../src/programme-hints";
import { captionMentionsByTrend, type Trend } from "../src/trending";
import { mergeCaptionHistory, type CaptionLine } from "../src/wire";

/** Load the longer buffer when the first subtitle button appears. One request
 * serves the whole row, then the socket or health poll keeps the counts live. */
export function useCaptionMentions(trends: Trend[], lines: CaptionLine[], programme: ProgrammeHints) {
  const [history, setHistory] = useState<CaptionLine[]>([]);
  const requested = useRef(false);
  const hasCaptions = trends.some(t => t.caption);

  useEffect(() => {
    const now = Date.now();
    // The trend timer keeps running during a break in the subtitles. Age out
    // old mentions then too, without re-indexing an unchanged buffer.
    setHistory(previous => {
      const next = mergeCaptionHistory(previous, lines, now);
      return previous.length === next.length && next.every((line, i) => line === previous[i]) ? previous : next;
    });
  }, [lines, trends]);

  useEffect(() => {
    if (!hasCaptions || requested.current) return;
    requested.current = true;
    const load = async () => {
      try {
        const response = await fetch("/api/captions", { signal: AbortSignal.timeout(8_000) });
        if (!response.ok) throw new Error("No caption history");
        const { captions } = await response.json();
        if (!Array.isArray(captions)) throw new Error("Invalid caption history");
        const now = Date.now();
        setHistory(current => mergeCaptionHistory(captions, current, now));
      } catch {
        // Keep counting the live feed. Retry when captioned topics return.
        requested.current = false;
      }
    };
    void load();
  }, [hasCaptions]);

  return useMemo(() => captionMentionsByTrend(trends, history, programme), [trends, history, programme]);
}
