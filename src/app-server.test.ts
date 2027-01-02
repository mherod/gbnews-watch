import { describe, expect, test } from "bun:test";
import { createScheduleSupplier, startCommentServer } from "./app-server";
import type { RoomStore } from "./room-store";
import { serializeSchedule, type Programme } from "./schedule";
import type { StreamEvent, StreamedComment } from "./stream";
import type { ServerMessage } from "./wire";

function comment(overrides: Partial<StreamedComment> = {}): StreamedComment {
  return {
    kind: "comment",
    uuid: crypto.randomUUID(),
    threadUuid: "thread",
    author: "Test Author",
    authorUuid: "actor",
    body: "Hello from the stub stream",
    postedAt: new Date(),
    likes: 0,
    dislikes: 0,
    replies: 0,
    isPinned: false,
    isPicked: false,
    isTopComment: false,
    isEdited: false,
    via: "socket",
    ...overrides,
  };
}

/** Lets a test push stream events at the server one at a time. */
function controllableSource() {
  const pending: StreamEvent[] = [];
  let notify: (() => void) | undefined;
  let done = false;

  return {
    emit(event: StreamEvent) {
      pending.push(event);
      notify?.();
    },
    end() {
      done = true;
      notify?.();
    },
    async *[Symbol.asyncIterator](): AsyncGenerator<StreamEvent> {
      while (true) {
        while (pending.length > 0) yield pending.shift()!;
        if (done) return;
        await new Promise<void>((resolve) => (notify = resolve));
      }
    },
  };
}

test("a hot reload retires the old producer without closing the listener", async () => {
  const session = new AbortController();
  const source = controllableSource();
  const firstTick = Promise.withResolvers<void>();
  let ticks = 0;
  const server = startCommentServer({
    html: new Response("ok"), port: 0, source, signal: session.signal, roomStore: null,
    roomTickMs: 10, schedule: async () => { ticks++; firstTick.resolve(); return []; },
    roomCorpus: async () => ({ stems: [], phrases: [] }),
  });
  try {
    source.emit({ type: "comment", comment: comment() });
    await firstTick.promise;
    expect(ticks).toBeGreaterThan(0);
    expect(await (await fetch(new URL("/api/programme-stream", server.url))).json()).toBeNull();
    session.abort();
    const retiredAt = ticks;
    source.emit({ type: "comment", comment: comment() });
    source.end();
    await server.finished;
    await Bun.sleep(30);
    const health = await (await fetch(new URL("/api/health", server.url))).json();
    expect(health.total).toBe(1);
    expect(ticks).toBe(retiredAt);
  } finally {
    source.end();
    await server.stop();
  }
});

function nextMessage(socket: WebSocket): Promise<ServerMessage> {
  return new Promise((resolve) => {
    socket.addEventListener("message", (event) => resolve(JSON.parse(String(event.data))), {
      once: true,
    });
  });
}

test("a connecting tab gets a snapshot, then each new comment", async () => {
  const source = controllableSource();
  const backfilled = comment({ body: "Posted before the tab opened" });
  const server = startCommentServer({ source, html: new Response("ok"), port: 0 });

  try {
    source.emit({ type: "comment", comment: backfilled });
    source.emit({ type: "primed", tracking: 1 });
    await Bun.sleep(20);

    const socket = new WebSocket(`ws://localhost:${server.port}/ws`);
    const snapshot = await nextMessage(socket);

    expect(snapshot.type).toBe("snapshot");
    if (snapshot.type !== "snapshot") throw new Error("expected a snapshot");
    expect(snapshot.comments).toHaveLength(1);
    expect(snapshot.comments[0]!.body).toBe("Posted before the tab opened");
    expect(snapshot.comments[0]!.postedAt).toBe(backfilled.postedAt.toISOString());
    expect(snapshot.stats.upstream).toBe("live");
    expect(snapshot.stats.total).toBe(1);

    const arriving = nextMessage(socket);
    source.emit({ type: "comment", comment: comment({ body: "Posted while watching" }) });
    const pushed = await arriving;

    expect(pushed.type).toBe("comment");
    if (pushed.type !== "comment") throw new Error("expected a comment");
    expect(pushed.comment.body).toBe("Posted while watching");
    expect(pushed.stats.total).toBe(2);

    socket.close();
  } finally {
    source.end();
    await server.stop();
  }
});

