import type { Programme } from "./schedule";

type Listing = Pick<Programme, "start" | "end" | "title">;
const ukDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London" });

// HTMLRewriter gives us encoded text, sometimes split across multiple chunks.
function titleText(text: string) {
  const named: Record<string, string> = { amp: "&", apos: "'", quot: '"', lt: "<", gt: ">", nbsp: " " };
  return text.replace(/&(amp|apos|quot|lt|gt|nbsp|#\d+|#x[\da-f]+);/gi, (entity, name: string) => {
    if (name[0] !== "#") return named[name.toLowerCase()] ?? entity;
    const code = Number(name.slice(1).replace(/^x/i, "0x"));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  }).trim();
}

/** The guide's data-s and data-e are epoch seconds. Neither the displayed
 * local hour nor the broadcast day (which starts at 06:00) identifies a date. */
export function parseTvListings(html: string): Listing[] {
  const rows: Listing[] = [];
  const selector = "li.prog[data-s][data-e]";
  new HTMLRewriter()
    .on(selector, {
      element(el) {
        rows.push({
          start: new Date(Number(el.getAttribute("data-s")) * 1000),
          end: new Date(Number(el.getAttribute("data-e")) * 1000),
          title: "",
        });
      },
    })
    .on(selector + " .prog-title", {
      text(chunk) { rows[rows.length - 1]!.title += chunk.text; },
    })
    .transform(html);
  return rows
    .map(row => ({ ...row, title: titleText(row.title) }))
    .filter(row => row.title && +row.start > 0 && row.end > row.start)
    .sort((a, b) => +a.start - +b.start);
}

const overlaps = (a: Listing, b: Listing) => a.start < b.end && b.start < a.end;
const key = (title: string) => title.toLowerCase().replace(/\s+replay$/, "").replace(/[^\p{L}\p{N}]/gu, "");

/**
 * TVWeek owns the TV slot. GB News supplies richer metadata only for the same
 * programme during that slot. In particular, never attribute a special to
 * the host of an earlier show whose published end time ran over.
 */
export function tvSchedule(listings: Listing[], channel: Programme[], previous: Programme[] = [], now = Date.now()): Programme[] {
  const tv: Programme[] = [];
  for (const row of listings) {
    if (tv.some(slot => overlaps(slot, row))) continue;
    const title = key(row.title);
    const match = channel.find(p => overlaps(p, row) && key(p.title) === title)
      ?? previous.find(p => overlaps(p, row) && key(p.title) === title);
    const replay = /\s+replay$/i.test(row.title);
    tv.push({
      source: "tvweek",
      date: ukDate.format(row.start),
      start: row.start,
      end: row.end,
      title: row.title.replace(/\s+replay$/i, ""),
      type: replay ? "Replay" : match?.type ?? "",
      image: match?.image ?? null,
      presenters: match?.presenters ?? [],
      description: match?.description ?? "",
      showSectionId: match?.showSectionId ?? null,
      presenterSectionIds: match?.presenterSectionIds ?? [],
    });
  }
  // A refresh after midnight may start at breakfast, while the previous
  // day's last show is still on. Also covers a temporary TV guide outage.
  for (const slot of previous) {
    if (slot.source === "tvweek" && +slot.end > now && !tv.some(row => overlaps(row, slot))) tv.push(slot);
  }
  tv.sort((a, b) => +a.start - +b.start);
  // Keep the channel's extended schedule and fill any gaps in a partial
  // listing. An overlong channel slot must stop when TV coverage begins.
  const fallback = channel.length ? channel : previous.filter(p => p.source !== "tvweek");
  const outside: Programme[] = [];
  for (const p of fallback) {
    let start = p.start;
    for (const row of tv) {
      if (row.start >= p.end) break;
      if (row.end <= start) continue;
      if (start < row.start) outside.push({ ...p, start, end: row.start });
      start = row.end;
    }
    if (start < p.end) outside.push(start === p.start ? p : { ...p, start, date: ukDate.format(start) });
    else if (+p.start === +p.end) outside.push(p);
  }
  return [...outside, ...tv].sort((a, b) => +a.start - +b.start);
}
