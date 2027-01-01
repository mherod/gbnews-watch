import { expect, test } from "bun:test";
import { programmeHints } from "./programme-hints";
import { computeTrends, mergeStickyTrends, termRegex, type StickyEntry } from "./trending";
import type { CaptionLine } from "./wire";

const now = Date.parse("2027-01-01T17:00:20Z");
const time = (age: number) => new Date(now - age * 1000).toISOString();
const cue = (text: string, age = 0): CaptionLine => ({ text, at: time(age) });
const posts = (...bodies: string[]) => bodies.map((body, i) => ({
  body, postedAt: time(5), authorUuid: String(i),
}));
const rank = (comments: ReturnType<typeof posts>, ...captions: CaptionLine[]) =>
  computeTrends(comments, now, { minTrends: 0, limit: 12, captions });

test("a named subject wins a tie without borrowing mentions or overwhelming a broader discussion", () => {
  const comments = posts("EU", "EU", "NHS", "NHS", "BBC", "BBC", "BBC");
  const baseline = rank(comments);
  expect(baseline.map(t => t.word)).toEqual(["BBC", "EU", "NHS"]);
  const ranked = rank(comments, cue("The NHS, the NHS and the NHS"));
  expect(ranked.map(t => t.word)).toEqual(["BBC", "NHS", "EU"]);
  expect(ranked[1]).toMatchObject({ recent: 2, authors: 2, prior: 0, caption: { at: now } });
  expect(ranked[1]!.score).toBeCloseTo(baseline[2]!.score * 1.25);
  expect(ranked[2]).toEqual(baseline[1]);
  expect(computeTrends(comments, now, { captions: [cue("NHS")], limit: 2 }).map(t => t.word))
    .toEqual(["BBC", "NHS"]);
});

test("subtitles alone, filler, and one viewer repeating a topic cannot make a trend", () => {
  const lines = [cue("Use the NHS", 6), cue("How far can the NHS go?")];
  const repeated = posts("NHS", "NHS").map(c => ({ ...c, authorUuid: "same" }));
  for (const rows of [[], posts("NHS"), repeated, posts("use", "uses", "far", "Far")]) {
    expect(rank(rows, ...lines)).toEqual([]);
    expect(computeTrends(rows, now, { captions: lines })).toEqual(computeTrends(rows, now));
  }
});

test("the server never boosts greetings, reactions or station idents hidden by the dashboard", () => {
  const comments = posts("feel", "feel", "GB News", "GB News", "morning", "morning");
  const speech = [cue("Good morning, how do you feel?", 4), cue("A morning on GB News, I feel")];
  expect(rank(comments, ...speech)).toEqual(rank(comments));
});

test("spoken aliases use the same identity and case checks as the comments", () => {
  const comments = posts("Cristo", "Christo", "Tories", "Conservative", "Reform", "Reform UK");
  const ranked = rank(comments, cue("Cristo Foufas on Tory plans to reform the service"));
  expect(ranked.filter(t => t.caption).map(t => t.word).sort()).toEqual(["Conservative", "Cristo Foufas"]);
  const host = ranked.find(t => t.word === "Cristo Foufas")!;
  expect(host.recent).toBe(2);
  expect(comments.filter(c => termRegex(host.word, host.pattern).test(c.body))).toHaveLength(2);
  expect(ranked.find(t => t.word === "Conservative")?.caption?.excerpt).toEqual({
    before: "Cristo Foufas on ", match: "Tory", after: " plans to reform the service",
  });
});

test("the excerpt follows the latest matching words, even across multiple subtitle lines", () => {
  const [topic] = rank(posts("EU", "EU"),
    cue("EU leaders met yesterday.", 13), cue("Next, the European", 7),
    cue("Union has agreed", 4), cue("a deal. Now the weather."));
  expect(topic?.caption).toMatchObject({
    at: now - 4000, excerpt: { before: "Next, the ", match: "European Union", after: " has agreed a deal." },
  });
  const [phrase] = rank(posts("cost of living", "cost of living"),
    cue("How has the cost", 6), cue("of", 3), cue("living changed?"));
  expect(phrase?.caption?.excerpt).toEqual({ before: "How has the ", match: "cost of living", after: " changed?" });
});

test("excerpts stop at a break, a speaker change or a stripped link", () => {
  const [topic] = rank(posts("NHS", "NHS"),
    cue("from the previous segment", 55), cue("More NHS staff", 12), cue("after the break"));
  expect(topic?.caption?.excerpt).toEqual({ before: "More ", match: "NHS", after: " staff" });
  const [alias] = rank(posts("Cristo", "Christo"),
    cue("Another speaker >> It's Christo’s turn https://example.com/ end of show"));
  expect(alias?.caption?.excerpt).toEqual({ before: "It's ", match: "Christo’s", after: " turn" });
});