test("subtitles reach open tabs, and a new tab gets only what was just said", async () => {
  const source = controllableSource();
  const now = Date.now();
  const line = (secondsAgo: number, text: string) => ({ at: new Date(now - secondsAgo * 1000).toISOString(), text });
  const more = Promise.withResolvers<void>();
  const server = startCommentServer({
    html: new Response("ok"), port: 0, source, roomStore: null,
    schedule: async () => [{
      title: "The Live Show", date: "2027-01-01", type: "Live", presenters: [], description: "",
      start: new Date(now - 3600_000), end: new Date(now + 3600_000),
      image: null, showSectionId: null, presenterSectionIds: [],
    }],
    captions: (async function* () {
      yield line(600, "before the break");
      yield line(3, "welcome back");
      await more.promise;
      yield line(0, "our top story");
      throw new Error("the captions broke");
    })(),
  });
  try {
    await Bun.sleep(10);
    const socket = new WebSocket(`ws://localhost:${server.port}/ws`);
    const snapshot = await nextMessage(socket);
    if (snapshot.type !== "snapshot") throw new Error("expected a snapshot");
    expect(snapshot.captions.map(c => c.text)).toEqual(["welcome back"]);

    const arriving = nextMessage(socket);
    more.resolve();
    expect(await arriving).toMatchObject({ type: "caption", caption: { text: "our top story" } });

    const { captions } = await (await fetch(new URL("/api/captions", server.url))).json();
    expect(captions.map((c: { text: string }) => c.text)).toEqual(["before the break", "welcome back", "our top story"]);

    // Losing the subtitles leaves the comments running.
    const posted = nextMessage(socket);
    source.emit({ type: "comment", comment: comment() });
    expect((await posted).type).toBe("comment");
    socket.close();
  } finally {
    source.end();
    await server.stop();
  }
});

test("a late visitor gets the whole programme once, but the live poll only carries recent speech", async () => {
  const source = controllableSource();
  const now = Date.now();
  const start = now - 90 * 60_000;
  const at = (time: number) => new Date(time).toISOString();
  const opening = { at: at(start), text: "Welcome to the programme." };
  const middle = Array.from({ length: 500 }, (_, i) => ({ at: at(start + (i + 1) * 6000), text: "Speech " + i }));
  const latest = { at: at(now - 3000), text: "The latest report." };
  const stream = { videoId: "LiveTalk_01", startedAt: start - 10_000, programmeStart: start };
  const requested: number[] = [];
  const ready = Promise.withResolvers<void>();
  const server = startCommentServer({
    source, html: new Response("ok"), port: 0, roomStore: null,
    programmeStream: async slot => { requested.push(+slot.start); return stream; },
    schedule: async () => [{
      title: "Evening", date: "2027-01-01", type: "Live", presenters: [], description: "",
      start: new Date(start), end: new Date(now + 60_000),
      image: null, showSectionId: null, presenterSectionIds: [],
    }],
    captions: (async function* () {
      yield { at: at(start - 1), text: "Last programme." };
      yield opening;
      yield* middle;
      yield middle.at(-1)!;
      yield latest;
      ready.resolve();
    })(),
  });
  try {
    await ready.promise;
    const get = async (path: string) => (await fetch(new URL(path, server.url))).json();
    expect(await get("/api/captions")).toEqual({ programmeStart: start, captions: [opening, ...middle, latest] });
    expect(requested).toContain(start);
    expect(await get("/api/programme-stream")).toEqual(stream);
    expect((await get("/api/health")).captions).toEqual([latest]);
  } finally {
    source.end();
    await server.stop();
  }
});

test("only the producer checks playback without a visitor or captions, and an outage leaves radio available", async () => {
  const now = Date.now();
  for (const readOnly of [false, true]) {
    const source = controllableSource();
    let checks = 0;
    const server = startCommentServer({
      source, html: new Response("ok"), port: 0, roomStore: null, captionStorage: { readOnly },
      schedule: async () => [{
        title: "Morning", date: "2027-01-01", type: "Live", presenters: [], description: "",
        start: new Date(now - 1000), end: new Date(now + 60_000),
        image: null, showSectionId: null, presenterSectionIds: [],
      }],
      programmeStream: async () => { checks++; throw new Error("Unavailable"); },
    });
    try {
      await Promise.resolve();
      expect(checks).toBe(readOnly ? 0 : 1);
      const response = await fetch(new URL("/api/programme-stream", server.url));
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.json()).toBeNull();
      expect(checks).toBe(readOnly ? 1 : 2);
    } finally {
      source.end();
      await server.stop();
    }
  }
});

