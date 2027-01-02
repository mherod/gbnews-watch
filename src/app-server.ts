import { broadcastsAt } from "./airtime";
import { createCaptionHistory, type CaptionStorage } from "./caption-history";
import { buildCorpus, corpusFromJson, corpusToJson, parseRssTitles, type CorpusJson } from "./corpus";
import { deserializeMemory, emptyMemory, reinforceMemory, serializeMemory, type TopicMemory } from "./memory";
import { resolveRoomStore, resolveSnapshotStore, type RoomStore } from "./room-store";
import {
  deserializeSchedule,
  fetchSchedule,
  onAirAt,
  programmeToWire,
  scheduleHorizon,
  serializeSchedule,
  type Programme,
} from "./schedule";
import type { createReplyReader, StreamEvent, StreamedComment } from "./stream";
import { computeTrends } from "./trending";
import { discussedGuests, programmeHints } from "./programme-hints";
import { registerPresenterEntities } from "./entities";
import { CAPTION_BUFFER, recentCaptions, type CaptionLine, type ProgrammeStream, type ServerMessage, type Stats, type WireComment } from "./wire";

const TOPIC = "comments";

/**
 * News-cycle vocabulary from the site's own RSS feed, used by the client to
 * weight topic detection — never rendered. Cached because headlines change on
 * the order of minutes, not seconds, and the feed shouldn't be hit per visitor.
 * On failure the previous corpus is served for as long as it exists; the
 * detector works unaided otherwise, so an empty corpus is a safe fallback.
 */
const CORPUS_FEED_URL = "https://www.gbnews.com/feeds/news.rss";
const CORPUS_TTL_MS = 10 * 60_000;
let corpusCache: { at: number; data: CorpusJson } | null = null;
let corpusInFlight: Promise<CorpusJson> | null = null;

async function fetchCorpus(): Promise<CorpusJson> {
  if (corpusCache && Date.now() - corpusCache.at < CORPUS_TTL_MS) return corpusCache.data;
  // Single flight so a burst of tabs doesn't fan out into parallel feed hits.
  corpusInFlight ??= (async () => {
    try {
      const res = await fetch(CORPUS_FEED_URL, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`feed responded ${res.status}`);
      const data = corpusToJson(buildCorpus(parseRssTitles(await res.text())));
      corpusCache = { at: Date.now(), data };
      return data;
    } catch (error) {
      console.warn("corpus fetch failed:", error);
      return corpusCache?.data ?? { stems: [], phrases: [] };
    } finally {
      corpusInFlight = null;
    }
  })();
  return corpusInFlight;
}

/**
 * The TV listings and GB News metadata are fetched together and cached
 * as a single broadcast schedule in two layers:
 *
 * - process memory, fresh for SCHEDULE_TTL_MS — the hot path;
 * - the snapshot store (the same Upstash/Redis/file seam the room memory
 *   sleeps in), so a cold start adopts the last scrape instead of hitting
 *   gbnews.com per instance. A stored grid is kept for exactly as long as
 *   it stays relevant: the key expires when its last programme ends, and
 *   `deserializeSchedule` re-checks that horizon for backends without
 *   native expiry.
 *
 * On a failed refresh the previous grid — memory first, then store — is
 * served for as long as it exists; an empty grid is the safe fallback.
 */
const SCHEDULE_TTL_MS = 30 * 60_000;
const SCHEDULE_KEY = "gbnews-watch:schedule:v1";
const SCHEDULE_FILE = ".schedule-cache.json";

export interface ScheduleSupplierOptions {
  /** Snapshot store; null runs memory-only. */
  store?: RoomStore | null;
  /** The scrape itself — injectable so tests stay offline. */
  fetchGrid?: () => Promise<Programme[]>;
  ttlMs?: number;
}

/**
 * A self-contained cached schedule supplier. A factory rather than module
 * state so each test (and each configured store) owns its cache; production
 * creates one and keeps it for the process lifetime.
 */