test("long excerpts leave room for several subtitle lines on both sides, cut at whole words", () => {
  const [topic] = rank(posts("railways", "railways"), cue("the railways", 5),
    cue("earlier ".repeat(20) + "railway " + "passengers ".repeat(20)));
  const excerpt = topic!.caption!.excerpt;
  expect(excerpt.match).toBe("railway");
  expect(excerpt.before).toMatch(/^… (earlier )+$/);
  expect(excerpt.after).toMatch(/^( passengers)+ …$/);
  for (const side of [excerpt.before, excerpt.after]) {
    expect(side.length).toBeGreaterThan(120);
    expect(side.length).toBeLessThanOrEqual(140);
  }
});

test("a mention at a sentence edge includes the neighbouring thought on that side only", () => {
  const comments = posts("NHS", "NHS");
  const lead = cue("This was announced yesterday. Who will pay for the extra appointments?", 6);
  const mention = cue("The NHS.", 3);
  const follow = cue("It has set aside funds for weekend clinics. Call us with your views.");
  const [live] = rank(comments, lead, mention);
  const [updated] = rank(comments, lead, mention, follow);
  const initial = { before: "Who will pay for the extra appointments? The ", match: "NHS", after: "." };
  expect(live?.caption?.excerpt).toEqual(initial);
  expect(updated?.caption?.excerpt).toEqual({
    ...initial, after: ". It has set aside funds for weekend clinics.",
  });
  expect(updated?.caption?.at).toBe(now - 3000);
  expect(updated?.score).toBe(live?.score);
});

test("extra sentence context never crosses speakers, pauses or removed links", () => {
  const comments = posts("BBC", "BBC");
  for (const lines of [
    [cue("Previously on the programme.", 20), cue("BBC news.", 10), cue("Back in the studio.")],
    [cue("An earlier speaker. >> BBC news. >> Another speaker.")],
    [cue("Find details at https://example.org BBC news. https://example.org Read more.")],
  ]) {
    expect(rank(comments, ...lines)[0]?.caption?.excerpt).toEqual({ before: "", match: "BBC", after: " news." });
  }
});

test("a complete phrase can span adjacent cues, but cannot jump punctuation, a link or a break", () => {
  const comments = posts("energy bills", "energy bills");
  const before = rank(comments);
  expect(rank(comments, cue("Our energy", 3), cue("bill is rising"))[0]?.caption?.at).toBe(now);
  const longer = posts("cost of living", "cost of living");
  expect(rank(longer, cue("the cost", 6), cue("of", 3), cue("living crisis"))[0]?.caption?.at).toBe(now);
  for (const lines of [
    [cue("energy. Bills")], [cue("energy", 35), cue("bills")],
    [cue("Energy costs and other bills")], [cue("https://example.org/energy/bills")],
  ]) expect(rank(comments, ...lines)).toEqual(before);
});

test("single words need independent lines, not a stutter or a replayed cue", () => {
  const comments = posts("railways", "railways");
  const first = cue("a railway, railway!", 6);
  const baseline = rank(comments);
  expect(rank(comments, first, first)).toEqual(baseline);
  expect(rank(comments, first, cue(first.text))).toEqual(baseline);
  expect(rank(comments, first, cue("A railway railway."))).toEqual(baseline);
  const ranked = rank(comments, first, cue("our railways"));
  expect(ranked[0]?.caption?.at).toBe(now);
  expect(ranked[0]!.score).toBeCloseTo(baseline[0]!.score * 1.15);
});

test("support fades, expires, and never outlives the fresh topic in the sticky row", () => {
  const comments = posts("EU", "EU");
  const baseline = rank(comments);
  const fresh = rank(comments, cue("European Union"));
  const fading = rank(comments, cue("EU", 60));
  expect(fading[0]!.score).toBeGreaterThan(baseline[0]!.score);
  expect(fading[0]!.score).toBeLessThan(fresh[0]!.score);
  expect(rank(comments, cue("EU", 120), cue("EU", -2), { text: "EU", at: "bad" })).toEqual(baseline);
  const sticky = new Map<string, StickyEntry>();
  expect(mergeStickyTrends(fresh, sticky, now)).toEqual(fresh);
  expect(mergeStickyTrends([], sticky, now + 125_000)).toEqual(baseline);
});

test("a handover cuts off old subtitles and old votes, and guide and captions cannot stack", () => {
  const programme = programmeHints({
    title: "Evening Live", date: "2027-01-01", start: time(20), end: time(-3600),
    presenters: ["Cristo Foufas"], type: "Live", description: "", image: null,
    showSectionId: null, presenterSectionIds: [],
  }, []);
  const comments = posts("Christo", "Cristo");
  const run = (captions: CaptionLine[]) => computeTrends(comments, now, { programme, captions })[0]!;
  const both = run([cue("Cristo")]);
  expect(both.hint).toBe("Presenter");
  expect(both.caption?.at).toBe(now);
  expect(both.score).toBeCloseTo(rank(comments)[0]!.score * 1.25);
  expect(run([cue("Cristo", 22)])).toEqual(run([]));
  comments[0]!.postedAt = time(25);
  expect(run([cue("Cristo")])).toEqual(run([]));
});