test("new tabs, polling clients and the room share recent speech without counting it as comments", async () => {
  const source = controllableSource();
  const now = Date.now();
  const saved = Promise.withResolvers<void>();
  const server = startCommentServer({
    source, html: new Response("ok"), port: 0, roomTickMs: 15,
    roomStore: { name: "stub", load: async () => null, save: async () => saved.resolve() },
    schedule: async () => [], roomCorpus: async () => ({ stems: [], phrases: [] }),
    captions: (async function* () {
      yield { at: new Date(now - 130_000).toISOString(), text: "ITV" };
      yield { at: new Date(now - 45_000).toISOString(), text: "NHS and HMRC" };
      for (let i = 10; i > 0; i--) yield { at: new Date(now - i * 3000).toISOString(), text: "more speech" };
    })(),
  });
  try {
    // Nine tied entities compete for eight slots. The NHS would otherwise
    // come last, because the server processes the newest comments first.
    for (const word of ["NHS", "ITV", "BBC", "NATO", "EU", "UK", "USA", "MP", "DWP"]) {
      for (const authorUuid of ["one", "two"]) {
        source.emit({ type: "comment", comment: comment({ body: word, authorUuid }) });
      }
    }
    await saved.promise;
    const socket = new WebSocket(`ws://localhost:${server.port}/ws`);
    const snapshot = await nextMessage(socket);
    socket.close();
    if (snapshot.type !== "snapshot") throw new Error("expected a snapshot");
    const health = await (await fetch(new URL("/api/health", server.url))).json();
    expect(health.captions).toEqual(snapshot.captions);
    expect(snapshot.captions[0]?.text).toBe("NHS and HMRC");
    expect(snapshot.stats.total).toBe(18);
    const room = await (await fetch(new URL("/api/room", server.url))).json();
    expect(Object.keys(room.nodes)).toHaveLength(8);
    expect(room.nodes.nhs).toBeDefined();
    expect(room.nodes.itv).toBeUndefined();
    expect(room.nodes.hmrc).toBeUndefined();
    expect(JSON.stringify(room)).not.toContain("NHS and HMRC");
  } finally {
    source.end();
    await server.stop();
  }
});

test("context and reply history preserve parent IDs without inflating live activity", async () => {
  const source = controllableSource();
  const root = comment();
  const parent = comment({ kind: "reply", threadUuid: root.uuid, parentUuid: root.uuid });
  const reply = comment({ kind: "reply", threadUuid: root.uuid, parentUuid: parent.uuid, context: [root, parent] });
  const requests: string[][] = [];
  const server = startCommentServer({
    html: new Response("ok"), port: 0, source, roomStore: null,
    readReplies: async (thread, from) => {
      requests.push([thread, from ?? ""]);
      return { replies: [parent], next: parent.uuid };
    },
  });
  try {
    source.emit({ type: "comment", comment: reply });
    source.end();
    await server.finished;
    const endpoint = new URL("/api/threads/" + root.uuid, server.url);
    endpoint.searchParams.set("from", reply.uuid);
    const page = await (await fetch(endpoint)).json();
    expect(page.replies[0].postedAt).toBe(parent.postedAt.toISOString());
    expect(page.next).toBe(parent.uuid);
    expect((await fetch(new URL("/api/threads/invalid", server.url))).status).toBe(404);
    expect(requests).toEqual([[root.uuid, reply.uuid]]);
    const health = await (await fetch(new URL("/api/health", server.url))).json();
    expect(health.buffered).toBe(1);
    expect(health.total).toBe(1);
    expect(health.comments[0].parentUuid).toBe(parent.uuid);
    expect(health.comments[0].context[0].postedAt).toBe(root.postedAt.toISOString());
  } finally {
    await server.stop();
  }
});

