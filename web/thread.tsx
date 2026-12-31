import { useLayoutEffect, useMemo, useState } from "react";
import type { WireRecord } from "../src/wire";
import { Comment, type CommentOptions } from "./comment";
import { Icon } from "./icon";
import { matchesFilter, mergeReplies, threadTopics, type Thread, type topicIndex } from "./threads";

interface HistoryPage {
  replies: WireRecord[];
  next?: string;
}

export function ConversationThread({ thread, now, options, topics, onRead }: {
  thread: Thread;
  now: number;
  options: CommentOptions;
  topics: ReturnType<typeof topicIndex>;
  onRead: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState<HistoryPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [jump, setJump] = useState<string | null>(null);
  const replies = useMemo(() => history ? mergeReplies(thread, history.replies) : thread.replies, [thread, history]);
  const byId = useMemo(() => new Map(replies.map(c => [c.uuid, c])), [replies]);
  const root = thread.root;
  const total = history && !history.next ? replies.length : Math.max(replies.length, root?.replies ?? 0);
  const hasEarlier = history ? !!history.next : total > replies.length;
  const { filterLower, filterRe, onTerm } = options;
  const tags = useMemo(() => {
    if (!total || filterLower) return [];
    return threadTopics(thread, topics).slice(0, 2);
  }, [total, filterLower, thread, topics]);
  // Keep the matching part of a conversation visible even when a newer
  // sibling has changed the subject.
  const preview = filterLower ? replies.filter(c => matchesFilter(c, filterLower, filterRe)) : [];
  const visible = expanded ? replies : preview.length ? preview : replies.slice(-1);
  const canExpand = expanded || hasEarlier || replies.length > visible.length;
  const replyId = "replies-" + thread.id;

  async function loadPage() {
    if (loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const url = new URL("/api/threads/" + encodeURIComponent(thread.id), location.origin);
      if (history?.next) url.searchParams.set("from", history.next);
      const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
      if (!response.ok) throw new Error("Thread unavailable");
      const page: HistoryPage = await response.json();
      setHistory({ replies: [...(history?.replies ?? []), ...page.replies], next: page.next });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  function open() {
    onRead();
    setExpanded(true);
    if (!history && hasEarlier) void loadPage();
  }
  useLayoutEffect(() => {
    if (!jump) return;
    const target = document.getElementById("c-" + jump);
    if (target) {
      target.scrollIntoView({ block: "center" });
      target.focus({ preventScroll: true });
      target.classList.add("comment--flash");
    }
    setJump(null);
  }, [jump]);

  return (
    <li className="thread" data-replies={visible.length > 0 || undefined}>
      {root ? <Comment c={root} now={now} options={options} /> : (
        <p className="thread__missing"><Icon name="reply" size={15} />Original comment unavailable</p>
      )}
      {(canExpand || tags.length > 0) && (
        <div className="thread__tools">
          {canExpand && (
            <button type="button" className="thread__toggle" aria-controls={replyId}
              aria-expanded={expanded} onClick={() => expanded ? setExpanded(false) : open()}>
              <Icon name="comments" size={15} />
              {expanded ? "Collapse thread" : total === 1 ? "View reply" : `View all ${total} replies`}
              <Icon name="down" size={14} />
            </button>
          )}
          {tags.length > 0 && (
            <div className="thread__topics" role="group" aria-label="Topics in this thread">
              <Icon name="map" size={14} />
              {tags.map(t => <button key={t.id} type="button" onClick={() => onTerm(t.label)}>{t.label}</button>)}
            </div>
          )}
        </div>
      )}
      <div id={replyId}>
        {visible.length > 0 && (
          <ol className="thread__replies" aria-label={root ? `Replies to ${root.author}` : "Replies"}>
            {visible.map(c => (
              <li key={c.uuid}>
                <Comment c={c} now={now} options={options}
                  parent={c.parentUuid === root?.uuid ? root : c.parentUuid ? byId.get(c.parentUuid) : undefined}
                  onJump={id => { open(); setJump(id); }} />
              </li>
            ))}
          </ol>
        )}
        {expanded && (loading || failed || hasEarlier || !visible.length) && (
          <div className="thread__history" role="status">
            {loading ? "Loading replies…" : failed ? (
              <>Couldn’t load replies. <button onClick={loadPage}>Try again</button></>
            ) : hasEarlier ? <button onClick={loadPage}>Load more replies</button> : "No public replies available."}
          </div>
        )}
      </div>
    </li>
  );
}
