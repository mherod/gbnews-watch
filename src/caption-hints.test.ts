import { expect, test } from "bun:test";
import { programmeHints } from "./programme-hints";
import {
  captionMentions, captionMentionsByTrend, computeTrends, createCaptionSearch, mergeStickyTrends,
  termRegex, type StickyEntry,
} from "./trending";
import { CAPTION_BUFFER, mergeCaptionHistory, type CaptionLine } from "./wire";

const now = Date.parse("2027-01-01T17:00:20Z");
const time = (age: number) => new Date(now - age * 1000).toISOString();
const cue = (text: string, age = 0): CaptionLine => ({ text, at: time(age) });
const posts = (...bodies: string[]) => bodies.map((body, i) => ({
  body, postedAt: time(5), authorUuid: String(i),
}));
const rank = (comments: ReturnType<typeof posts>, ...captions: CaptionLine[]) =>
  computeTrends(comments, now, { minTrends: 0, limit: 12, captions });
const listing = (age: number) => programmeHints({
  title: "Evening Live", date: "2027-01-01", start: time(age), end: time(-3600),
  presenters: ["Cristo Foufas"], type: "Live", description: "", image: null,
  showSectionId: null, presenterSectionIds: [],
}, [])!;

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

test("the Lis timeline preserves the spoken variants and skips ordinary lists", () => {
  const lines = [
    cue("Joining us is Jonathan", 730), cue("List from the studio.", 727),
    cue("Liss disagrees.", 52), cue("List is back.", 30),
    cue("The waiting list is growing.", 12), cue("List of speakers.", 4),
  ];
  const [guest] = rank(posts("Lis", "Liss"), ...lines);
  expect(guest).toMatchObject({ word: "Jonathan Lis", recent: 2, caption: { at: now - 30_000 } });
  expect(captionMentions(guest!.caption!, lines, listing(900)).map(m => m.excerpt.match))
    .toEqual(["Jonathan List", "Liss", "List"]);
});

