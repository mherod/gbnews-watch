/**
 * Turns the live comment stream into a graph of what the room is arguing about:
 * topics as nodes, and an edge wherever two topics are raised in the *same*
 * comment. That co-mention is the interesting bit — it's what separates a list
 * of words from a picture of the argument ("migrants" and "Labour" being said
 * in one breath, over and over, is a story a bar chart can't tell).
 *
 * Pure and DOM-free so it can be tested independently of the topic map.
 */

import { scoreText } from "./sentiment";
import { termRegex, type Trend } from "./trending";

export interface TopicNode {
  id: string;
  label: string;
  /** Distinct people using the topic — drives node size. */
  voices: number;
  /** The room stopped saving additional names at this lower bound. */
  voicesCapped?: boolean;
  /** Comments mentioning it in the window. */
  mentions: number;
  /** Mean sentiment of the comments mentioning it, or null when none scored. */
  sentiment: number | null;
  /** Single-voice filler, drawn faint. */
  weak: boolean;
  /**
   * Broadcasts this topic was argued under, strongest first, each with its
   * share of the topic's attributed weight. Only the long-lived memory graph
   * knows this; the amnesiac per-window graph leaves it unset.
   */
  onAir?: { title: string; share: number }[];
}

export interface TopicLink {
  source: string;
  target: string;
  /** Comments that mention both topics. */
  weight: number;
}

export interface TopicGraph {
  nodes: TopicNode[];
  links: TopicLink[];
}

export interface GraphInput {
  body: string;
  postedAt: string;
  author?: string;
}

/**
 * Builds the co-mention graph for `trends` over the comments inside `windowMs`.
 * Sentiment per topic is the mean of the scored comments that mention it, so a
 * topic can be coloured by the heat it attracts rather than by its own words.
 */
export function buildTopicGraph(
  comments: readonly GraphInput[],
  trends: readonly Trend[],
  now: number,
  opts: { windowMs?: number } = {},
): TopicGraph {
  const windowMs = opts.windowMs ?? 300_000;
  if (trends.length === 0) return { nodes: [], links: [] };

  const matchers = trends.map((t) => ({ trend: t, re: termRegex(t.word, t.pattern) }));
  const voices = new Map<string, Set<string>>();
  const mentions = new Map<string, number>();
  const sentSum = new Map<string, number>();
  const sentCount = new Map<string, number>();
  const pairs = new Map<string, number>();

  for (const c of comments) {
    const age = now - new Date(c.postedAt).getTime();
    if (age < 0 || age > windowMs) continue;

    const hits: string[] = [];
    for (const { trend, re } of matchers) if (re.test(c.body)) hits.push(trend.word);
    if (hits.length === 0) continue;

    const mood = scoreText(c.body);
    for (const id of hits) {
      mentions.set(id, (mentions.get(id) ?? 0) + 1);
      let set = voices.get(id);
      if (!set) voices.set(id, (set = new Set()));
      set.add(c.author ?? "");
      if (mood !== null) {
        sentSum.set(id, (sentSum.get(id) ?? 0) + mood);
        sentCount.set(id, (sentCount.get(id) ?? 0) + 1);
      }
    }

    // Every unordered pair raised together in this comment.
    for (let i = 0; i < hits.length; i++) {
      for (let j = i + 1; j < hits.length; j++) {
        const [a, b] = [hits[i]!, hits[j]!].sort();
        const key = `${a}\t${b}`;
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
      }
    }
  }

  const nodes: TopicNode[] = trends
    .filter((t) => (mentions.get(t.word) ?? 0) > 0)
    .map((t) => {
      const n = sentCount.get(t.word) ?? 0;
      return {
        id: t.word,
        label: t.word,
        voices: voices.get(t.word)?.size ?? 0,
        mentions: mentions.get(t.word) ?? 0,
        sentiment: n > 0 ? (sentSum.get(t.word) ?? 0) / n : null,
        weak: !!t.weak,
      };
    });

  const present = new Set(nodes.map((n) => n.id));
  const links: TopicLink[] = [...pairs.entries()]
    .map(([key, weight]) => {
      const [source, target] = key.split("\t") as [string, string];
      return { source, target, weight };
    })
    .filter((l) => present.has(l.source) && present.has(l.target))
    .sort((a, b) => b.weight - a.weight);

  return { nodes, links };
}
