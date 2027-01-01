import { expect, test } from "bun:test";
import { createCaptionHistory } from "./caption-history";
import type { RoomStore } from "./room-store";
import type { Programme } from "./schedule";
import { mergeCaptionHistory, type CaptionLine } from "./wire";

const start = Date.parse("2026-12-31T23:00:00Z");
const end = start + 3 * 3600_000;
const cue = (time: number, text: string): CaptionLine => ({ at: new Date(time).toISOString(), text });
const slot = (from: number, until: number): Programme => ({
  title: "Live", date: new Date(from).toISOString().slice(0, 10), type: "Live", presenters: [], description: "",
  start: new Date(from), end: new Date(until), image: null, showSectionId: null, presenterSectionIds: [],
});
const schedule = async () => [slot(start, end), slot(end, end + 3600_000)];

test("small playlist clock drift on restart does not duplicate lines or erase a later repetition", () => {
  const first = cue(start, "Breaking news");
  const later = cue(start + 10_000, "Breaking news");
  expect(mergeCaptionHistory([first], [cue(start + 67, first.text), later], end - 1, { start, end }))
    .toEqual([first, later]);
});

test("broadcast bounds include the first cue, cross midnight and exclude the next show and future speech", () => {
  const lines = Array.from({ length: 3000 }, (_, i) => cue(start + i * 3000, "Line " + i));
  const corrected = cue(start, "First words");
  const history = [cue(start - 1, "Previous show"), ...lines, cue(end - 1, "Closing"), cue(end, "Next show")];
  expect(mergeCaptionHistory(history, [corrected], end - 2, { start, end })).toEqual([corrected, ...lines.slice(1)]);
  expect(mergeCaptionHistory(history, [], end, { start, end }).at(-1)).toEqual(cue(end - 1, "Closing"));
});

test("the source saves without a viewer, a cold reader merges the live tail and never writes back", async () => {
  let time = end - 180_000;
  const now = () => time;
  const snapshots = new Map<number, string>();
  const expires: number[] = [];
  const saved = Promise.withResolvers<void>();
  const storeFor = (key: number): RoomStore => ({
    name: "memory", load: async () => snapshots.get(key) ?? null,
    save: async (data, opts) => {
      snapshots.set(key, data);
      expires.push(opts!.expireAtMs!);
      saved.resolve();
    },
  });
  const producer = createCaptionHistory({ now, schedule, storeFor });
  const first = cue(start, "Opening");
  const last = cue(time, "Current");
  producer.record(first);
  producer.record(last);
  await saved.promise;
  expect(expires).toEqual([end]);
  const reader = createCaptionHistory({ now, schedule, storeFor, readOnly: true });
  const live = cue(time, "Corrected");
  expect(await reader.read([live])).toEqual({ programmeStart: start, captions: [first, live] });
  time += 65_000;
  const later = cue(time, "Later");
  producer.record(later);
  await producer.read();
  expect((await reader.read()).captions).toEqual([first, last, later]);
  expect(expires).toEqual([end, end]);
  time = end;
  expect(await reader.read([last])).toEqual({ programmeStart: end, captions: [] });
  const next = cue(end, "New programme, same title");
  producer.record(next);
  expect((await producer.read()).captions).toEqual([next]);
  expect(expires.at(-1)).toBe(end + 3600_000);
  expect([...snapshots.keys()]).toEqual([start, end]);
});

test("a restart bridges the last checkpoint with the shared relay and deduplicates the replay", async () => {
  const opening = cue(start, "Opening");
  const midway = cue(end - 55_000, "Between saves");
  const replay = cue(end - 20_000, "Still on the playlist");
  let data = JSON.stringify([opening]);
  const history = createCaptionHistory({
    schedule, now: () => end - 1,
    relay: {
      name: "live", load: async () => JSON.stringify([midway, replay]),
      save: async () => { throw new Error("the archive may not write to the relay"); },
    },
    storeFor: () => ({ name: "memory", load: async () => data, save: async value => { data = value; } }),
  });
  history.record(replay);
  expect((await history.read()).captions).toEqual([opening, midway, replay]);
  expect(JSON.parse(data)).toEqual([opening, midway, replay]);
});

test("a single restore spanning a handover cannot drop the new opening or publish the old show", async () => {
  let time = end - 1;
  const loading = Promise.withResolvers<string>();
  const started = Promise.withResolvers<void>();
  const history = createCaptionHistory({
    schedule, now: () => time,
    storeFor: key => ({
      name: "delayed",
      async load() {
        if (key !== start) return null;
        started.resolve();
        return loading.promise;
      },
      async save() {},
    }),
  });
  const read = history.read();
  await started.promise;
  time = end;
  const first = cue(end, "New opening");
  history.record(first);
  loading.resolve(JSON.stringify([cue(start, "Previous")]));
  expect(await read).toEqual({ programmeStart: end, captions: [first] });
});

test("a failed restore cannot overwrite the opening and live cues survive the retry", async () => {
  let time = end - 180_000;
  const first = cue(start, "Opening");
  const recent = cue(time, "Now");
  let tries = 0;
  const saved: string[] = [];
  const history = createCaptionHistory({
    schedule, now: () => time,
    storeFor: () => ({
      name: "flaky",
      async load() {
        if (!tries++) throw new Error("offline");
        return JSON.stringify([first]);
      },
      async save(data) { saved.push(data); },
    }),
  });
  history.record(recent);
  expect(await history.read()).toMatchObject({ captions: [recent], retry: true });
  expect(saved).toHaveLength(0);
  time += 60_000;
  expect(await history.read()).toEqual({ programmeStart: start, captions: [first, recent] });
  expect(saved.map(data => JSON.parse(data))).toEqual([[first, recent]]);
});

test("missing listings keep only a bounded fallback and never write an unscoped snapshot", async () => {
  const time = end - 1;
  const history = createCaptionHistory({
    schedule: async () => [], now: () => time,
    storeFor: () => { throw new Error("no key for an unknown programme"); },
  });
  history.record(cue(start, "Unknown show"));
  history.record(cue(time, "Just said"));
  expect(await history.read()).toEqual({ programmeStart: null, captions: [cue(time, "Just said")] });
});
