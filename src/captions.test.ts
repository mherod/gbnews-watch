import { expect, test } from "bun:test";
import { followCaptions, parseCues, parsePlaylist, readSharedCaptions, shareCaptions } from "./captions";
import type { RoomStore } from "./room-store";

const START = Date.parse("2027-01-01T16:46:39.618Z");

/** A playlist as YouTube writes it: only the first segment carries a date. */
const playlist = (from: number, count: number) => [
  "#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:5",
  `#EXT-X-PROGRAM-DATE-TIME:${new Date(START + from * 5000).toISOString()}`,
  ...Array.from({ length: count }, (_, i) => `#EXTINF:5.0,\nsegment-${from + i}`),
].join("\n");

const vtt = (...cues: [number, number, string][]) => ["WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00.000,MPEGTS:1692115408\nKind: captions",
  ...cues.map(([from, to, text]) => `00:00:0${from}.000 --> 00:00:0${to}.000\n${text}`)].join("\n\n") + "\n\n\n";

/** Collect lines until the reader has produced enough, then stop it. */
async function read(count: number, options: Parameters<typeof followCaptions>[0]) {
  const stop = new AbortController();
  const lines = [];
  for await (const line of followCaptions({ pollMs: 1, ...options, signal: stop.signal })) {
    lines.push(line);
    if (lines.length === count) stop.abort();
  }
  return lines;
}

test("segments follow on from the one dated entry", () => {
  expect(parsePlaylist(playlist(0, 2))).toEqual([
    { url: "segment-0", start: START, end: START + 5000 },
    { url: "segment-1", start: START + 5000, end: START + 10_000 },
  ]);
  expect(parsePlaylist("#EXTM3U\n#EXTINF:5.0,\nundated")).toEqual([]);
});

test("cues join their display rows, decode entities and use broadcast time", () => {
  expect(parseCues(vtt([0, 2, "&gt;&gt; Marks &amp; <c>Spencer</c>\nsays hello"], [2, 5, " "]), START)).toEqual([
    { start: START, end: START + 2000, text: ">> Marks & Spencer says hello" },
  ]);
});

test("a cue split across segments appears once, but words said again are kept", async () => {
  const segments: Record<string, string> = {
    "segment-0": vtt([0, 3, "may give you that rejoining the"], [3, 5, "something I can handle"]),
    "segment-1": vtt([0, 1, "something I can handle"], [1, 3, "Hear, hear"]),
    "segment-2": vtt([0, 2, "Hear, hear"]),
  };
  const lines = await read(4, {
    find: async () => "playlist",
    load: async url => url === "playlist" ? playlist(0, 3) : segments[url]!,
  });
  expect(lines.map(l => l.text)).toEqual([
    "may give you that rejoining the", "something I can handle", "Hear, hear", "Hear, hear",
  ]);
  expect(lines[1]!.at).toBe(new Date(START + 3000).toISOString());
});

test("a playlist clock that drifts between refreshes neither repeats nor skips", async () => {
  let refreshes = 0;
  const lines = await read(3, {
    find: async () => "playlist",
    load: async url => {
      if (url !== "playlist") {
        return url === "segment-0" ? vtt([0, 3, "first"], [3, 5, "split"])
          : url === "segment-1" ? vtt([0, 1, "split"], [1, 5, "second"]) : vtt([0, 2, "third"]);
      }
      // Each refresh moves the window on and reports times 300ms later.
      const drift = refreshes++ * 300;
      const at = new Date(START + drift).toISOString();
      return playlist(0, Math.min(refreshes, 3)).replace(/TIME:.*/, `TIME:${at}`);
    },
  });
  expect(lines.map(l => l.text)).toEqual(["first", "split", "second"]);
});

test("an expired playlist is looked up again without repeating or losing lines", async () => {
  let lookups = 0, loads = 0;
  const lines = await read(3, {
    find: async () => {
      // The first lookup after the expiry fails too.
      if (++lookups === 2) throw new Error("not a bot?");
      return `playlist-${lookups}`;
    },
    load: async url => {
      if (url === "playlist-1") {
        if (loads++ > 0) throw new Error("403");
        return playlist(0, 2);
      }
      return url.startsWith("playlist") ? playlist(1, 2) : vtt([0, 2, `line ${url.at(-1)}`]);
    },
  });
  expect(lines.map(l => l.text)).toEqual(["line 0", "line 1", "line 2"]);
  expect(lookups).toBe(3);
});

test("a stream that stops producing segments is looked up again", async () => {
  let lookups = 0;
  const lines = await read(2, {
    stallMs: 20,
    find: async () => `playlist-${lookups++}`,
    load: async url => url.startsWith("playlist") ? playlist(Number(url.at(-1)), 1) : vtt([0, 2, url]),
  });
  expect(lines.map(l => l.text)).toEqual(["segment-0", "segment-1"]);
  expect(lookups).toBe(2);
});

test("one server shares its lines and another reads each of them once", async () => {
  let stored: string | null = null, saves = 0, expires = 0, offline = true;
  const store: RoomStore = {
    name: "stub",
    load: async () => {
      // The first read fails. Later lines must still get through.
      if (offline) { offline = false; throw new Error("timeout"); }
      return stored;
    },
    save: async (snapshot, opts) => { stored = snapshot; saves++; expires = opts!.expireAtMs!; },
  };
  const line = (i: number) => ({ at: new Date(START + i * 1000).toISOString(), text: `line ${i}` });
  const segment = Promise.withResolvers<void>();
  async function* spoken() {
    yield line(0);
    yield line(1);
    await segment.promise;
    yield line(2);
  }

  const passed: string[] = [];
  const sharing = (async () => { for await (const l of shareCaptions(spoken(), store, 1)) passed.push(l.text); })();
  const stop = new AbortController();
  const received: string[] = [];
  for await (const l of readSharedCaptions(store, { signal: stop.signal, pollMs: 2 })) {
    received.push(l.text);
    if (received.length === 2) {
      expect(saves).toBe(1); // both lines of the segment in one write
      segment.resolve();
    }
    if (received.length === 3) stop.abort();
  }
  await sharing;
  expect(received).toEqual(["line 0", "line 1", "line 2"]);
  expect(passed).toEqual(received);
  expect(expires).toBeGreaterThan(Date.now());
});

test("stopping during a lookup ends quietly", async () => {
  const stop = new AbortController();
  const reader = followCaptions({
    signal: stop.signal,
    find: signal => new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason))),
  });
  const next = reader.next();
  stop.abort();
  expect(await next).toEqual({ value: undefined, done: true });
});
