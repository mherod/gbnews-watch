import { expect, test } from "bun:test";
import { entityPattern } from "../src/entities";
import type { TopicGraph } from "../src/graph";
import { termRegex } from "../src/trending";
import type { WireComment } from "../src/wire";
import { groupThreads, mergeReplies, relatedTopics, threadMatches, threadTopics, topicIndex } from "./threads";

const now = Date.parse("2026-12-31T22:00:00Z");
function post(uuid: string, secondsAgo: number, body: string, thread?: string, parent = thread): WireComment {
  return {
    uuid, kind: thread ? "reply" : "comment", threadUuid: thread ?? "room", parentUuid: parent,
    body, author: "Anonymous", authorUuid: "writer-" + uuid, postedAt: new Date(now - secondsAgo * 1000).toISOString(),
    likes: 0, dislikes: 0, replies: 0, isPinned: false, isPicked: false, isTopComment: false, isEdited: false, via: "poll",
  };
}
const empty: TopicGraph = { nodes: [], links: [] };

test("different titles and surname spellings connect the same thread and related topics", () => {
  const threads = groupThreads([
    post("a", 50, "Mr. Trump and Tobias Elwood"),
    post("b", 10, "President Trump and Ellwood", "a"),
    post("c", 5, "Donald Trump Jr."),
    post("d", 4, "A trump card"),
  ], now);
  const topics = topicIndex([], empty, threads);
  const selected = topics.find(t => t.label === "Donald Trump")!;
  const matches = threads.filter(t => threadMatches(t, selected.label, selected.re));
  expect(matches.map(t => t.id)).toEqual(["a"]);
  expect(threadTopics(matches[0]!, topics).map(t => t.label).sort()).toEqual(["Donald Trump", "Tobias Ellwood"]);
  expect(relatedTopics(selected.label, threads, matches, topics, empty).map(t => t.label)).toEqual(["Tobias Ellwood"]);
});

test("order conversations by the newest live post and read replies oldest first", () => {
  const root = post("a", 500, "Original");
  const first = post("b", 35, "First reply", "a");
  const latest = post("c", 2, "Follow-up", "a", "b");
  latest.context = [root, first, post("wrong", 0, "Another thread")];
  const threads = groupThreads([post("d", 10, "Separate"), latest], now);
  expect(threads.map(t => t.id)).toEqual(["a", "d"]);
  const thread = threads[0]!;
  expect(thread.root?.body).toBe("Original");
  expect(thread.replies.map(c => c.uuid)).toEqual(["b", "c"]);
  expect(thread.replies[1]!.parentUuid).toBe("b");
  expect(thread.at).toBe(now - 2000);
  expect(thread.root?.chatty).toBeUndefined();
});

test("a missing original does not hide replies or splice in another conversation", () => {
  const orphan = post("reply", 3, "Visible reply", "removed");
  const [thread] = groupThreads([orphan], now);
  expect(thread?.root).toBeUndefined();
  expect(thread?.id).toBe("removed");
  expect(thread?.replies[0]?.body).toBe("Visible reply");
});

test("live copies win over older context and duplicate pages and never bump the thread twice", () => {
  const live = post("b", 15, "Edited reply", "a");
  live.context = [post("a", 80, "Old original")];
  const [thread] = groupThreads([post("a", 80, "Fresh original"), live], now);
  expect(thread!.root!.body).toBe("Fresh original");
  const earlier = post("first", 50, "Historical", "a");
  const replies = mergeReplies(thread!, [earlier, earlier, post("b", 15, "Stale", "a"), post("other", 0, "Unrelated", "z")]);
  expect(replies.map(c => c.body)).toEqual(["Historical", "Edited reply"]);
  expect(thread!.at).toBe(now - 15_000);
  expect(thread!.replies).toHaveLength(1);
});

test("identical comments can have separate conversations while standalone copies fold", () => {
  const text = "A long repeated message that exceeds the limit for grouping identical posts.";
  const rows = [post("a", 30, text), post("b", 20, text), post("c", 10, text), post("d", 5, text)];
  const grouped = groupThreads([...rows, post("e", 4, "Response", "a"), post("f", 3, "Response", "b")], now);
  expect(grouped.map(t => t.id)).toEqual(["b", "a", "c"]);
  expect(grouped[2]?.root?.echoes?.map(c => c.uuid)).toEqual(["d"]);
});

