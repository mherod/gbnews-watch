import { collapseEchoes, type Echoed } from "../src/echoes";
import { entityPattern, matchEntityAt } from "../src/entities";
import type { TopicGraph } from "../src/graph";
import { canStandAlone, normalize, stripNonProse, termRegex, TOPIC_TOKEN, type Trend } from "../src/trending";
import type { WireComment, WireRecord } from "../src/wire";

export type Post = Echoed<WireRecord & { timeMs: number; chatty?: number }>;
export interface Thread {
  id: string;
  root?: Post;
  /** Oldest first within a conversation. */
  replies: Post[];
  /** Only live events can bring a thread to the top. */
  at: number;
}

const chronological = (a: Post, b: Post) => a.timeMs - b.timeMs || a.uuid.localeCompare(b.uuid);
const post = (c: WireRecord, chatty?: number): Post => {
  const timeMs = Date.parse(c.postedAt);
  return { ...c, timeMs, bumpAt: timeMs, chatty };
};

export function groupThreads(comments: readonly WireComment[], now: number): Thread[] {
  const records = new Map<string, WireRecord>();
  const counts = new Map<string, number>();
  const active = new Map<string, number>();
  const roots = new Set<string>();
  for (const c of comments) {
    const id = c.kind === "reply" ? c.threadUuid : c.uuid;
    const time = Date.parse(c.postedAt);
    active.set(id, Math.max(active.get(id) ?? 0, time));
    if (c.kind === "reply") roots.add(id);
    if (now - time <= 300_000) counts.set(c.authorUuid, (counts.get(c.authorUuid) ?? 0) + 1);
    for (const parent of c.context ?? []) {
      if (!records.has(parent.uuid) && (parent.uuid === id || parent.threadUuid === id)) records.set(parent.uuid, parent);
    }
  }
  // The live copy wins if the same comment also arrived as context.
  for (const c of comments) records.set(c.uuid, c);

  const grouped = new Map<string, Thread>();
  const standalone: Post[] = [];
  for (const c of records.values()) {
    const count = counts.get(c.authorUuid) ?? 0;
    const entry = post(c, count >= 3 ? count : undefined);
    // Two identical roots with independent conversations must stay separate.
    if (c.kind === "comment" && !roots.has(c.uuid) && !c.replies) {
      standalone.push(entry);
      continue;
    }
    const id = c.kind === "reply" ? c.threadUuid : c.uuid;
    const thread: Thread = grouped.get(id) ?? { id, replies: [], at: active.get(id) ?? 0 };
    if (c.kind === "reply") thread.replies.push(entry);
    else thread.root = entry;
    grouped.set(id, thread);
  }
  for (const thread of grouped.values()) thread.replies.sort(chronological);
  for (const root of collapseEchoes(standalone)) {
    grouped.set(root.uuid, { id: root.uuid, root, replies: [], at: root.bumpAt });
  }
  return [...grouped.values()].sort((a, b) => b.at - a.at);
}

export function mergeReplies(thread: Thread, archive: WireRecord[]) {
  const byId = new Map<string, Post>();
  for (const reply of archive) {
    if (reply.kind === "reply" && reply.threadUuid === thread.id) byId.set(reply.uuid, post(reply));
  }
  for (const live of thread.replies) byId.set(live.uuid, live);
  return [...byId.values()].sort(chronological);
}

export function matchesFilter(c: WireRecord & { echoes?: Post["echoes"] }, filter: string | null, re: RegExp | null) {
  if (!filter) return true;
  if (!re) return c.body.includes(filter); // Emoji filters match a literal grapheme.
  return re.test(c.body) || re.test(c.author) || !!(c.replyingTo && re.test(c.replyingTo))
    || !!c.echoes?.some(e => re.test(e.author));
}

export function threadMatches(thread: Thread, filter: string | null, re: RegExp | null) {
  return !filter || !!(thread.root && matchesFilter(thread.root, filter, re))
    || thread.replies.some(c => matchesFilter(c, filter, re));
}

// A greeting or a reaction can trend without being a useful destination.
const chat = new Set(("all best brilliant day evening enough everyone family feel great guys hello hi hope " +
  "live lol looking lovely mentioned missed morning news night please right send show start thanks today tonight " +
  "watch watching wish wishes work year yes yesterday yoursay").split(" "));

