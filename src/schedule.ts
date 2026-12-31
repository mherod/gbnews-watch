/**
 * TVWeek supplies television airtimes. GB News supplies the presenter details,
 * descriptions and extended schedule from https://www.gbnews.com/watch/schedule.
 *
 * There is no public JSON endpoint: the complete multi-week schedule is
 * serialised into the page itself as `window.schedule_response = [...]` and the
 * date picker only filters that array client-side. Upstream (historically an
 * Azure Synapse → Logic App → API Management pipeline) emits a *JavaScript*
 * literal, not JSON — strings are single-quoted until a value contains an
 * apostrophe, then that one string is double-quoted instead, exactly like a
 * Python repr. `JSON.parse` therefore cannot read it; `parseLiteral` below is a
 * small recursive-descent parser for the subset the feed actually uses, plus
 * the Python spellings (`None`/`True`/`False`) the source has flip-flopped
 * through before.
 *
 * Known data quirks, all observed live and normalised here:
 * - The page claims "All times GMT" but summer timestamps carry `+01:00` (BST).
 *   The offsets are correct, the label is not — so times are parsed into Dates
 *   and the offset question disappears.
 * - `PresentersSectionIds` can repeat an id and can disagree in length with
 *   `Presenters` (deduped; never zipped with names).
 * - `ShowImage` sometimes doubles query separators (`&&width=600`).
 * - `ShowSectionId` is null for continuity slots (e.g. the national anthem),
 *   which can also be zero-duration (start === end).
 *
 * The server owns caching. The client only receives normalised programmes.
 */

import { broadcastsAt, listings } from "./airtime";
import { parseTvListings, tvSchedule } from "./tv-listings";

export const SCHEDULE_URL = listings.gbnews.url;

export interface Programme {
  /** Origin of the airtimes. Legacy snapshots contain only GB News data. */
  source?: keyof typeof listings;
  /** The schedule day this slot belongs to, as given (`YYYY-MM-DD`, UK-local). */
  date: string;
  start: Date;
  end: Date;
  title: string;
  /** As given upstream: "Live", "Replay" — treated as opaque. */
  type: string;
  /** Media-library URL with doubled `&&` separators repaired; null if absent. */
  image: string | null;
  presenters: string[];
  description: string;
  /** RebelMouse section id of the show; null for continuity slots. */
  showSectionId: number | null;
  /** RebelMouse section ids of the presenters, deduplicated. */
  presenterSectionIds: number[];
}

/** A programme as served over the API — dates as ISO strings (UTC). */
export interface WireProgramme extends Omit<Programme, "start" | "end"> {
  start: string;
  end: string;
}

export function programmeToWire(p: Programme): WireProgramme {
  return { ...p, start: p.start.toISOString(), end: p.end.toISOString() };
}

/** The wall-clock moment the grid stops being able to answer anything: the
 * end of its last programme. Null for an empty grid. */
export function scheduleHorizon(programmes: readonly Programme[]): number | null {
  let horizon: number | null = null;
  for (const p of programmes) {
    const end = p.end.getTime();
    if (horizon === null || end > horizon) horizon = end;
  }
  return horizon;
}

/** A parsed grid plus when it was scraped, as persisted between lifetimes. */
export interface ScheduleSnapshot {
  fetchedAt: number;
  programmes: Programme[];
}

export function serializeSchedule(snapshot: ScheduleSnapshot): string {
  return JSON.stringify({
    version: 2,
    fetchedAt: snapshot.fetchedAt,
    programmes: snapshot.programmes.map(programmeToWire),
  });
}

/** A stored wire record back into a Programme; null when its dates don't revive. */
function programmeFromWire(raw: unknown): Programme | null {
  if (typeof raw !== "object" || raw === null) return null;
  const w = raw as Record<string, unknown>;
  const title = asString(w.title);
  const start = asDate(w.start);
  const end = asDate(w.end);
  if (!title || !start || !end) return null;
  return {
    source: w.source === "tvweek" ? "tvweek" : "gbnews",
    date: asString(w.date) ?? "",
    start,
    end,
    title,
    type: asString(w.type) ?? "",
    image: asString(w.image),
    presenters: Array.isArray(w.presenters) ? w.presenters.filter((p): p is string => typeof p === "string") : [],
    description: asString(w.description) ?? "",
    showSectionId: asId(w.showSectionId),
    presenterSectionIds: Array.isArray(w.presenterSectionIds)
      ? w.presenterSectionIds.map(asId).filter((id): id is number => id !== null)
      : [],
  };
}

