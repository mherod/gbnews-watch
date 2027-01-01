import { useEffect, useMemo, useRef, useState } from "react";
import type { ProgrammeHints } from "../src/programme-hints";
import { captionMentions, type Trend } from "../src/trending";
import { mergeCaptionHistory, type CaptionLine } from "../src/wire";

/** The live feed is enough to open the preview immediately. Fetch the longer
 * buffer once, on demand, then keep it current from the socket or health poll. */
export function useCaptionMentions(caption: Trend["caption"], lines: CaptionLine[], programme: ProgrammeHints) {
  const [history, setHistory] = useState<CaptionLine[]>([]);
  const requested = useRef(false);
  const open = !!caption;

  useEffect(() => {
    const now = Date.now();
    setHistory(previous => mergeCaptionHistory(previous, lines, now));
  }, [lines, open]);

  useEffect(() => {
    if (!open || requested.current) return;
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
        // The live preview still works. Retry on the next open.
        requested.current = false;
      }
    };
    void load();
  }, [open]);

  return useMemo(() => caption ? captionMentions(caption, history, programme) : [], [caption, history, programme]);
}