export function createScheduleSupplier(options: ScheduleSupplierOptions = {}): () => Promise<Programme[]> {
  const { store = null, ttlMs = SCHEDULE_TTL_MS } = options;
  let cache: { at: number; data: Programme[] } | null = null;
  const fetchGrid = options.fetchGrid ?? (() => fetchSchedule(undefined, cache?.data));
  let inFlight: Promise<Programme[]> | null = null;
  let storeChecked = false;

  return async function scheduleCached(): Promise<Programme[]> {
    if (cache && Date.now() - cache.at < ttlMs) return cache.data;
    // Single flight so a burst of tabs doesn't fan out into parallel page hits.
    inFlight ??= (async () => {
      try {
        // Cold start: adopt the last lifetime's scrape before ever touching
        // the origin. Adopted-but-stale grids still count as cache below, so
        // a scrape failure right after boot degrades to them, not to empty.
        if (!storeChecked && store) {
          try {
            const raw = await store.load();
            // Latched only once the store has answered: a transient error at
            // boot must not disarm the restore path for the process lifetime.
            storeChecked = true;
            const snapshot = raw ? deserializeSchedule(raw, Date.now()) : null;
            if (snapshot) {
              cache = { at: snapshot.fetchedAt, data: snapshot.programmes };
              registerPresenterEntities(snapshot.programmes.flatMap((p) => p.presenters));
              console.log(`schedule restored from ${store.name}: ${snapshot.programmes.length} programmes`);
              if (Date.now() - snapshot.fetchedAt < ttlMs) return snapshot.programmes;
            }
          } catch (error) {
            console.warn(`schedule restore from ${store.name} failed:`, error);
          }
        }
        const data = await fetchGrid();
        // A 200 with zero normalisable records is a failure wearing a success
        // status — the upstream has flip-flopped formats before. Keep the grid
        // we have (and its old timestamp, so the next call retries).
        if (data.length === 0 && cache) {
          console.warn("schedule scrape returned no programmes; keeping the previous grid");
          return cache.data;
        }
        cache = { at: Date.now(), data };
        // The billed presenters join the entity corpus, so server-side trend
        // detection merges nicknames and surnames into proper billings.
        registerPresenterEntities(data.flatMap((p) => p.presenters));
        if (store && data.length > 0) {
          try {
            const horizon = scheduleHorizon(data);
            await store.save(serializeSchedule({ fetchedAt: cache.at, programmes: data }), {
              expireAtMs: horizon ?? undefined,
            });
          } catch (error) {
            console.warn(`schedule save to ${store.name} failed:`, error);
          }
        }
        return data;
      } catch (error) {
        console.warn("schedule fetch failed:", error);
        return cache?.data ?? [];
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };
}

/** The one supplier production servers share; created against the resolved store. */
let defaultScheduleSupplier: (() => Promise<Programme[]>) | null = null;

export interface CommentServerOptions {
  /** Anything that yields stream events — the live feed, or a stub in tests. */
  source: AsyncIterable<StreamEvent>;
  /** Subtitles for the programme on air. Leave out to run without them. */
  captions?: AsyncIterable<CaptionLine>;
  /** Only the source of the live relay may publish programme checkpoints. */
  captionStorage?: CaptionStorage;
  programmeStream?: (programme: Programme) => Promise<ProgrammeStream | null>;
  /** Retire this producer without closing Bun's shared hot-reload listener. */
  signal?: AbortSignal;
  /** A reader scoped to this channel, separate from live posts. */
  readReplies?: ReturnType<typeof createReplyReader>;
  /**
   * The `/` route value: a Bun HTML bundle (dev — enables HMR) or a plain
   * Response (tests). Mutually exclusive with `assets`; exactly one is given.
   */
  html?: Bun.HTMLBundle | Response;
  /**
   * Built frontend inlined into the function (prod). Served from memory for `/`
   * and every asset path, because the Bun framework builder routes all requests
   * here and publishes nothing to the CDN.
   */
  assets?: FrontendAssets;
  port?: number;
  /** How many comments a freshly-opened tab is handed. */
  snapshotSize?: number;
  containerUuid?: string;
  /** Hot reload and console forwarding. Off in production. */
  dev?: boolean;
  /** How often the shared topic memory learns from the buffer. */
  roomTickMs?: number;
  /** Corpus supplier for the room's learning — injectable so tests stay offline. */
  roomCorpus?: () => Promise<CorpusJson>;
  /**
   * Where the room memory sleeps between server lifetimes. Undefined resolves
   * from the environment (Redis on Vercel, a file in dev); null disables
   * persistence outright.
   */
  roomStore?: RoomStore | null;
  /** Schedule supplier for /api/schedule — injectable so tests stay offline. */
  schedule?: () => Promise<Programme[]>;
  /**
   * Where the scraped schedule survives cold starts. Undefined resolves from
   * the environment (the same seam as roomStore); null runs memory-only.
   * Ignored when `schedule` is given.
   */
  scheduleStore?: RoomStore | null;
}

export interface Asset {
  type: string;
  base64: string;
}

/** Built frontend files keyed by request path (e.g. "/index.html"). */
export type FrontendAssets = Record<string, Asset>;

// index.html carries the hashed asset references, so it must revalidate every
// load or a redeploy leaves repeat visitors pointing at a stale bundle. The
// hashed assets themselves never change under a given name, so cache them hard.
const HTML_CACHE = "no-cache";
const ASSET_CACHE = "public, max-age=31536000, immutable";

function assetResponse(asset: Asset, path: string): Response {
  const cache = path === "/" || path === "/index.html" ? HTML_CACHE : ASSET_CACHE;
  return new Response(Buffer.from(asset.base64, "base64"), {
    headers: { "Content-Type": asset.type, "Cache-Control": cache },
  });
}

/**
 * Bun drops a websocket that has been idle in both directions, and this client
 * never sends anything — so a quiet spell would kill every connection. The
 * heartbeat doubles as a stats refresh, which the rate meter needs anyway:
 * without it "per min" freezes at whatever it read when the last comment landed.
 */
const HEARTBEAT_MS = 30_000;
const IDLE_TIMEOUT_SECONDS = 120;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export interface CommentServer {
  url: URL;
  port: number;
  fetch(request: Request): Response | Promise<Response>;
  /** Resolves when the source is exhausted. */
  finished: Promise<void>;
  stop(): Promise<void>;
}


function toWire({ context, ...comment }: StreamedComment): WireComment {
  return { ...comment, postedAt: comment.postedAt.toISOString(), context: context?.map(toWire) };
}

/**
 * Serves the UI and fans one comment stream out to every connected tab.
 *
 * The source is injected rather than created here so a test can drive the
 * websocket without waiting on live GB News traffic.
 */
export function startCommentServer(options: CommentServerOptions): CommentServer {
  const {
    source,
    signal,
    html,
    assets,
    port = 3000,
    snapshotSize = 40,
    containerUuid,
    dev = false,
    roomTickMs = 8_000,
    roomCorpus = fetchCorpus,
    roomStore = resolveRoomStore(options.dev ?? false),
    scheduleStore,
  } = options;
  // A supplied store gets its own supplier (tests must not share cache state);
  // the environment-resolved default is one process-wide supplier, so every
  // server instance shares one scrape and one snapshot.
  const schedule =
    options.schedule ??
    (scheduleStore !== undefined
      ? createScheduleSupplier({ store: scheduleStore })
      : (defaultScheduleSupplier ??= createScheduleSupplier({
          store: resolveSnapshotStore(dev, SCHEDULE_KEY, SCHEDULE_FILE),
        })));

  const recent: WireComment[] = [];
  const spoken: CaptionLine[] = [];
  const history = createCaptionHistory({ schedule, ...options.captionStorage });
  async function currentStream() {
    try {
      const slot = onAirAt(await schedule());
      return !stopped && slot && options.programmeStream ? await options.programmeStream(slot) : null;
    } catch {
      // Without a verified programme, listeners can still join the radio.
      return null;
    }
  }
  /**
   * When each comment was *posted*, not when we saw it — the startup backfill
   * arrives at once but spans the preceding minutes, and stamping it with the
   * current time made the rate meter read 40/min beside "10m ago" timestamps.
   */
  const postedAt: number[] = [];
  let upstream: Stats["upstream"] = "connecting";
  let total = 0;

  function perMinute() {
    const cutoff = Date.now() - 60_000;
    while (postedAt.length > 0 && postedAt[0]! < cutoff) postedAt.shift();
    return postedAt.length;
  }

  function stats(): Stats {
    return { total, perMinute: perMinute(), upstream, clients: server.subscriberCount(TOPIC) };
  }

  function publish(message: ServerMessage) {
    server.publish(TOPIC, JSON.stringify(message));
  }

  /**
   * The shared association memory. It used to live per-browser in
   * localStorage, which meant it only learned while someone watched and every
   * visitor had their own private graph. Here it learns from every comment the
   * server sees, continuously, and all visitors read the same map.
   *
   * With a store configured it also survives process death: hydrated once at
   * boot, snapshotted after every learning tick. The snapshot keeps `seen`, so
   * the comment backfill replayed after a restart is not counted twice, and
   * `decayedAt`, so downtime ages the graph exactly as elapsed time should.
   * Without a store (serverless with no REDIS_URL) it is warm-lifetime only.
   * Readers and the learning loop share one restore. A cold instance must
   * not replace a visitor's existing map with an empty graph while it loads.
   */
  const localRoom = emptyMemory(Date.now());
  let roomReady: Promise<TopicMemory | null> | undefined;
  let retryAt = 0;
  async function restoreRoom(store: RoomStore) {
    const snapshot = await store.load();
    if (!snapshot) return localRoom;
    const memory = deserializeMemory(snapshot, Date.now());
    console.log(`room memory restored from ${store.name}: ${Object.keys(memory.nodes).length} topics`);
    return memory;
  }
  function readRoom() {
    if (!roomStore) return localRoom;
    if (Date.now() < retryAt) return null;
    return roomReady ??= restoreRoom(roomStore).catch(error => {
      console.warn(`room memory restore from ${roomStore.name} failed:`, error);
      roomReady = undefined;
      retryAt = Date.now() + roomTickMs;
      return null;
    });
  }
  void readRoom();

  let stopped = false;
  let learning = false;
  async function learnRoom() {
    if (stopped || learning || recent.length === 0) return;
    learning = true;
    try {
      const [restored, corpusJson, grid] = await Promise.all([readRoom(), roomCorpus(), schedule()]);
      if (stopped) return;
      // A read failure still allows local learning. Never replace an unseen
      // shared snapshot with this instance's partial view of the discussion.
      const roomMemory = restored ?? localRoom;
      const corpus = corpusFromJson(corpusJson);
      const now = Date.now();
      const slot = onAirAt(grid, new Date(now));
      const programme = programmeHints(slot, grid, discussedGuests(slot, roomMemory, recent, recentCaptions(spoken, now)));
      const trends = computeTrends(recent, now, {
        limit: 8, minTrends: 0, corpus, programme, captions: spoken, captionTopics: false,
      });
      reinforceMemory(roomMemory, recent.map((c) => ({ ...c, id: c.uuid })), trends, now, {
        knownPhrases: corpus.phrases,
        onAir: programme?.title,
        programme,
      });
      if (restored) await roomStore?.save(serializeMemory(roomMemory));
    } catch (error) {
      console.warn("room learning tick failed:", error);
    } finally {
      learning = false;
    }
  }
  const roomTimer = setInterval(learnRoom, roomTickMs);

  // In dev, `html` is a Bun bundle mounted at "/" so HMR works. In prod there is
  // no bundle — "/" serves index.html from the inlined assets map.
  const indexRoute =
    html ??
    (() => {
      const asset = assets?.["/index.html"];
      return asset ? assetResponse(asset, "/index.html") : new Response("Frontend not built", { status: 503 });
    });

  const server = Bun.serve({
    port,
    routes: {
      "/": indexRoute,
      "/api/health": () =>
        Response.json({
          ok: true, container: containerUuid, buffered: recent.length, comments: recent,
          captions: recentCaptions(spoken, Date.now()), ...stats(),
        }),
      "/api/captions": async () =>
        Response.json(await history.read(spoken), { headers: { "Cache-Control": "no-store" } }),
      "/api/programme-stream": async () =>
        Response.json(await currentStream(), { headers: { "Cache-Control": "no-store" } }),
      "/api/threads/:id": {
        GET: async request => {
          const thread = request.params.id;
          const from = new URL(request.url).searchParams.get("from") ?? undefined;
          if (!options.readReplies || !UUID.test(thread) || (from && !UUID.test(from))) {
            return new Response("Unknown thread", { status: 404 });
          }
          try {
            const { replies, next } = await options.readReplies(thread, from);
            return Response.json({ replies: replies.map(toWire), next }, {
              headers: { "Cache-Control": "private, max-age=15" },
            });
          } catch {
            return new Response("Could not load replies", { status: 502 });
          }
        },
      },
      "/api/corpus": async () =>
        Response.json(await fetchCorpus(), {
          headers: { "Cache-Control": "public, max-age=300" },
        }),
      // The broadcast grid plus what's on air this instant. `onAir` is
      // computed per request from the cached grid, so it stays current
      // between the (much slower) page re-fetches.
      "/api/schedule": async () => {
        const programmes = await schedule();
        const now = Date.now();
        const { onAir, nextUp } = broadcastsAt(programmes, now);
        // The CDN must not serve the previous title after playback has changed.
        const boundary = Math.min(onAir ? +onAir.end : Infinity, nextUp ? +nextUp.start : Infinity);
        const seconds = Math.min(60, Math.floor((boundary - now) / 1000));
        return Response.json(
          { onAir: onAir ? programmeToWire(onAir) : null, programmes: programmes.map(programmeToWire) },
          { headers: { "Cache-Control": seconds > 0 ? `public, max-age=${seconds}` : "no-store" } },
        );
      },
      // The shared topic memory, minus `seen` (an internal dedupe list the
      // client has no use for). Every visitor renders this same graph.
      "/api/room": async () => {
        const restored = await readRoom();
        if (!restored && !Object.keys(localRoom.nodes).length) {
          // The client keeps the last successful map and polls again.
          return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
        }
        const { nodes, edges, decayedAt } = restored ?? localRoom;
        return Response.json({ nodes, edges, decayedAt }, { headers: { "Cache-Control": "no-store" } });
      },
    },
    fetch(request, server) {
      const { pathname } = new URL(request.url);
      if (pathname === "/ws") {
        return server.upgrade(request)
          ? undefined
          : new Response("Expected a websocket", { status: 426 });
      }
      if (assets && request.method === "GET") {
        const key = pathname === "/" ? "/index.html" : pathname;
        const asset = assets[key];
        if (asset) return assetResponse(asset, key);
      }
      return new Response("Not found", { status: 404 });
    },
    websocket: {
      idleTimeout: IDLE_TIMEOUT_SECONDS,
      open(ws) {
        ws.subscribe(TOPIC);
        const snapshot: ServerMessage = {
          type: "snapshot", comments: recent, captions: recentCaptions(spoken, Date.now()), stats: stats(),
        };
        ws.send(JSON.stringify(snapshot));
      },
      close(ws) {
        ws.unsubscribe(TOPIC);
      },
      message() {
        // The client never sends anything; this stream is one-way.
      },
    },
    development: dev ? { hmr: true, console: true } : false,
  });

  const heartbeat = setInterval(() => {
    if (server.subscriberCount(TOPIC) > 0) publish({ type: "status", stats: stats() });
  }, HEARTBEAT_MS);

  // The broadcaster may go live after the listed start, even during a gap
  // in the captions. Only the producer refreshes the shared playback clock.
  const publishStream = options.programmeStream && !options.captionStorage?.readOnly;
  const streamTimer = publishStream ? setInterval(currentStream, 15_000) : undefined;

  function retire() {
    stopped = true;
    clearInterval(heartbeat);
    clearInterval(roomTimer);
    clearInterval(streamTimer);
    signal?.removeEventListener("abort", retire);
  }

  if (signal?.aborted) retire();
  else signal?.addEventListener("abort", retire, { once: true });
  if (!stopped && publishStream) void currentStream();
  const finished = stopped ? Promise.resolve() : pump();
  if (!stopped && options.captions) void relayCaptions(options.captions);

  /** Separate from the comments, so a subtitle fault can never stall the feed. */
  async function relayCaptions(lines: AsyncIterable<CaptionLine>) {
    try {
      for await (const caption of lines) {
        if (stopped) return;
        history.record(caption);
        spoken.push(caption);
        if (spoken.length > CAPTION_BUFFER) spoken.shift();
        publish({ type: "caption", caption, stats: stats() });
      }
    } catch (error) {
      console.warn("subtitles stopped:", error);
    }
  }

  async function pump() {
    for await (const event of source) {
      if (stopped) return;
      switch (event.type) {
        case "comment": {
          total++;
          postedAt.push(event.comment.postedAt.getTime());
          recent.unshift(toWire(event.comment));
          recent.length = Math.min(recent.length, snapshotSize);
          publish({ type: "comment", comment: recent[0]!, stats: stats() });
          break;
        }
        case "primed": {
          upstream = "live";
          publish({ type: "status", stats: stats() });
          break;
        }
        case "notice": {
          upstream = "reconnecting";
          console.warn(event.text);
          publish({ type: "status", text: event.text, stats: stats() });
          // The stream reconnects itself; the next comment proves it came back.
          setTimeout(() => {
            if (upstream === "reconnecting") upstream = "live";
          }, 5_000).unref?.();
          break;
        }
        case "error": {
          console.error("upstream poll failed:", event.error);
          break;
        }
      }
    }
  }

  return {
    url: server.url,
    port: server.port!,
    fetch: (request: Request) => server.fetch(request),
    finished,
    stop: async () => {
      retire();
      await server.stop(true);
    },
  };

}
