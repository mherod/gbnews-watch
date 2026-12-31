import { expect, test } from "bun:test";
import type { TopicGraph } from "../src/graph";
import { placeTopics, seatsFor } from "./topic-layout";

function topics(count: number): TopicGraph {
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: String(i), label: "A long topic name " + i, mentions: count - i,
    voices: i + 1, sentiment: null, weak: false,
  }));
  return { nodes, links: [{ source: "0", target: "1", weight: 4 }] };
}

for (const width of [290, 400, 560]) {
  test(`topics retain their positions through re-ranking and replacement at ${width}px`, () => {
    const seats = seatsFor(width);
    const graph = topics(seats.length);
    const first = placeTopics(graph, seats, new Map());
    graph.nodes.reverse();
    graph.nodes[0]!.id = "new";
    graph.links[0]!.weight = 0.1;
    graph.nodes[1]!.mentions += 10;
    const next = placeTopics(graph, seatsFor(width + 1), first);
    expect(new Set(next.values()).size).toBe(seats.length);
    expect(next.get("new")).toBe(first.get(String(seats.length - 1)));
    for (const { id } of graph.nodes.slice(1)) expect(next.get(id)).toBe(first.get(id));
  });
}

test("a narrower plot assigns distinct seats to the leading topics only", () => {
  const graph = topics(14);
  const wide = placeTopics(graph, seatsFor(600), new Map());
  const small = seatsFor(320);
  const narrow = placeTopics(graph, small, wide);
  expect([...narrow.keys()]).toEqual(graph.nodes.slice(0, small.length).map(n => n.id));
  expect(new Set(narrow.values())).toEqual(new Set(small));
  expect(placeTopics(topics(0), small, narrow).size).toBe(0);
});