test("the on-air history combines guest spellings and titles without changing the quotes", () => {
  const lines = [
    cue("Welcome Tobias", 790), cue("Elwood to the studio.", 787), cue("Ellwood is here.", 450),
    cue("President Trump spoke.", 66), cue("Donald J. Trump also said so.", 45),
    cue("Mr. Trump and Trump.", 29), cue("Ivanka Trump arrived.", 16),
    cue("He held a trump card.", 10), cue("Donald Trump Jr. is next.", 4),
  ];
  const ranked = rank(posts("Tobias Ellwood", "Elwood", "Trump", "President Trump"), ...lines);
  const history = captionMentionsByTrend(ranked, lines, listing(900));
  expect(history.get("Tobias Ellwood")?.map(m => m.excerpt.match)).toEqual(["Tobias Elwood", "Ellwood"]);
  expect(history.get("Donald Trump")?.map(m => m.excerpt.match)).toEqual(["President Trump", "Donald J. Trump", "Trump"]);
  expect(ranked.find(t => t.word === "Donald Trump")?.caption?.at).toBe(now - 29_000);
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

test("browsing includes older aliases and split phrases once per broadcast time, without extra votes", () => {
  const comments = posts("EU", "EU");
  const live = cue("The EU voted twice. The EU backed the deal.");
  const lines = [
    cue("Trade with the European", 303), cue("Union will change.", 300),
    cue("The EU met yesterday.", 52), cue("the EU met yesterday!", 49), live,
  ];
  const [trend] = rank(comments, ...lines);
  expect(trend).toEqual(rank(comments, live)[0]!);
  const caption = trend!.caption!;
  expect(captionMentions(caption, lines)).toEqual([
    { at: now - 300_000, excerpt: { before: "Trade with the ", match: "European Union", after: " will change." } },
    { at: now - 52_000, excerpt: { before: "The ", match: "EU", after: " met yesterday." } },
    { at: now, excerpt: caption.excerpt },
  ]);
  expect(captionMentions(caption, [])).toEqual([{ at: now, excerpt: caption.excerpt }]);
});

test("each subtitle count matches its browsable times before opening any preview", () => {
  const live = [cue("Cristo is here.", 40), cue("The EU will vote.", 18), cue("The EU and NHS today.")];
  const trends = rank(posts("EU", "EU", "NHS", "NHS", "NHS", "Cristo", "Christo", "BBC", "BBC"), ...live);
  const history = mergeCaptionHistory([
    cue("BBC News.", 350), cue("Christo is back.", 320), cue("The European", 253),
    cue("Union agreed.", 250), ...live,
  ], live, now);
  const row = captionMentionsByTrend(trends, history);
  expect(row.get("EU")).toHaveLength(3);
  expect(row.get("NHS")).toHaveLength(1);
  expect(row.get("Cristo Foufas")).toHaveLength(2);
  expect(row.has("BBC")).toBe(false); // Older speech cannot give a trend a new icon.
  for (const { word, caption } of trends) {
    if (caption) expect(row.get(word)).toEqual(captionMentions(caption, history));
  }
  expect(trends.find(t => t.word === "NHS")?.recent).toBe(3);
  expect(trends.find(t => t.word === "EU")?.recent).toBe(2);
});

test("the fallback without a programme includes the confirmed match and tracks arrivals and expiry", () => {
  const live = cue("A vote in the EU.");
  const trends = rank(posts("EU", "EU"), live);
  const count = (lines: CaptionLine[]) => captionMentionsByTrend(trends, lines).get("EU")?.length;
  expect(count([])).toBe(1);
  const history = mergeCaptionHistory([cue("EU plans.", 599), live], [live], now);
  expect(count(history)).toBe(2);
  const updated = mergeCaptionHistory(history, [cue("An EU delegate.", -1)], now + 1000);
  expect(captionMentionsByTrend(trends, updated).get("EU")?.map(m => m.at)).toEqual([now, now + 1000]);
  expect(count(mergeCaptionHistory(updated, [cue("EU leaders.", -10)], now + 10_000))).toBe(3);
});

test("mentions from the opening return for a late discussion without affecting votes or ranking", () => {
  const programme = listing(5400);
  const history = [
    cue("BBC and Cristo last hour.", 5401), cue("Christo opens the show.", 5400),
    cue("The European", 4803), cue("Union is meeting today.", 4800),
    cue("The BBC had a report.", 4200), cue("We welcome Cristo.", 3600),
    cue("The EU has voted.", 1800), cue("A railway line.", 1200),
  ];
  const comments = posts("EU", "EU", "BBC", "BBC", "Cristo", "Christo", "railway", "railway");
  const trends = computeTrends(comments, now, { limit: 10, programme, captions: history });
  expect(trends).toEqual(computeTrends(comments, now, { limit: 10, programme }));
  const row = captionMentionsByTrend(trends, history, programme);
  expect(row.get("Cristo Foufas")?.map(m => m.excerpt.match)).toEqual(["Christo", "Cristo"]);
  expect(row.get("EU")?.map(m => m.at)).toEqual([now - 4800_000, now - 1800_000]);
  expect(row.get("EU")?.[0]?.excerpt.match).toBe("European Union");
  expect(row.get("BBC")).toHaveLength(1);
  expect(row.has("railway")).toBe(false);
  expect(captionMentionsByTrend(trends, [...history, cue("Our railways need work.", 900)], programme)
    .get("railway")).toHaveLength(2);
  expect(captionMentionsByTrend([{ word: "BBC", weak: true, authors: 1 }], history, programme).size).toBe(0);
});

test("a stale live match and late backfill cannot leak through the programme boundary", () => {
  const previous = cue("Our EU report.", 30);
  const trends = rank(posts("EU", "EU"), previous);
  const programme = listing(20);
  expect(trends[0]!.caption).toBeDefined();
  expect(captionMentionsByTrend(trends, [previous], programme).size).toBe(0);
  const current = cue("EU talks.", 20);
  expect(captionMentionsByTrend(trends, [previous, current], programme).get("EU")?.map(m => m.at))
    .toEqual([programme.start]);
});

test("a whole programme phrase takes precedence over broad fragments from the topic map", () => {
  const lines = [
    cue("We must lower energy bills.", 4800), cue("The energy", 4603), cue("bills arrived.", 4600),
    cue("Energy production.", 1800), cue("On the energy industry.", 30), cue("Wind energy."),
  ];
  const [energy] = rank(posts("energy", "energy"), ...lines);
  expect(energy!.caption?.topic.toLowerCase()).toBe("energy");
  const trend = { ...energy!, word: "energy bills", captionAliases: ["energy"] };
  const row = captionMentionsByTrend([trend], lines, listing(5400));
  expect(row.get("energy bills")?.map(m => m.excerpt.match)).toEqual(["energy bills", "energy bills"]);
});

test("a replay with a slightly shifted timestamp does not add a second live match to the archive", () => {
  const programme = listing(3600);
  const live = cue("The NHS responded.");
  const older = cue(live.text, 0.067);
  const trends = rank(posts("NHS", "NHS"), live);
  const history = mergeCaptionHistory([older], [live], now, programme);
  const times = captionMentionsByTrend(trends, history, programme).get("NHS")?.map(m => m.at);
  expect(times).toEqual([now - 67]);
});

test("cached programme searches preserve phrases and context across blocks, corrections and new topics", () => {
  const search = createCaptionSearch();
  const programme = listing(7200);
  const lines = Array.from({ length: 601 }, (_, i) => cue("This is line " + i + " of the discussion", 1800 - i * 3));
  lines[0]!.text = "The BBC opened this evening.";
  lines[191]!.text = "An update from the European";
  lines[192]!.text = "Union on the talks.";
  lines[383]!.text = "We asked the BBC";
  lines[384]!.text = "BBC for a statement.";
  lines[575]!.text = "The cost of";
  lines[576]!.text = "living is rising.";
  const topics = [{ word: "BBC" }, { word: "EU" }, { word: "cost of living" }];
  const compare = (history: CaptionLine[], trends = topics) => {
    const cached = captionMentionsByTrend(trends, history, programme, search);
    expect(cached).toEqual(captionMentionsByTrend(trends, history, programme));
    return cached;
  };
  for (const n of [191, 192, 193, 201, 384, 391, 576, 577]) compare(lines.slice(0, n));
  const row = compare(lines);
  expect(row.get("BBC")).toHaveLength(2);
  expect(row.get("EU")?.[0]?.excerpt.match).toBe("European Union");
  expect(row.get("cost of living")).toHaveLength(1);
  lines[0] = cue("An NHS update.", 1800);
  expect(compare(lines).get("BBC")).toHaveLength(1);
  expect(compare(lines, [{ word: "NHS" }]).get("NHS")).toHaveLength(1);
  expect(captionMentionsByTrend(topics, lines, listing(10), search).size).toBe(0);
});

test("the first single-word mention is browsable only once two recent lines corroborate it", () => {
  const comments = posts("railways", "railways");
  const earlier = cue("Plans for the railway.", 220);
  const first = cue("We need more railways.", 50);
  const last = cue("That railway runs through town.");
  expect(rank(comments, earlier, last)).toEqual(rank(comments));
  const [topic] = rank(comments, first, last);
  const mentions = captionMentions(topic!.caption!, [earlier, first, last]);
  expect(mentions.map(m => m.excerpt.match)).toEqual(["railway", "railways", "railway"]);
});

test("an immediate replay counts once but the same words after a break have their own time", () => {
  const comments = posts("EU", "EU");
  const lines = [cue("In the EU.", 50), cue("In the EU!", 47), cue("In the EU.")];
  const [trend] = rank(comments, ...lines);
  expect(trend).toEqual(rank(comments, lines[0]!)[0]!);
  expect(captionMentions(trend!.caption!, lines).map(m => m.at)).toEqual([now - 50_000, now]);
});

test("a repeated word at a subtitle seam is one stop, but a new sentence is another", () => {
  const lines = [
    cue("We asked the BBC", 28), cue("BBC about the plans.", 25),
    cue("The reply came from the BBC.", 5), cue("BBC News will have more."),
  ];
  const [trend] = rank(posts("BBC", "BBC"), ...lines);
  const mentions = captionMentions(trend!.caption!, lines);
  expect(mentions.map(m => m.at)).toEqual([now - 25_000, now - 5_000, now]);
  expect(mentions[0]!.excerpt.match).toBe("BBC");
  expect(mentions[0]!.excerpt.after).toBe(" about the plans.");
});

test("backfill merges by time, keeps live corrections and discards stale, future or invalid lines", () => {
  const latest = cue("Live text");
  const history = mergeCaptionHistory([
    cue("Old version"), cue("Oldest", 599), cue("Stale", 600), cue("Future", -1), cue("", 8),
    { text: "Invalid", at: "bad" },
  ], [cue("Middle", 30), latest], now);
  expect(history).toEqual([cue("Oldest", 599), cue("Middle", 30), latest]);
  const many = Array.from({ length: CAPTION_BUFFER + 1 }, (_, i) => cue("Item " + i, i));
  const bounded = mergeCaptionHistory(many, [], now);
  expect(bounded).toHaveLength(CAPTION_BUFFER);
  expect(bounded.at(-1)).toEqual(many[0]!);
});

test("the mention list obeys entity disambiguation and speaker boundaries", () => {
  const lines = [cue("We should reform the timetable.", 160), cue("Old topic. >> Reform UK will speak. >> New topic.")];
  const [trend] = rank(posts("Reform", "Reform UK"), ...lines);
  expect(captionMentions(trend!.caption!, lines)).toEqual([
    { at: now, excerpt: { before: "", match: "Reform UK", after: " will speak." } },
  ]);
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
  const programme = listing(20);
  const comments = posts("Christo", "Cristo");
  const run = (captions: CaptionLine[]) => computeTrends(comments, now, { programme, captions })[0]!;
  const both = run([cue("Cristo")]);
  expect(both.hint).toBe("Presenter");
  expect(both.caption?.at).toBe(now);
  const history = [cue("Cristo in the last show.", 22), cue("Now Christo.", 19), cue("Cristo")];
  expect(captionMentions(both.caption!, history, programme).map(m => m.excerpt.match)).toEqual(["Christo", "Cristo"]);
  expect(both.score).toBeCloseTo(rank(comments)[0]!.score * 1.25);
  expect(run([cue("Cristo", 22)])).toEqual(run([]));
  comments[0]!.postedAt = time(25);
  expect(run([cue("Cristo")])).toEqual(run([]));
});
