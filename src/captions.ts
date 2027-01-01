import { decodeEntities } from "./corpus";
import { createProgrammeStream } from "./programme-stream";
import { resolveSnapshotStore, type RoomStore } from "./room-store";
import { sleep } from "./stream";
import type { CaptionLine } from "./wire";

/**
 * Live subtitles for the programme on air.
 *
 * YouTube transcribes GB News' 24/7 stream and publishes the result as a
 * WebVTT playlist beside the video: six 5-second segments, so a reader that
 * falls 30 seconds behind has lost the words in between.
 *
 * The per-show streams on the same channel carry no captions. This one does.
 *
 * YouTube asks cloud servers to prove they are not a bot, and Vercel's are no
 * exception. So a server on an ordinary connection reads the captions and
 * shares them through the snapshot store, and the one on Vercel reads those.
 */
const VIDEO_ID = Bun.env.YOUTUBE_VIDEO_ID || "EDbWwVR7i9Q";

/**
 * The web player streams over a private protocol, so its response never
 * mentions the playlist. Apple's clients play HLS and are given the address.
 * This is the client yt-dlp uses; look there first if the lookup stops working.
 */
const PLAYER_URL = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const CLIENT = {
  clientName: "VISIONOS", clientVersion: "1.02",
  deviceMake: "Apple", deviceModel: "RealityDevice17,1",
  osName: "visionOS", osVersion: "26.5.23O471",
  hl: "en", gl: "GB",
};

const POLL_MS = 2_000;
/** Segments land every 5 seconds, even in silence. A minute without one means the stream moved. */
const STALL_MS = 60_000;
/** An expired address never recovers, so look for a new one after a few failures. */
const MAX_MISSES = 3;
const MAX_RETRY_MS = 5 * 60_000;

const SHARED_KEY = "gbnews-watch:captions:v1";
/** About two minutes of speech, so a reader can miss several polls and lose nothing. */
const SHARED_LINES = 40;
const SHARED_TTL_MS = 10 * 60_000;
const SHARED_POLL_MS = 4_000;
/** A segment holds up to three lines. Wait for them all and save once. */
const SHARE_DELAY_MS = 500;

export interface CaptionSegment {
  url: string;
  /** Broadcast time in epoch milliseconds. */
  start: number;
  end: number;
}

interface Cue {
  start: number;
  end: number;
  text: string;
}

/** Only the first segment is dated. The rest follow on from its duration. */
export function parsePlaylist(playlist: string): CaptionSegment[] {
  const segments: CaptionSegment[] = [];
  let start = NaN;
  let duration = 0;
  for (const line of playlist.split(/\r?\n/)) {
    if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) start = Date.parse(line.slice(line.indexOf(":") + 1));
    else if (line.startsWith("#EXTINF:")) duration = Number.parseFloat(line.slice(8)) * 1000;
    else if (line && !line.startsWith("#")) {
      segments.push({ url: line, start, end: start + duration });
      start += duration;
    }
  }
  return segments.filter(s => Number.isFinite(s.end));
}

const milliseconds = (time: string) => time.split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000;

/** Cue times count from the start of their segment, so shift them to broadcast time. */
export function parseCues(vtt: string, segmentStart: number): Cue[] {
  return vtt.split(/(?:\r?\n){2,}/).flatMap(block => {
    const lines = block.split(/\r?\n/);
    const timing = lines.findIndex(line => line.includes("-->"));
    if (timing < 0) return [];
    const [start, end] = lines[timing]!.split("-->").map(time => segmentStart + milliseconds(time.trim().split(/\s/)[0]!));
    const words = lines.slice(timing + 1).join(" ").replace(/<[^>]*>/g, "");
    const text = decodeEntities(words).replace(/\s+/g, " ").trim();
    return text ? [{ start: start!, end: end!, text }] : [];
  });
}

async function loadText(url: string, signal?: AbortSignal, body?: unknown): Promise<string> {
  const timeout = AbortSignal.timeout(8_000);
  const res = await fetch(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`YouTube responded ${res.status}`);
  return res.text();
}

/** The address is tied to this machine's IP and lasts about six hours. */
async function findPlaylist(signal?: AbortSignal): Promise<string> {
  // The player refuses a caller without the visitor ID that the page hands out.
  const page = await loadText(`https://www.youtube.com/watch?v=${VIDEO_ID}`, signal);
  const visitorData = page.match(/"visitorData":"([^"]+)"/)?.[1];
  const player = JSON.parse(await loadText(PLAYER_URL, signal, {
    videoId: VIDEO_ID, context: { client: { ...CLIENT, visitorData } },
  }));
  const manifest: string | undefined = player.streamingData?.hlsManifestUrl;
  if (!manifest) throw new Error(player.playabilityStatus?.reason ?? "the stream is not live");
  const track = (await loadText(manifest, signal)).split("\n")
    .find(line => line.startsWith("#EXT-X-MEDIA:") && line.includes("TYPE=SUBTITLES") && line.includes('LANGUAGE="en'));
  const url = track?.match(/URI="([^"]+)"/)?.[1];
  if (!url) throw new Error("the stream has no English captions");
  return url;
}

