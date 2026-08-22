import { test, expect } from "bun:test";

import { collapseEchoes, echoKey, MIN_ECHO_LENGTH } from "./echoes";

const LONG = "Wonder what the staff turnover will be like can't be worse than in the USA surely";

function item(over: Partial<{ uuid: string; author: string; body: string; kind: string; timeMs: number }>) {
  return { uuid: "u1", author: "A", body: LONG, kind: "comment", timeMs: 1000, ...over };
}

test("identical long messages from two accounts collapse onto the earliest poster", () => {
  const newerDup = item({ uuid: "b", author: "Danielle Torres", timeMs: 2000 });
  const original = item({ uuid: "a", author: "Martin Young", timeMs: 1000 });
  const out = collapseEchoes([newerDup, original]);
  expect(out).toHaveLength(1);
  expect(out[0]!.uuid).toBe("a");
  expect(out[0]!.author).toBe("Martin Young");
  expect(out[0]!.echoes).toEqual([{ uuid: "b", author: "Danielle Torres", timeMs: 2000 }]);
  expect(out[0]!.bumpAt).toBe(2000);
});

test("three posters: two echoes, newest first", () => {
  const out = collapseEchoes([
    item({ uuid: "c", author: "C", timeMs: 3000 }),
    item({ uuid: "b", author: "B", timeMs: 2000 }),
    item({ uuid: "a", author: "A", timeMs: 1000 }),
  ]);
  expect(out).toHaveLength(1);
  expect(out[0]!.echoes!.map((e) => e.author)).toEqual(["C", "B"]);
});

test("short messages never collapse", () => {
  const body = "Good evening all";
  expect(echoKey(body).length).toBeLessThan(MIN_ECHO_LENGTH);
  const out = collapseEchoes([
    item({ uuid: "a", body, timeMs: 1000 }),
    item({ uuid: "b", author: "B", body, timeMs: 2000 }),
  ]);
  expect(out).toHaveLength(2);
  expect(out[0]!.echoes).toBeUndefined();
});

test("replies pass through untouched", () => {
  const out = collapseEchoes([
    item({ uuid: "a", kind: "reply", timeMs: 1000 }),
    item({ uuid: "b", author: "B", kind: "reply", timeMs: 2000 }),
  ]);
  expect(out).toHaveLength(2);
});

test("matching is whitespace- and case-insensitive", () => {
  const out = collapseEchoes([
    item({ uuid: "a", body: `  ${LONG.toUpperCase()}  `, timeMs: 2000 }),
    item({ uuid: "b", author: "B", body: LONG, timeMs: 1000 }),
  ]);
  expect(out).toHaveLength(1);
  expect(out[0]!.uuid).toBe("b");
});

test("distinct long messages keep their own cards", () => {
  const out = collapseEchoes([
    item({ uuid: "a", timeMs: 2000 }),
    item({ uuid: "b", author: "B", body: `${LONG} but with a different ending entirely`, timeMs: 1000 }),
  ]);
  expect(out).toHaveLength(2);
});

test("non-duplicated items keep bumpAt equal to their own time", () => {
  const out = collapseEchoes([item({ uuid: "a", timeMs: 1234 })]);
  expect(out[0]!.bumpAt).toBe(1234);
});
