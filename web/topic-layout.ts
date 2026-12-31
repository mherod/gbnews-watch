import type { TopicGraph } from "../src/graph";

/** Percentages of the plot. Reserve room for the largest disc and the caption
 * even when a topic starts small. Adjacent rows have staggered centres. */
export interface Seat {
  x: number;
  y: number;
  width: number;
}

function row(y: number, ...centres: number[]): Seat[] {
  return centres.map((x, i) => {
    const left = centres[i - 1] ?? -x;
    const right = centres[i + 1] ?? 200 - x;
    return { x, y: y + (i % 2 ? 2 : -1), width: Math.min(x - left, right - x) };
  });
}

const small = [...row(15, 26, 74), ...row(46, 16, 50, 84), ...row(78, 28, 72)];
const medium = [
  ...row(12, 18, 53, 85), ...row(37, 15, 48, 82),
  ...row(62, 29, 71), ...row(85, 16, 52, 84),
];
const large = [
  ...row(12, 13, 37, 62, 87), ...row(37, 20, 50, 80),
  ...row(61, 12, 36, 63, 88), ...row(85, 18, 52, 82),
];

export function seatsFor(width: number) {
  return width < 360 ? small : width < 480 ? medium : large;
}

/**
 * Keep each surviving topic where the reader last saw it. Only new topics
 * choose a seat. Place the strongest one centrally, favour nearby seats for
 * connected topics, and give unrelated topics some space.
 */
export function placeTopics(graph: TopicGraph, seats: Seat[], previous: ReadonlyMap<string, Seat>) {
  const nodes = graph.nodes.slice(0, seats.length);
  const placed = new Map<string, Seat>();
  const free = new Set(seats);
  for (const { id } of nodes) {
    const last = previous.get(id);
    if (last && free.delete(last)) placed.set(id, last);
  }
  for (const { id } of nodes) {
    if (placed.has(id)) continue;
    const neighbours = new Map<Seat, number>();
    for (const { source, target, weight } of graph.links) {
      if (source !== id && target !== id) continue;
      const other = placed.get(source === id ? target : source);
      if (other) neighbours.set(other, weight);
    }
    let best: Seat | undefined;
    let least = Infinity;
    for (const seat of free) {
      let cost = Math.hypot(seat.x - 50, seat.y - 45);
      let nearest = 100;
      for (const other of placed.values()) {
        const distance = Math.hypot(seat.x - other.x, seat.y - other.y);
        nearest = Math.min(nearest, distance);
        cost += distance * (neighbours.get(other) ?? 0);
      }
      if (!neighbours.size) cost -= 1.5 * nearest;
      if (cost < least) {
        best = seat;
        least = cost;
      }
    }
    if (best) {
      placed.set(id, best);
      free.delete(best);
    }
  }
  return placed;
}