export interface CaptionOptions {
  signal?: AbortSignal;
  pollMs?: number;
  stallMs?: number;
  /** Finds the playlist and reads a URL — injectable so tests stay offline. */
  find?: (signal?: AbortSignal) => Promise<string>;
  load?: (url: string, signal?: AbortSignal) => Promise<string>;
}

/**
 * Follow the captions until aborted, yielding each line once. A lost playlist
 * is looked up again with a growing delay, so an outage never ends the stream.
 */
export async function* followCaptions(options: CaptionOptions = {}): AsyncGenerator<CaptionLine> {
  const { signal, pollMs = POLL_MS, stallMs = STALL_MS, find = findPlaylist, load = loadText } = options;
  let failures = 0;
  let readUntil = -Infinity;
  let last: Cue | undefined;

  while (!signal?.aborted) {
    try {
      const playlist = await find(signal);
      let misses = 0;
      let progressAt = Date.now();
      while (!signal?.aborted) {
        try {
          for (const segment of parsePlaylist(await load(playlist, signal))) {
            // Compare the middle, for the same reason as the drift below.
            if ((segment.start + segment.end) / 2 < readUntil) continue;
            const cues = parseCues(await load(segment.url, signal), segment.start);
            readUntil = segment.end;
            progressAt = Date.now();
            failures = 0;
            for (const cue of cues) {
              // A cue that crosses a segment boundary appears in both, with
              // touching times. The same words after a gap were said again.
              // Cues are timed in whole seconds, but the playlist's own clock
              // drifts by up to a few hundred milliseconds between refreshes.
              const repeated = last?.text === cue.text && cue.start - last.end < 1000;
              last = cue;
              if (!repeated) yield { at: new Date(cue.start).toISOString(), text: cue.text };
            }
          }
          misses = 0;
        } catch (error) {
          if (++misses >= MAX_MISSES) throw error;
        }
        if (Date.now() - progressAt > stallMs) throw new Error("no new captions");
        await sleep(pollMs, signal);
      }
    } catch (error) {
      if (signal?.aborted) return;
      // Say so once per outage. The retries can go on all night.
      if (failures === 0) console.warn("subtitles interrupted:", error instanceof Error ? error.message : error);
      await sleep(Math.min(MAX_RETRY_MS, pollMs * 2 ** ++failures), signal);
    }
  }
}

/** Pass the lines through, leaving the latest in the store for servers that YouTube refuses. */
export async function* shareCaptions(
  lines: AsyncIterable<CaptionLine>, store: RoomStore, delayMs = SHARE_DELAY_MS,
): AsyncGenerator<CaptionLine> {
  const latest: CaptionLine[] = [];
  let saving = false;
  let failed = false;
  const save = async () => {
    saving = false;
    try {
      await store.save(JSON.stringify(latest), { expireAtMs: Date.now() + SHARED_TTL_MS });
      failed = false;
    } catch (error) {
      if (!failed) console.warn(`sharing subtitles through ${store.name} failed:`, error);
      failed = true;
    }
  };
  for await (const line of lines) {
    latest.push(line);
    if (latest.length > SHARED_LINES) latest.shift();
    if (!saving) {
      saving = true;
      setTimeout(save, delayMs);
    }
    yield line;
  }
}

/** Follow the lines another server is sharing. */
export async function* readSharedCaptions(
  store: RoomStore, options: { signal?: AbortSignal; pollMs?: number } = {},
): AsyncGenerator<CaptionLine> {
  const { signal, pollMs = SHARED_POLL_MS } = options;
  let readUntil = "";
  let failed = false;
  while (!signal?.aborted) {
    try {
      const lines: CaptionLine[] = JSON.parse(await store.load() ?? "[]");
      failed = false;
      for (const line of lines) {
        if (line.at <= readUntil) continue;
        readUntil = line.at;
        yield line;
      }
    } catch (error) {
      if (!failed) console.warn(`reading subtitles from ${store.name} failed:`, error);
      failed = true;
    }
    await sleep(pollMs, signal);
  }
}

/** The live feed and the programme archive must agree on which server writes. */
export function captionFeed(dev: boolean, signal?: AbortSignal) {
  const store = resolveSnapshotStore(false, SHARED_KEY, "");
  const captionStorage = {
    readOnly: Boolean(Bun.env.VERCEL),
    relay: store,
    storeFor: (start: number) =>
      resolveSnapshotStore(dev, `gbnews-watch:programme-captions:v1:${start}`, ".programme-captions.json"),
  };
  const programmeStream = createProgrammeStream({
    continuousId: VIDEO_ID, readOnly: captionStorage.readOnly, signal,
    store: resolveSnapshotStore(false, "gbnews-watch:programme-stream:v1", ""),
  });
  if (captionStorage.readOnly) {
    return { captionStorage, programmeStream, captions: store ? readSharedCaptions(store, { signal }) : undefined };
  }
  const lines = followCaptions({ signal });
  return { captionStorage, programmeStream, captions: store ? shareCaptions(lines, store) : lines };
}