test("the server learns one shared topic graph and serves it at /api/room", async () => {
  const source = controllableSource();
  const onAirNow: Programme = {
    date: "2026-08-12",
    start: new Date(Date.now() - 60_000),
    end: new Date(Date.now() + 3_600_000),
    title: "The Live Show",
    type: "Live",
    image: null,
    presenters: [],
    description: "",
    showSectionId: null,
    presenterSectionIds: [],
  };
  const server = startCommentServer({
    source,
    html: new Response("ok"),
    port: 0,
    roomTickMs: 20,
    roomCorpus: async () => ({ stems: [], phrases: [] }), // offline in tests
    schedule: async () => [onAirNow], // offline, and pins what's on air
  });

  try {
    // Distinct authors with their own words, one topic — enough for a real
    // (non-filler) trend, and none of it reads as copy-pasta to the memory.
    const voices = [
      "Burnham is at it again",
      "typical Burnham behaviour",
      "Burnham never stops honestly",
      "here we go, Burnham once more",
    ];
    for (let i = 0; i < voices.length; i++) {
      source.emit({
        type: "comment",
        comment: comment({ body: voices[i]!, authorUuid: `a${i}`, author: `Author ${i}` }),
      });
    }
    await Bun.sleep(80); // a few learning ticks

    const room = await (await fetch(`http://localhost:${server.port}/api/room`)).json();
    const ids = Object.keys(room.nodes);
    expect(ids).toContain("andy burnham"); // the shared memory learned the topic (entity-canonicalised)
    expect(room.nodes["andy burnham"].weight).toBeGreaterThan(3.9); // 4 mentions minus ms of decay
    expect(room.seen).toBeUndefined(); // internal dedupe list is not exposed
    // Learning happened while "The Live Show" was on air — the topic knows it.
    expect(room.nodes["andy burnham"].onAir["The Live Show"]).toBeGreaterThan(3.9);

    // Two "visitors" read the same shared graph. Weights drift by fractions of
    // a permille between reads because decay is continuous — closeness, not
    // equality, is what "shared" means for a living value.
    const again = await (await fetch(`http://localhost:${server.port}/api/room`)).json();
    expect(again.nodes["andy burnham"].weight).toBeCloseTo(room.nodes["andy burnham"].weight, 2);
  } finally {
    source.end();
    await server.stop();
  }
});

test("/api/schedule serves the grid, computing what's on air per request", async () => {
  const source = controllableSource();
  // A programme boundary 400ms out, so a second request can prove onAir is
  // computed per request rather than snapshotted into the 30-minute cache.
  const handover = Date.now() + 400;
  const onNow: Programme = {
    date: "2026-08-12",
    start: new Date(Date.now() - 60_000),
    end: new Date(handover),
    title: "Currently Airing",
    type: "Live",
    image: null,
    presenters: ["Anne Example"],
    description: "d",
    showSectionId: 1,
    presenterSectionIds: [1],
  };
  const later: Programme = { ...onNow, start: new Date(handover), end: new Date(handover + 120_000), title: "Up Next" };
  const server = startCommentServer({
    source,
    html: new Response("ok"),
    port: 0,
    schedule: async () => [onNow, later], // offline in tests
  });

  try {
    const before = await fetch(`http://localhost:${server.port}/api/schedule`);
    const body = await before.json();

    expect(body.programmes.map((p: { title: string }) => p.title)).toEqual(["Currently Airing", "Up Next"]);
    expect(body.onAir.title).toBe("Currently Airing");
    expect(body.onAir.start).toBe(onNow.start.toISOString()); // wire dates are ISO strings
    expect(before.headers.get("Cache-Control")).toBe("no-store");

    // Same injected grid, only time has moved — across the boundary the
    // route must answer differently.
    await Bun.sleep(700);
    const after = await fetch(`http://localhost:${server.port}/api/schedule`);
    expect((await after.json()).onAir.title).toBe("Up Next");
    expect(after.headers.get("Cache-Control")).toBe("public, max-age=60");
  } finally {
    source.end();
    await server.stop();
  }
});

