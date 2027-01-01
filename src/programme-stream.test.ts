import { expect, test } from "bun:test";
import { createProgrammeStream, liveVideoIds, programmeVideo } from "./programme-stream";

const start = Date.parse("2027-01-01T21:00:00Z");
const hour = 3_600_000;
const slot = { title: "Evening Debate Tonight", start: new Date(start), end: new Date(start + hour) };
const continuousId = "Station_001";
const id = "LiveTalk_01";
const source = { videoId: id, startedAt: start - 10_000, programmeStart: start };
const script = (key: string, data: unknown) => `<script>var ${key} = ${JSON.stringify(data)};</script>`;
function entry(contentId: string, live = true) {
  const badgeStyle = "THUMBNAIL_OVERLAY_BADGE_STYLE_" + (live ? "LIVE" : "DEFAULT");
  const badges = [{ thumbnailBadgeViewModel: { badgeStyle } }];
  const overlays = [{ thumbnailBottomOverlayViewModel: { badges } }];
  const lockupViewModel = { contentId, contentImage: { thumbnailViewModel: { overlays } } };
  return { richItemRenderer: { content: { lockupViewModel } } };
}
const contents = [entry(continuousId), entry("NotLive_001", false), entry("bad"), entry(id), entry(id)];
const tabs = [{ tabRenderer: { content: { richGridRenderer: { contents } } } }];
const listing = script("ytInitialData", { contents: { twoColumnBrowseResultsRenderer: { tabs } } });
function watch({
  channelId = "UC0vn8ISa4LKMunLbzaXLnOQ", videoId = id, title = "Evening Debate | Friday",
  isLiveDvrEnabled = true, isLiveNow = true, playableInEmbed = true, status = "OK", zero = source.startedAt,
} = {}) {
  const liveBroadcastDetails = { startTimestamp: new Date(zero).toISOString(), isLiveNow };
  return script("ytInitialPlayerResponse", {
    videoDetails: { channelId, videoId, title, isLiveDvrEnabled },
    playabilityStatus: { playableInEmbed, status },
    microformat: { playerMicroformatRenderer: { liveBroadcastDetails } },
  });
}

test("the channel listing yields distinct live broadcasts, never recorded videos", () => {
  expect(liveVideoIds(listing)).toEqual([continuousId, id]);
  expect(liveVideoIds("<script>var ytInitialData = {bad};</script>")).toEqual([]);
  expect(liveVideoIds("no listing")).toEqual([]);
});

test("only the official, live, rewindable and embeddable edition belongs to this slot", () => {
  const now = start + 60_000;
  expect(programmeVideo(watch(), id, slot, now)).toEqual(source);
  for (const change of [
    { channelId: "unrelated" }, { videoId: continuousId }, { title: "News Tonight | Evening Debate" },
    { isLiveDvrEnabled: false }, { isLiveNow: false }, { playableInEmbed: false }, { status: "UNPLAYABLE" },
    { zero: start - hour }, { zero: now + 1000 },
  ]) expect(programmeVideo(watch(change), id, slot, now)).toBeNull();
  expect(programmeVideo(watch(), id, slot, +slot.end)).toBeNull();
});

test("simultaneous listeners share discovery and publish only the clock and ID until handover", async () => {
  const reads: string[] = [], writes: unknown[] = [];
  const get = createProgrammeStream({
    continuousId, now: () => start,
    load: async url => { reads.push(url); return url.endsWith("/streams") ? listing : watch(); },
    store: { name: "stub", load: async () => null, save: async (json, opts) => { writes.push([JSON.parse(json), opts]); } },
  });
  expect(await Promise.all([get(slot), get(slot)])).toEqual([source, source]);
  expect(await get(slot)).toEqual(source);
  expect(reads).toHaveLength(2);
  expect(reads[1]).toEndWith(`watch?v=${id}`);
  expect(writes).toEqual([[source, { expireAtMs: +slot.end }]]);
});

test("a stream opening 12 seconds late is found on the next check, without polling on every request", async () => {
  let time = start, checks = 0;
  const get = createProgrammeStream({
    continuousId, now: () => time, load: async url => {
      if (!url.endsWith("/streams")) return watch({ zero: start + 12_000 });
      checks++;
      return time < start + 12_000 ? "" : listing;
    },
  });
  expect(await get(slot)).toBeNull();
  time += 5000;
  expect(await get(slot)).toBeNull();
  expect(checks).toBe(1);
  time += 10_000;
  expect(await get(slot)).toEqual({ ...source, startedAt: start + 12_000 });
  expect(checks).toBe(2);
});

test("the relay reader retries missing or stale metadata without scraping or writing", async () => {
  let time = start, accesses = 0;
  let snapshot = JSON.stringify({ ...source, programmeStart: start - hour });
  const get = createProgrammeStream({
    continuousId, readOnly: true, now: () => time, load: async () => { accesses++; return listing; },
    store: { name: "stub", load: async () => snapshot, save: async () => { accesses++; } },
  });
  expect(await get(slot)).toBeNull();
  time += 15_000;
  snapshot = JSON.stringify({ ...source, videoId: "../untrusted" });
  expect(await get(slot)).toBeNull();
  time += 15_000;
  snapshot = JSON.stringify(source);
  expect(await get(slot)).toEqual(source);
  expect(accesses).toBe(0);
});

test("an outstanding response from a previous edition cannot select the wrong stream", async () => {
  let time = start;
  const pending = Promise.withResolvers<string>();
  const next = { ...slot, start: slot.end, end: new Date(start + 2 * hour) };
  const get = createProgrammeStream({
    continuousId, now: () => time, readOnly: true,
    store: { name: "stub", load: () => time === start ? pending.promise : Promise.resolve(JSON.stringify({
      ...source, programmeStart: time, startedAt: time,
    })), save: async () => {} },
  });
  const old = get(slot);
  time += hour;
  const current = await get(next);
  expect(current?.programmeStart).toBe(time);
  pending.resolve(JSON.stringify(source));
  expect(await old).toBeNull();
  expect(await get(next)).toEqual(current);
});
