import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TopicGraph } from "../src/graph";
import type { Trend } from "../src/trending";
import type { WireComment } from "../src/wire";

interface Hold {
  comments: WireComment[];
  trends: Trend[];
  graph: TopicGraph;
  at: number;
  manual: boolean;
}

/** Freeze just the reading list. The socket, programme and room stay live.
 * Keep the snapshot itself so even a full buffer rollover can't evict the
 * comment being read. Going back to the top releases an automatic hold. */
export function useReadingFeed(live: WireComment[], trends: Trend[], graph: TopicGraph) {
  const reader = useRef<HTMLElement>(null);
  const conversation = useRef<HTMLDivElement>(null);
  const [hold, setHold] = useState<Hold | null>(null);
  const snapshot = useCallback((manual: boolean) => ({
    comments: live, trends, graph, at: Date.now(), manual,
  }), [live, trends, graph]);

  useLayoutEffect(() => {
    const scroller = reader.current!;
    const column = conversation.current!;
    const track = () => {
      const reading = column.getBoundingClientRect().top < scroller.getBoundingClientRect().top - 1
        && !!column.querySelector(".results")?.getClientRects().length;
      setHold(current => {
        if (current?.manual) return current;
        if (!reading || !live.length) return null;
        return current ?? snapshot(false);
      });
    };
    scroller.addEventListener("scroll", track, { passive: true });
    return () => scroller.removeEventListener("scroll", track);
  }, [live, snapshot]);

  const goToFeed = useCallback(() => {
    const column = conversation.current!;
    const scroller = reader.current!;
    const offset = column.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (offset < 0) scroller.scrollTop += offset;
    setHold(current => current?.manual ? current : null);
  }, []);
  const resume = () => {
    goToFeed();
    setHold(null);
  };
  const pause = () => setHold(snapshot(true));
  const read = () => setHold(current => current ?? snapshot(false));

  // Snapshots on reconnect may be shorter or include older comments.
  const arrivals = useMemo(() => {
    if (!hold) return [];
    const ids = new Set(hold.comments.map(c => c.uuid));
    const newest = hold.comments[0]?.postedAt;
    const cutoff = newest ? Date.parse(newest) : -Infinity;
    return live.filter(c => !ids.has(c.uuid) && Date.parse(c.postedAt) >= cutoff);
  }, [hold, live]);
  return { reader, conversation, hold, arrivals, pause, read, resume, goToFeed };
}