export function usefulTopic(label: string) {
  const words = label.toLowerCase().split(/\s+/);
  if (label.toLowerCase() === "gb news") return false;
  if (words.length === 1 && !canStandAlone(normalize(label))) return false;
  return !chat.has(words[0]!) && !/^(rid of|good (morning|evening|night))\b/i.test(label);
}

/** Known entities need not be trending to explain a particular conversation.
 * For other phrases require independent voices in the trends or topic map. */
export function topicIndex(trends: Trend[], graph: TopicGraph, threads: Thread[]) {
  const labels = new Map<string, string>();
  for (const thread of threads) {
    for (const c of messages(thread)) {
      const tokens = stripNonProse(c.body).match(TOPIC_TOKEN) ?? [];
      for (let i = 0; i < tokens.length; i++) {
        const hit = matchEntityAt(tokens, i);
        if (!hit || !usefulTopic(hit.canonical)) continue;
        labels.set(hit.canonical.toLowerCase(), hit.canonical);
        i += hit.length - 1;
      }
    }
  }
  for (const t of trends) if (!t.weak) labels.set(t.word.toLowerCase(), t.word);
  for (const n of graph.nodes) if (n.voices > 1) labels.set(n.id.toLowerCase(), n.label);
  return [...labels].filter(([, label]) => usefulTopic(label)).map(([id, label]) => {
    const pattern = trends.find(t => t.word.toLowerCase() === label.toLowerCase())?.pattern ?? entityPattern(label);
    return { id, label, pattern, re: termRegex(label, pattern) };
  }).sort((a, b) => Number(!!b.pattern) - Number(!!a.pattern) || b.label.length - a.label.length);
}

const messages = (thread: Thread) => thread.root ? [thread.root, ...thread.replies] : thread.replies;

export function threadTopics(thread: Thread, topics: ReturnType<typeof topicIndex>) {
  const posts = messages(thread);
  const result: typeof topics = [];
  const support = new Map<string, number>();
  for (const topic of topics) {
    if (result.some(other => other.re.test(topic.label) || topic.re.test(other.label))) continue;
    const mentions = posts.filter(c => topic.re.test(c.body));
    if (!mentions.length) continue;
    // Two people discussing something outweigh a single passing reference.
    // For a tie, prefer the question that started the thread.
    const voices = new Set(mentions.map(c => c.authorUuid)).size;
    support.set(topic.id, voices + (mentions[0] === thread.root ? 0.5 : 0));
    result.push(topic);
  }
  return result.sort((a, b) => support.get(b.id)! - support.get(a.id)!);
}

/** Prefer phrases found together in the conversations being read. A learned
 * link can also suggest a topic, but only if there are posts to show now. */
export function relatedTopics(
  selected: string, threads: Thread[], matches: Thread[], topics: ReturnType<typeof topicIndex>, graph: TopicGraph,
) {
  const key = selected.toLowerCase();
  const current = topics.find(t => t.label.toLowerCase() === key || t.id === key);
  const links = new Map<string, number>();
  for (const { source, target, weight } of graph.links) {
    if (source === current?.id) links.set(target, weight);
    if (target === current?.id) links.set(source, weight);
  }
  const together = new Map<string, number>();
  for (const thread of matches) {
    for (const { id, re } of threadTopics(thread, topics)) {
      const samePost = messages(thread).some(c =>
        (current ? current.re.test(c.body) : c.body.toLowerCase().includes(key)) && re.test(c.body));
      together.set(id, (together.get(id) ?? 0) + (samePost ? 3 : 1));
    }
  }
  return topics.filter(t => {
    if (t === current || t.re.test(selected) || current?.re.test(t.label)) return false;
    return together.has(t.id) || (links.has(t.id) && threads.some(thread => messages(thread).some(c => t.re.test(c.body))));
  }).sort((a, b) => (together.get(b.id) ?? 0) - (together.get(a.id) ?? 0)
    || (links.get(b.id) ?? 0) - (links.get(a.id) ?? 0)).slice(0, 3);
}