/**
 * Revives a stored snapshot — or returns null when it is unreadable, empty,
 * or no longer *relevant*: a grid whose final programme has already ended
 * cannot answer "what's on air" or render any upcoming day, so it is treated
 * exactly like no snapshot at all. Backends with native expiry (Redis EXAT)
 * drop the key at the same moment; this check covers the ones without.
 */
export function deserializeSchedule(raw: string, now: number): ScheduleSnapshot | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const snap = parsed as Record<string, unknown>;
  if (typeof snap.fetchedAt !== "number" || !Array.isArray(snap.programmes)) return null;
  const programmes = snap.programmes
    .map(programmeFromWire)
    .filter((p): p is Programme => p !== null)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const horizon = scheduleHorizon(programmes);
  if (horizon === null || horizon <= now) return null;
  // A channel-only snapshot may cover an outage, but must not suppress the
  // first fetch of television listings after an upgrade.
  return { fetchedAt: snap.version === 2 ? snap.fetchedAt : 0, programmes };
}

const ESCAPES: Record<string, string> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  "0": "\0",
};

/**
 * Parses one value of the JS-literal subset the schedule uses: single- or
 * double-quoted strings with backslash escapes, numbers, arrays, objects
 * (quoted or bare keys), and null/booleans in both JSON and Python spellings.
 * Returns the value and the index just past it. Throws on anything else —
 * a partial schedule is worse than a loud failure.
 */
function parseLiteral(src: string, at: number): { value: unknown; end: number } {
  let i = at;

  const skipWs = () => {
    while (i < src.length && /\s/.test(src[i]!)) i++;
  };

  const fail = (what: string): never => {
    throw new Error(`schedule literal: expected ${what} at ${i} (…${JSON.stringify(src.slice(i, i + 30))})`);
  };

  const parseString = (): string => {
    const quote = src[i]!;
    i++;
    let out = "";
    while (i < src.length) {
      const c = src[i]!;
      if (c === "\\") {
        const next = src[i + 1]!;
        if (next === "u") {
          // Strict \uXXXX only — a malformed escape (or ES6 \u{...}) must
          // throw, not decode to garbage that a 30-minute cache then serves.
          const hex = src.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return fail("a \\uXXXX escape");
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else if (next === "x") {
          const hex = src.slice(i + 2, i + 4);
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) return fail("a \\xXX escape");
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        } else {
          out += ESCAPES[next] ?? next;
          i += 2;
        }
        continue;
      }
      if (c === quote) {
        i++;
        return out;
      }
      out += c;
      i++;
    }
    return fail("closing quote");
  };

  const parseValue = (): unknown => {
    skipWs();
    const c = src[i];
    if (c === undefined) return fail("a value");
    if (c === "'" || c === '"') return parseString();
    if (c === "[") {
      i++;
      const arr: unknown[] = [];
      skipWs();
      if (src[i] === "]") {
        i++;
        return arr;
      }
      for (;;) {
        arr.push(parseValue());
        skipWs();
        if (src[i] === ",") {
          i++;
          skipWs();
          if (src[i] === "]") {
            i++;
            return arr;
          }
          continue;
        }
        if (src[i] === "]") {
          i++;
          return arr;
        }
        return fail('"," or "]"');
      }
    }
    if (c === "{") {
      i++;
      const obj: Record<string, unknown> = {};
      skipWs();
      if (src[i] === "}") {
        i++;
        return obj;
      }
      for (;;) {
        skipWs();
        let key: string;
        if (src[i] === "'" || src[i] === '"') key = parseString();
        else {
          const m = /^[\w$]+/.exec(src.slice(i));
          if (!m) return fail("an object key");
          key = m[0];
          i += m[0].length;
        }
        skipWs();
        if (src[i] !== ":") return fail('":"');
        i++;
        obj[key] = parseValue();
        skipWs();
        if (src[i] === ",") {
          i++;
          skipWs();
          if (src[i] === "}") {
            i++;
            return obj;
          }
          continue;
        }
        if (src[i] === "}") {
          i++;
          return obj;
        }
        return fail('"," or "}"');
      }
    }
    const word = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|null|true|false|None|True|False)/.exec(src.slice(i));
    if (!word) return fail("a value");
    i += word[0].length;
    switch (word[0]) {
      case "null":
      case "None":
        return null;
      case "true":
      case "True":
        return true;
      case "false":
      case "False":
        return false;
      default:
        return Number(word[0]);
    }
  };

  const value = parseValue();
  return { value, end: i };
}