test("a matching reply retains its parent for emoji, person and programme filters", () => {
  const rows = [post("a", 50, "What do you think?"), post("b", 10, "Christo on NYE 🎉", "a")];
  const [thread] = groupThreads(rows, now);
  const trends = [{ word: "New Year's Eve", pattern: "New Year['’]?s Eve|NYE", recent: 3, prior: 0, score: 10 }];
  const index = topicIndex(trends, empty, [thread!]);
  const tags = threadTopics(thread!, index);
  expect(tags.map(t => t.label).sort()).toEqual(["Cristo Foufas", "New Year's Eve"]);
  for (const tag of tags) expect(threadMatches(thread!, tag.label, tag.re)).toBe(true);
  expect(threadMatches(thread!, "Cristo", termRegex("Cristo", entityPattern("Cristo")))).toBe(true);
  expect(threadMatches(thread!, "🎉", null)).toBe(true);
  expect(threadMatches(thread!, "🎁", null)).toBe(false);
  expect(thread!.root?.uuid).toBe("a");
});

test("replies under either guest spelling share a tag and exclude unrelated lists", () => {
  const threads = groupThreads([
    post("a", 30, "Any thoughts?"), post("b", 20, "I agree with List", "a"),
    post("c", 10, "Liss has a point", "a"), post("d", 5, "Read the waiting list"),
  ], now);
  const index = topicIndex([], empty, threads);
  const guest = index.find(t => t.label === "Jonathan Lis")!;
  expect(threads.filter(t => threadMatches(t, guest.label, guest.re)).map(t => t.id)).toEqual(["a"]);
  expect(threadTopics(threads.find(t => t.id === "a")!, index).map(t => t.label)).toEqual(["Jonathan Lis"]);
});

test("prefer co-mentions to other replies and learned links, excluding topics with no current result", () => {
  const rows = [post("a", 50, "Christo talking about the BBC this morning"),
    post("b", 10, "Scotland is looking great", "a"), post("c", 7, "NHS")];
  const threads = groupThreads(rows, now);
  const graph: TopicGraph = {
    nodes: ["NHS", "UK", "morning", "looking"].map(label => ({
      id: label.toLowerCase(), label, mentions: 5, voices: 4, sentiment: null, weak: false,
    })),
    links: ["uk", "nhs"].map(target => ({ source: "cristo foufas", target, weight: 20 })),
  };
  const topics = topicIndex([], graph, threads);
  const selected = topics.find(t => t.label === "Cristo Foufas")!;
  const matches = threads.filter(t => threadMatches(t, selected.label, selected.re));
  expect(matches).toHaveLength(1);
  expect(relatedTopics(selected.label, threads, matches, topics, graph).map(t => t.label))
    .toEqual(["BBC", "Scotland", "NHS"]);
});

test("thread tags prioritise multiple voices, then the original subject, over a long aside", () => {
  const rows = [
    post("a", 30, "The Sun"),
    post("b", 28, "Buckingham Palace", "a"),
    post("c", 25, "BBC", "a"),
    post("d", 20, "BBC", "a"),
  ];
  const threads = groupThreads(rows, now);
  const index = topicIndex([], empty, threads);
  expect(threadTopics(threads[0]!, index).map(t => t.label)).toEqual(["BBC", "The Sun", "Buckingham Palace"]);
});

test("historical labels and new related topics both need a substantive word", () => {
  const graph: TopicGraph = {
    nodes: ["since", "BY", "big", "Big Ben", "bring", "USE", "used", "far", "far better", "land use"].map(label => ({
      id: label.toLowerCase(), label, voices: 4, mentions: 5, weak: false, sentiment: null,
    })),
    links: [],
  };
  const threads = groupThreads([post("a", 10, "Big Ben since midnight")], now);
  const trends = ["using", "Far", "far right"].map(word => ({ word, recent: 3, prior: 0, score: 1 }));
  expect(topicIndex(trends, graph, threads).map(t => t.label).sort()).toEqual(["Big Ben", "far right", "land use"]);
});