describe("createScheduleSupplier", () => {
  const programme = (startOffsetMs: number, endOffsetMs: number, title = "Slot"): Programme => ({
    date: "2026-08-12",
    start: new Date(Date.now() + startOffsetMs),
    end: new Date(Date.now() + endOffsetMs),
    title,
    type: "Live",
    image: null,
    presenters: [],
    description: "",
    showSectionId: null,
    presenterSectionIds: [],
  });

  /** An in-memory RoomStore that records what the supplier does to it. */
  function stubStore(initial: string | null) {
    const activity = { loads: 0, saves: [] as { snapshot: string; expireAtMs?: number }[] };
    const store: RoomStore = {
      name: "stub",
      load: async () => {
        activity.loads++;
        return initial;
      },
      save: async (snapshot, opts) => {
        activity.saves.push({ snapshot, expireAtMs: opts?.expireAtMs });
      },
    };
    return { store, activity };
  }

  test("a cold start adopts a fresh stored snapshot without touching the origin", async () => {
    const stored = [programme(-60_000, 3_600_000, "Restored")];
    const { store, activity } = stubStore(serializeSchedule({ fetchedAt: Date.now() - 1_000, programmes: stored }));
    let scrapes = 0;
    const supplier = createScheduleSupplier({
      store,
      fetchGrid: async () => {
        scrapes++;
        return [programme(-60_000, 3_600_000, "Scraped")];
      },
    });

    const grid = await supplier();
    expect(grid.map((p) => p.title)).toEqual(["Restored"]);
    expect(scrapes).toBe(0);
    expect(activity.loads).toBe(1);
    // Still within the memory TTL — the store is not re-read either.
    await supplier();
    expect(activity.loads).toBe(1);
  });

  test("a fresh legacy snapshot cannot suppress the first TV guide refresh", async () => {
    const stored = [programme(-60_000, 3_600_000, "Old channel slot")];
    const { store, activity } = stubStore(JSON.stringify({ fetchedAt: Date.now(), programmes: stored }));
    const current = { ...programme(-60_000, 3_600_000, "Special"), source: "tvweek" as const };
    const supplier = createScheduleSupplier({ store, fetchGrid: async () => [current] });
    expect(await supplier()).toEqual([current]);
    expect(activity.saves).toHaveLength(1);
    const offline = createScheduleSupplier({ store, fetchGrid: async () => [] });
    expect((await offline())[0]?.title).toBe("Old channel slot");
  });

  test("a stale-but-relevant snapshot triggers a refresh and covers its failure", async () => {
    const stored = [programme(-60_000, 3_600_000, "Stale but relevant")];
    const { store } = stubStore(serializeSchedule({ fetchedAt: Date.now() - 60_000, programmes: stored }));
    let scrapes = 0;
    const supplier = createScheduleSupplier({
      store,
      ttlMs: 10_000, // the stored snapshot is 60s old — beyond freshness
      fetchGrid: async () => {
        scrapes++;
        throw new Error("origin down");
      },
    });

    const grid = await supplier();
    expect(scrapes).toBe(1); // it did try to refresh
    expect(grid.map((p) => p.title)).toEqual(["Stale but relevant"]); // and fell back
  });

  test("a successful scrape is saved with expiry at the grid's horizon", async () => {
    const scraped = [programme(-60_000, 3_600_000, "First"), programme(3_600_000, 7_200_000, "Last")];
    const { store, activity } = stubStore(null);
    const supplier = createScheduleSupplier({ store, fetchGrid: async () => scraped });

    await supplier();
    expect(activity.saves).toHaveLength(1);
    expect(activity.saves[0]!.expireAtMs).toBe(scraped[1]!.end.getTime());
    expect(activity.saves[0]!.snapshot).toContain("Last");
  });

  test("an expired snapshot is ignored and an empty scrape is not persisted", async () => {
    const ended = [programme(-7_200_000, -3_600_000, "Over")];
    const { store, activity } = stubStore(serializeSchedule({ fetchedAt: Date.now() - 1_000, programmes: ended }));
    const supplier = createScheduleSupplier({ store, fetchGrid: async () => [] });

    const grid = await supplier();
    expect(grid).toEqual([]); // the ended grid never surfaces
    expect(activity.saves).toHaveLength(0); // nothing worth persisting
  });

  test("a successful-but-empty scrape never evicts a relevant grid", async () => {
    const stored = [programme(-60_000, 3_600_000, "Still relevant")];
    const { store } = stubStore(serializeSchedule({ fetchedAt: Date.now() - 60_000, programmes: stored }));
    let scrapes = 0;
    const supplier = createScheduleSupplier({
      store,
      ttlMs: 10_000, // adopted snapshot is already stale, so a refresh runs
      fetchGrid: async () => {
        scrapes++;
        return []; // HTTP 200 wearing an empty body
      },
    });

    expect((await supplier()).map((p) => p.title)).toEqual(["Still relevant"]);
    // The kept grid also kept its old timestamp, so the next call retries
    // rather than trusting the empty result for a full TTL.
    expect((await supplier()).map((p) => p.title)).toEqual(["Still relevant"]);
    expect(scrapes).toBe(2);
  });

  test("a transient store error at boot does not disarm the restore path", async () => {
    const stored = [programme(-60_000, 3_600_000, "Recovered")];
    const snapshot = serializeSchedule({ fetchedAt: Date.now() - 1_000, programmes: stored });
    let loads = 0;
    const store: RoomStore = {
      name: "flaky",
      load: async () => {
        loads++;
        if (loads === 1) throw new Error("timeout");
        return snapshot;
      },
      save: async () => {},
    };
    const supplier = createScheduleSupplier({
      store,
      fetchGrid: async () => {
        throw new Error("origin down");
      },
    });

    expect(await supplier()).toEqual([]); // both layers down — the safe fallback
    expect((await supplier()).map((p) => p.title)).toEqual(["Recovered"]); // store retried, grid restored
    expect(loads).toBe(2);
  });

  test("a broken store degrades to memory-only, both ways", async () => {
    const scraped = [programme(-60_000, 3_600_000, "Scraped anyway")];
    const store: RoomStore = {
      name: "broken",
      load: async () => {
        throw new Error("store down");
      },
      save: async () => {
        throw new Error("store down");
      },
    };
    const supplier = createScheduleSupplier({ store, fetchGrid: async () => scraped });

    const grid = await supplier();
    expect(grid.map((p) => p.title)).toEqual(["Scraped anyway"]);
  });
});