/**
 * Pulls the raw `window.schedule_response` array out of the page HTML.
 * The parser consumes exactly one balanced value, so nothing after the array
 * (the inline `.sort()` call, `window.show_urls`, …) needs to be delimited.
 */
export function extractScheduleArray(html: string): unknown[] {
  const m = /window\.schedule_response\s*=\s*/.exec(html);
  if (!m) throw new Error("schedule page: window.schedule_response assignment not found");
  const { value } = parseLiteral(html, m.index + m[0].length);
  if (!Array.isArray(value)) throw new Error("schedule page: schedule_response is not an array");
  return value;
}

const asString = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** Numbers, or the numeric strings the feed has historically sent instead. */
const asId = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return Number(v.trim());
  return null;
};

const asDate = (v: unknown): Date | null => {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * One raw record → one Programme, or null when it lacks the title/start/end
 * that make a slot placeable at all. Everything else degrades gracefully.
 */
export function normalizeProgramme(raw: unknown): Programme | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;

  const title = asString(r.ShowTitle);
  const start = asDate(r.StartDateTime);
  const end = asDate(r.EndDateTime);
  if (!title || !start || !end) return null;

  // ProgramDate is the grouping key the site's own date picker uses; the local
  // date prefix of StartDateTime is the same value when it goes missing.
  const date = asString(r.ProgramDate) ?? (r.StartDateTime as string).slice(0, 10);

  const presenters = (Array.isArray(r.Presenters) ? r.Presenters : [r.Presenters])
    .flatMap((p) => (typeof p === "string" ? p.split(",") : []))
    .map((p) => p.trim())
    .filter((p) => p !== "");

  const presenterSectionIds = [
    ...new Set(
      (Array.isArray(r.PresentersSectionIds) ? r.PresentersSectionIds : [r.PresentersSectionIds])
        .map(asId)
        .filter((id): id is number => id !== null),
    ),
  ];

  const image = asString(r.ShowImage)?.replace(/&{2,}/g, "&") ?? null;

  return {
    source: "gbnews",
    date,
    start,
    end,
    title,
    type: asString(r.ShowType) ?? "",
    image,
    presenters,
    description: asString(r.Description) ?? "",
    showSectionId: asId(r.ShowSectionId),
    presenterSectionIds,
  };
}

/** The full pipeline: page HTML → normalised programmes, sorted by start. */
export function parseSchedulePage(html: string): Programme[] {
  return extractScheduleArray(html)
    .map(normalizeProgramme)
    .filter((p): p is Programme => p !== null)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** The programme on air at `when` — start inclusive, end exclusive. */
export function onAirAt(programmes: readonly Programme[], when: Date = new Date()): Programme | undefined {
  return broadcastsAt(programmes, when.getTime()).onAir;
}

/** Every programme the site would list under one `YYYY-MM-DD` picker date. */
export function programmesOn(programmes: readonly Programme[], date: string): Programme[] {
  return programmes.filter((p) => p.date === date);
}

async function fetchPage(url: string, timeoutMs: number): Promise<string> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: "text/html" },
  });
  if (!res.ok) throw new Error(`${url} responded ${res.status}`);
  return res.text();
}

/** Either source may answer independently. If both fail, the supplier
 * retains the last full grid and retries rather than caching an empty day. */
export async function fetchSchedule(timeoutMs = 15_000, previous: Programme[] = []): Promise<Programme[]> {
  const [guide, channel] = await Promise.allSettled([
    fetchPage(listings.tvweek.url, timeoutMs).then(parseTvListings),
    fetchPage(SCHEDULE_URL, timeoutMs).then(parseSchedulePage),
  ]);
  if (guide.status === "rejected") console.warn("TV listings unavailable:", guide.reason);
  if (channel.status === "rejected") console.warn("GB News metadata unavailable:", channel.reason);
  const rows = guide.status === "fulfilled" ? guide.value : [];
  const metadata = channel.status === "fulfilled" ? channel.value : [];
  if (!rows.length && !metadata.length) throw new Error("No usable broadcast listings");
  return tvSchedule(rows, metadata, previous);
}
