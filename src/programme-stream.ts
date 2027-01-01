import type { RoomStore } from "./room-store";
import type { Programme } from "./schedule";
import type { ProgrammeStream } from "./wire";

const CHANNEL = "UC0vn8ISa4LKMunLbzaXLnOQ";
const STREAMS = `https://www.youtube.com/channel/${CHANNEL}/streams`;
const VIDEO = /^[\w-]{11}$/;
const MAX_START_DIFF = 10 * 60_000;
type Slot = Pick<Programme, "start" | "end" | "title">;

// Read the public channel listing and player metadata, never the media URLs.
// The continuous feed carrying the captions does not allow rewind.
function data(html: string, variable: string) {
  const json = html.match(new RegExp(`var ${variable}\\s*=\\s*(\\{.*?\\});\\s*</script>`, "s"))?.[1];
  try { return json && JSON.parse(json); }
  catch { return null; }
}

export function liveVideoIds(html: string): string[] {
  const tabs = data(html, "ytInitialData")?.contents?.twoColumnBrowseResultsRenderer?.tabs ?? [];
  const ids = new Set<string>();
  for (const tab of tabs) {
    for (const item of tab?.tabRenderer?.content?.richGridRenderer?.contents ?? []) {
      const view = item?.richItemRenderer?.content?.lockupViewModel;
      const id = view?.contentId;
      if (typeof id !== "string" || !VIDEO.test(id)) continue;
      const overlays = view.contentImage?.thumbnailViewModel?.overlays ?? [];
      for (const overlay of overlays) {
        for (const badge of overlay?.thumbnailBottomOverlayViewModel?.badges ?? []) {
          if (badge?.thumbnailBadgeViewModel?.badgeStyle === "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE") ids.add(id);
        }
      }
    }
  }
  return [...ids];
}

function validFor(source: ProgrammeStream | null, slot: Slot, now: number): source is ProgrammeStream {
  return !!source && typeof source.videoId === "string" && VIDEO.test(source.videoId) && source.programmeStart === +slot.start
    && Number.isFinite(source.startedAt) && Math.abs(source.startedAt - +slot.start) <= MAX_START_DIFF
    && source.startedAt <= now && +slot.start <= now && now < +slot.end;
}

export function programmeVideo(html: string, id: string, slot: Slot, now: number): ProgrammeStream | null {
  const player = data(html, "ytInitialPlayerResponse");
  const video = player?.videoDetails;
  const event = player?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails;
  if (video?.channelId !== CHANNEL || video.videoId !== id || typeof video.title !== "string"
    || !video.isLiveDvrEnabled || !event?.isLiveNow
    || !player.playabilityStatus?.playableInEmbed || player.playabilityStatus.status !== "OK") return null;
  // Do not pick a simultaneous press conference or a repeat of yesterday's show.
  const words = (title: string) => title.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\d]+/gu) ?? [];
  const actual = new Set(words(video.title.split("|")[0]));
  const keywords = words(slot.title).filter(word => word.length > 2 && !["the", "and", "with", "live", "news", "tonight"].includes(word));
  if (!keywords.some(word => actual.has(word))) return null;
  const source = { videoId: id, startedAt: Date.parse(event.startTimestamp), programmeStart: +slot.start };
  return validFor(source, slot, now) ? source : null;
}

async function page(url: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(7000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error(`Broadcast listing returned ${response.status}`);
  return response.text();
}

interface Options {
  store?: RoomStore | null;
  readOnly?: boolean;
  continuousId: string;
  signal?: AbortSignal;
  load?: typeof page;
  now?: () => number;
}

/** The caption producer shares one small identifier and clock per programme.
 * A delayed request for the previous slot cannot overwrite the new show. */
export function createProgrammeStream({ store, readOnly, continuousId, signal, load = page, now = Date.now }: Options) {
  let cached: ProgrammeStream | null = null;
  let nextCheck = 0;
  let activeStart: number | undefined;
  let pending: Promise<ProgrammeStream | null> | undefined;

  async function resolve(slot: Slot) {
    if (readOnly) return JSON.parse(await store?.load() ?? "null") as ProgrammeStream | null;
    const ids = liveVideoIds(await load(STREAMS, signal)).filter(id => id !== continuousId);
    for (const id of ids.slice(0, 3)) {
      const html = await load(`https://www.youtube.com/watch?v=${id}`, signal);
      const source = programmeVideo(html, id, slot, now());
      if (source) return source;
    }
    return null;
  }

  return async (slot: Slot) => {
    if (signal?.aborted || now() < +slot.start || now() >= +slot.end) return null;
    if (activeStart !== +slot.start) {
      activeStart = +slot.start;
      cached = null;
      pending = undefined;
      nextCheck = 0;
    }
    if (now() < nextCheck) return cached;
    pending ??= resolve(slot).catch(() => cached).then(async source => {
      if (signal?.aborted || activeStart !== +slot.start || now() >= +slot.end) return null;
      cached = validFor(source, slot, now()) ? source : null;
      // Give a late opening another chance on the next 15-second tick.
      const retry = readOnly || now() - +slot.start < 120_000 ? 10_000 : 45_000;
      nextCheck = now() + (cached ? 5 * 60_000 : retry);
      const result = cached;
      if (result && store && !readOnly) {
        await store.save(JSON.stringify(result), { expireAtMs: +slot.end }).catch(() => {
          if (activeStart === +slot.start) nextCheck = 0;
        });
      }
      return !signal?.aborted && activeStart === +slot.start && now() < +slot.end ? result : null;
    }).finally(() => { if (activeStart === +slot.start) pending = undefined; });
    return pending;
  };
}