test("the first room polls share the restore and never replace the map with a boot placeholder", async () => {
  const source = controllableSource();
  const snapshot = Promise.withResolvers<string | null>();
  let reads = 0;
  const server = startCommentServer({
    source, html: new Response("ok"), port: 0, schedule: async () => [],
    roomStore: { name: "delayed", load: () => { reads++; return snapshot.promise; }, save: async () => {} },
  });
  try {
    const poll = () => fetch(new URL("/api/room", server.url));
    const first = poll(), second = poll();
    // A slow topic store must not hold up the live comment feed.
    const health = await fetch(new URL("/api/health", server.url));
    expect((await health.json()).ok).toBe(true);
    const node = { weight: 2, authors: ["a"], sentCount: 0, sentSum: 0, lastSeen: Date.now() };
    snapshot.resolve(JSON.stringify({
      nodes: { elwood: { ...node, label: "Elwood" }, trump: { ...node, label: "Trump" } },
      edges: {}, seen: ["internal"], decayedAt: Date.now(),
    }));
    for (const response of await Promise.all([first, second, poll()])) {
      expect(response.headers.get("cache-control")).toBe("no-store");
      const room = await response.json();
      expect(Object.keys(room.nodes).sort()).toEqual(["donald trump", "tobias ellwood"]);
      expect(room.seen).toBeUndefined();
    }
    expect(reads).toBe(1);
  } finally {
    snapshot.resolve(null);
    source.end();
    await server.stop();
  }
});

