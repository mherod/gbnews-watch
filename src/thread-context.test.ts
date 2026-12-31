import { expect, test } from "bun:test";
import { ThreadContext } from "./thread-context";
import type { VfComment } from "./viafoura";

function record(id: string, thread = "container", parent = thread): VfComment {
  return {
    content_uuid: id, thread_uuid: thread, parent_uuid: parent,
    content_container_uuid: "container", section_uuid: "section", state: "visible",
  } as VfComment;
}

test("an older root and direct parent travel as context, with no repeated lookups", async () => {
  const root = record("root");
  const parent = record("parent", "root");
  const child = record("child", "root", "parent");
  const sibling = record("sibling", "root", "parent");
  const calls: string[][] = [];
  const context = new ThreadContext(async ids => { calls.push(ids); return [parent, root]; });
  await context.prepare([child, sibling], [child, sibling]);
  expect(calls).toEqual([["root", "parent"]]);
  expect(context.forReply(child)).toEqual([root, parent]);
  await context.prepare([sibling], [sibling]);
  expect(calls).toHaveLength(1);
  expect(context.forReply(parent)).toEqual([root]);
  expect(context.forReply(root)).toEqual([]);
});

test("the poller's own backfill supplies context and a moderation update removes it", async () => {
  const root = record("root");
  const reply = record("child", "root");
  let fetched = 0;
  const context = new ThreadContext(async () => { fetched++; return []; });
  await context.prepare([reply, root], [reply]);
  expect(context.forReply(reply)).toEqual([root]);
  expect(fetched).toBe(0);
  await context.prepare([{ ...root, state: "hidden" }], []);
  expect(context.forReply(reply)).toEqual([]);
});

test("missing, unrelated and non-public comments never stand in for the requested parent", async () => {
  const reply = record("child", "root", "parent");
  for (const lookup of [
    async () => { throw new Error("offline"); },
    async () => [record("parent", "elsewhere"), record("random"), { ...record("root"), state: "banned" }],
    async () => [{ ...record("root"), section_uuid: "another" }],
  ]) {
    const context = new ThreadContext(lookup);
    await context.prepare([reply], [reply]);
    expect(context.forReply(reply)).toEqual([]);
  }
});

test("the context cache and each request are bounded", async () => {
  const calls: number[] = [];
  const context = new ThreadContext(async ids => { calls.push(ids.length); return ids.map(id => record(id)); }, 60);
  const replies = Array.from({ length: 61 }, (_, i) => record("reply" + i, "root" + i));
  await context.prepare(replies, replies);
  expect(calls).toEqual([30, 30, 1]);
  expect(context.forReply(replies[0]!)).toHaveLength(0);
  expect(context.forReply(replies.at(-1)!)).toHaveLength(1);
});