test("a failed room read cannot clear the map or overwrite the saved topics before a retry", async () => {
  const source = controllableSource();
  const learned = Promise.withResolvers<void>();
  const saved = Promise.withResolvers<string>();
  let available = false, ticks = 0, writes = 0;
  const server = startCommentServer({
    source, html: new Response("ok"), port: 0, schedule: async () => [], roomTickMs: 20,
    roomCorpus: async () => {
      if (++ticks === 2) learned.resolve();
      return { stems: [], phrases: [] };
    },
    roomStore: {
      name: "flaky",
      async load() {
        if (!available) throw new SyntaxError("Unexpected end of JSON input");
        const node = { label: "Elwood", weight: 4, authors: ["a"], sentCount: 0, sentSum: 0, lastSeen: Date.now() };
        return JSON.stringify({ nodes: { elwood: node }, edges: {}, decayedAt: Date.now() });
      },
      async save(raw) { writes++; saved.resolve(raw); },
    },
  });
  try {
    const url = new URL("/api/room", server.url);
    expect((await fetch(url)).status).toBe(503);
    for (const [i, body] of ["NHS funding", "I support the NHS", "NHS staffing"].entries()) {
      source.emit({ type: "comment", comment: comment({ body, authorUuid: "voice" + i }) });
    }
    await learned.promise;
    expect(writes).toBe(0);
    expect((await (await fetch(url)).json()).nodes.nhs).toBeDefined();
    available = true;
    const recovered = JSON.parse(await saved.promise);
    expect(recovered.nodes["tobias ellwood"]).toBeDefined();
    expect(recovered.nodes.nhs).toBeDefined();
    expect((await (await fetch(url)).json()).nodes["tobias ellwood"]).toBeDefined();
  } finally {
    source.end();
    await server.stop();
  }
});

test("the learned graph survives a server restart and doesn't double-count the replayed backfill", async () => {
  // One store shared across two server lifetimes, standing in for Redis.
  let stored: string | null = null;
  const store = {
    name: "stub",
    load: async () => stored,
    save: async (snapshot: string) => {
      stored = snapshot;
    },
  };
  const offline = async () => ({ stems: [], phrases: [] });
  // Four voices in their own words — identical bodies would be copy-pasta and
  // reinforce at a fraction, which is not what this test is about.
  const burnhamComments = [
    "Burnham is at it again",
    "typical Burnham behaviour",
    "Burnham never stops honestly",
    "here we go, Burnham once more",
  ].map((body, i) => comment({ uuid: `fixed-${i}`, body, authorUuid: `a${i}`, author: `Author ${i}` }));

  // First lifetime: learn, snapshot, die.
  const sourceA = controllableSource();
  const serverA = startCommentServer({
    source: sourceA, html: new Response("ok"), port: 0,
    roomTickMs: 20, roomCorpus: offline, roomStore: store, schedule: async () => [],
  });
  try {
    for (const c2 of burnhamComments) sourceA.emit({ type: "comment", comment: c2 });
    await Bun.sleep(80);
  } finally {
    sourceA.end();
    await serverA.stop();
  }
  expect(stored).not.toBeNull(); // a snapshot was written

  // Second lifetime: restore before learning, then replay the same backfill —
  // exactly what happens after a cold start.
  const sourceB = controllableSource();
  const serverB = startCommentServer({
    source: sourceB, html: new Response("ok"), port: 0,
    roomTickMs: 20, roomCorpus: offline, roomStore: store, schedule: async () => [],
  });
  try {
    const restored = await (await fetch(`http://localhost:${serverB.port}/api/room`)).json();
    expect(Object.keys(restored.nodes)).toContain("andy burnham"); // knowledge survived death

    for (const c2 of burnhamComments) sourceB.emit({ type: "comment", comment: c2 });
    await Bun.sleep(80); // learning ticks over the replayed buffer

    const after = await (await fetch(`http://localhost:${serverB.port}/api/room`)).json();
    // The snapshot's seen-list recognises the replayed uuids: still ~4, not 8.
    expect(after.nodes["andy burnham"].weight).toBeLessThan(4.5);
    expect(after.nodes["andy burnham"].weight).toBeGreaterThan(3.5);
  } finally {
    sourceB.end();
    await serverB.stop();
  }
});

test("the rate meter counts when comments were posted, not when they arrived", async () => {
  const source = controllableSource();
  const server = startCommentServer({ source, html: new Response("ok"), port: 0 });

  try {
    // A backfill batch: all delivered now, but posted across the last ten minutes.
    source.emit({ type: "comment", comment: comment({ postedAt: new Date(Date.now() - 600_000) }) });
    source.emit({ type: "comment", comment: comment({ postedAt: new Date(Date.now() - 300_000) }) });
    source.emit({ type: "comment", comment: comment({ postedAt: new Date(Date.now() - 5_000) }) });
    await Bun.sleep(20);

    const health = await (await fetch(`http://localhost:${server.port}/api/health`)).json();

    expect(health.total).toBe(3);
    expect(health.perMinute).toBe(1);
  } finally {
    source.end();
    await server.stop();
  }
});
