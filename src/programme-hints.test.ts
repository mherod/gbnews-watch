import { expect, test } from "bun:test";
import { registerPresenterEntities } from "./entities";
import { canonicalizeTrends, emptyMemory, reinforceMemory } from "./memory";
import { discussedGuests, programmeHints } from "./programme-hints";
import type { WireProgramme } from "./schedule";
import { captionMentionsByTrend, computeTrends, termRegex } from "./trending";

const special: WireProgramme = {
  date: "2026-12-31", start: "2026-12-31T21:00:00Z", end: "2027-01-01T01:00:00Z",
  title: "New Year's Eve Live", type: "Live", image: null, presenters: [],
  description: "Join the GB News family for a celebratory special.",
  showSectionId: null, presenterSectionIds: [],
};
const now = Date.parse("2027-01-01T00:05:00Z");
const programme = programmeHints(special, [special])!;
const comments = (...lines: string[]) => lines.map((body, i) => ({
  id: String(i), author: "anonymous", authorUuid: "user-" + i, body, postedAt: new Date(now - i * 1000).toISOString(),
}));
const opts = { programme, limit: 12, minTrends: 0 };

test("the title groups its initials and apostrophe variants, once per post, also after midnight", () => {
  const forms = ["NYE", "New Year’s Eve", "new years eve", "NYE New Year's Eve"];
  const trends = computeTrends(comments(...forms), now, opts);
  expect(trends).toHaveLength(1);
  const t = trends[0]!;
  expect(t).toMatchObject({ word: "New Year's Eve", authors: 4, recent: 4, hint: "Programme title" });
  const re = termRegex(t.word, t.pattern);
  for (const form of forms) expect(re.test(form)).toBe(true);
  for (const other of ["nyet", "New year's day", "a new. Years Eve"]) expect(re.test(other)).toBe(false);
  expect(programme.resolve("nye")).toBe(t.word);
  expect(programme.resolve("New Year’s Eve")).toBe(t.word);
  expect(programme.resolve("new year")).toBeUndefined();
});

test("programme initials cannot turn ordinary words into mentions of the show", () => {
  const slot = { ...special, title: "Foreign Affairs Review" };
  const hints = programmeHints(slot, [slot])!;
  const lines = comments("so far", "too far", slot.title, slot.title);
  const ranked = computeTrends(lines, now, { ...opts, programme: hints });
  expect(ranked).toHaveLength(1);
  expect(ranked[0]).toMatchObject({ word: slot.title, recent: 2, authors: 2 });
  expect(hints.resolve("far")).toBeUndefined();
});

test("the guide cannot create topics or grant a solitary account a boost", () => {
  expect(computeTrends([], now, opts)).toEqual([]);
  const repeated = comments("NYE", "NYE").map((c, i) => ({ ...c, author: String(i), authorUuid: "same" }));
  expect(computeTrends(repeated, now, opts)).toEqual([]);
  const [weak] = computeTrends(repeated, now, { programme });
  expect(weak?.weak).toBe(true);
  expect(weak?.hint).toBeUndefined();
  const links = comments("https://host.test/NYE", "https://host.test/NYE");
  expect(computeTrends(links, now, opts)).toEqual([]);
});

test("a phrase shared with the title supports mixed case without turning GB News into a greeting", () => {
  const greetings = [
    "Happy New Year", "happy new year", "HAPPY NEW YEAR", "Happy new Year", "Happy New Year!",
    "happy New Year", "Happy New Year guys", "HAPPY NEW YEAR GUYS", "happy new YEAR", "Happy new year!",
  ];
  const lines = comments(...greetings, ...Array(9).fill("GB News"));
  const trends = computeTrends(lines, now, opts);
  const mem = emptyMemory(now);
  reinforceMemory(mem, lines, trends, now, { programme, onAir: special.title });
  const projected = canonicalizeTrends(mem, trends);
  expect(projected).toHaveLength(2);
  const reaction = projected.find(t => t.word.toLowerCase() === "happy new year")!;
  expect(reaction).toMatchObject({ recent: 10, authors: 10, hint: "Programme title" });
  expect(termRegex(reaction.word, reaction.pattern).test("GB News")).toBe(false);
  expect(projected.find(t => t.word === "GB News")?.recent).toBe(9);
  expect(programme.reason("news")).toBeUndefined();
});

test("the title breaks ties without displacing a broader discussion", () => {
  const lines = comments("puzzles", "puzzles", "NYE", "NYE", "trains", "trains", "trains");
  const ranked = computeTrends(lines, now, opts);
  expect(ranked.map(t => t.word)).toEqual(["trains", "New Year's Eve", "puzzles"]);
  expect(ranked[1]!.score).toBeCloseTo(1.25 * ranked[2]!.score);
  expect(ranked[2]!.hint).toBeUndefined();
});

test("only distinctive description vocabulary wins a gentle boost, even with reruns", () => {
  const slot = { ...special, description: "Join us for the latest news, railways and analysis." };
  const others = ["farms", "travel", "school", "sport"].map(topic =>
    ({ ...slot, description: "The latest news and analysis of " + topic }));
  const hints = programmeHints(slot, [slot, slot, slot, slot, ...others])!;
  const baseline = comments("railway", "railway", "hotels", "hotels", "analysis", "analysis");
  const ranked = computeTrends(baseline, now, { ...opts, programme: hints });
  expect(ranked[0]).toMatchObject({ word: "railway", authors: 2, recent: 2, hint: "Programme description" });
  expect(ranked[0]!.score).toBeCloseTo(1.1 * ranked[1]!.score);
  for (const word of ["news", "new", "join", "latest", "analysis", "family", "special"]) {
    expect(hints.reason(word)).toBeUndefined();
  }
});

test("aliases are local to a slot and cannot borrow votes across the boundary", () => {
  const atStart = { ...special, start: new Date(now).toISOString(), description: "Railways" };
  const local = programmeHints(atStart, [atStart]);
  const mixed = comments("railways", "railways");
  expect(computeTrends(mixed, now, { ...opts, programme: local })[0]?.hint).toBeUndefined();
  const old = comments("NYE", "NYE").map(c => ({ ...c, postedAt: new Date(now - 10_000).toISOString() }));
  const expiry = programmeHints({ ...special, end: new Date(now).toISOString() }, []);
  for (const p of [local, expiry, programmeHints(undefined, [])]) {
    expect(computeTrends(old, now, { ...opts, programme: p })).toEqual(computeTrends(old, now, { minTrends: 0 }));
  }
  expect(computeTrends(old, now, opts)[0]?.hint).toBe("Programme title");
  expect(computeTrends(old, now)[0]?.word).toBe("NYE");
});

test("first names are scoped to the billed presenter and never conflate co-hosts or known full names", () => {
  const presenters = ["Alex Testone", "Ellie Testtwo", "Will Testthree", "Christopher Testfour"];
  const hints = programmeHints({ ...special, presenters }, [])!;
  const lines = comments("Alex", "Alex Testone", "Ellie", "Ellie Testtwo", "Christopher Hope", "Christopher Hope");
  const ranked = computeTrends(lines, now, { ...opts, programme: hints });
  expect(ranked).toHaveLength(3);
  for (const name of presenters.slice(0, 2)) {
    const t = ranked.find(t => t.word === name)!;
    expect(t).toMatchObject({ hint: "Presenter", recent: 2 });
    expect(termRegex(t.word, t.pattern).test(name.split(" ")[0]!)).toBe(true);
  }
  expect(ranked.find(t => t.word === "Christopher Hope")?.hint).toBeUndefined();
  expect(hints.resolve("Will")).toBeUndefined();
  const shared = programmeHints({ ...special, presenters: ["Alex Testone", "Alex Testtwo"] }, [])!;
  expect(shared.resolve("Alex")).toBeUndefined();
});

test("a billed presenter keeps their curated aliases and their own mention count", () => {
  const hints = programmeHints({ ...special, presenters: ["Cristo Foufas"] }, [])!;
  const ranked = computeTrends(comments("Christo", "Cristo Foufas", "Christo and Cristo"), now, { ...opts, programme: hints });
  expect(ranked).toHaveLength(1);
  expect(ranked[0]).toMatchObject({ word: "Cristo Foufas", hint: "Presenter", recent: 3 });
  expect(termRegex(ranked[0]!.word, ranked[0]!.pattern).test("Christo")).toBe(true);
});

test("a schedule spelling cannot split the guest or register his first name globally", () => {
  registerPresenterEntities(["Jonathan List"]);
  const hints = programmeHints({ ...special, presenters: ["Jonathan List"] }, [])!;
  const rows = comments("Jonathan", "Liss", "Jonathan List", "Lis", "the waiting list");
  const trends = computeTrends(rows, now, { ...opts, programme: hints });
  const [guest] = canonicalizeTrends(emptyMemory(now), trends);
  expect(guest).toMatchObject({ word: "Jonathan Lis", hint: "Presenter", recent: 4 });
  const filter = termRegex(guest!.word, guest!.pattern);
  expect(rows.filter(c => filter.test(c.body))).toHaveLength(4);
  expect(computeTrends(rows, now, opts).find(t => t.word === "Jonathan Lis")?.recent).toBe(3);
});

test("first-name spellings follow a confirmed guest across the feed and captions for one broadcast", () => {
  const rows = comments("Jonathan Lis", "Jonathon", "Johnathan", "Johnathon Liss", "Jonathan and Liss", "the list");
  const mem = emptyMemory(now);
  const guests = discussedGuests(special, mem, rows);
  expect(guests).toEqual(["Jonathan Lis"]);
  const [guest] = guests;
  const hints = programmeHints(special, [], guests)!;
  expect(hints.presenters).toEqual([]);
  expect(hints.resolve("Jonathon")).toBe(guest);
  const trends = computeTrends(rows, now, { ...opts, programme: hints });
  expect(trends).toHaveLength(1);
  const [person] = canonicalizeTrends(mem, trends);
  expect(person).toMatchObject({ word: guest, recent: 5, authors: 5 });
  expect(person!.hint).toBeUndefined();
  expect(rows.filter(c => termRegex(person!.word, person!.pattern).test(c.body))).toHaveLength(5);
  const cues = ["Jonathon, over to you.", "Thank you Jonathan.", "Now Jonathan Ross."].map((text, i) => ({
    text, at: new Date(now - (2 - i) * 60_000).toISOString(),
  }));
  expect(captionMentionsByTrend(trends, cues, hints).get(guest!)?.map(m => m.excerpt.match))
    .toEqual(["Jonathon", "Jonathan"]);
  reinforceMemory(mem, rows, trends, now, { programme: hints, onAir: hints.title });
  expect(discussedGuests(special, mem, [])).toEqual(guests);
  expect(discussedGuests({ ...special, start: new Date(now + 1).toISOString() }, mem, rows)).toEqual([]);
  expect(discussedGuests({ ...special, presenters: ["Jonathan Ross"] }, mem, rows)).toEqual([]);
  expect(discussedGuests(special, mem, comments("Also Jonathan Ross today"))).toEqual([]);
  expect(discussedGuests(special, emptyMemory(now), comments("Jonathan", "Jonathon"))).toEqual([]);
  const panel = programmeHints({ ...special, presenters: ["Jonathan Lis", "Jonathon Ross"] }, [])!;
  expect(panel.resolve("Jonathon")).toBeUndefined();
  expect(panel.resolve("Jonathan")).toBeUndefined();
});

test("one programme can establish multiple names and withdraw just the ambiguous one", () => {
  const rows = comments("Tobias Elwood", "Tobias", "Jonathan Lis", "Jonathon", "Donald J. Trump", "Donald");
  const names = discussedGuests(special, null, rows);
  expect(names).toEqual(["Jonathan Lis", "Tobias Ellwood", "Donald Trump"]);
  const hints = programmeHints(special, [], names)!;
  const re = termRegex("Donald Trump", hints.cues.get("Donald Trump")!.pattern);
  expect(re.test("Donald is back")).toBe(true);
  expect(re.test("Donald’s speech")).toBe(true);
  for (const text of ["Donald Trump Jr.", "Donald J. Trump, Jr.", "donald trump junior", "Donald Tusk", "Ivanka Trump"]) {
    expect(re.test(text)).toBe(false);
  }
  expect(discussedGuests(special, null, [...rows, ...comments("Tobias. Jonathan Lis agrees.")])).toEqual(names);
  const ranked = computeTrends(rows, now, { ...opts, programme: hints });
  expect(ranked.map(t => t.word).sort()).toEqual([...names].sort());
  for (const t of ranked) {
    expect(t.recent).toBe(2);
    expect(rows.filter(c => termRegex(t.word, t.pattern).test(c.body))).toHaveLength(2);
  }
  const competing = [...rows, ...comments("Donald Trump Jr. is speaking")];
  const remain = discussedGuests(special, null, competing);
  expect(remain).toEqual(["Jonathan Lis", "Tobias Ellwood"]);
  expect(programmeHints(special, [], remain)?.resolve("Donald")).toBeUndefined();
  expect(discussedGuests(special, null, comments("Tobias", "Donald", "Jonathon"))).toEqual([]);
});

test("a previous comment cannot teach a new programme's abbreviation or gain its attribution", () => {
  const mem = emptyMemory(now);
  const live = comments("NYE tonight", "New Year’s Eve");
  const old = { ...live[0]!, id: "old", body: "NYE before it starts", postedAt: "2026-12-31T20:59:50Z" };
  const trends = computeTrends(live, now, opts);
  reinforceMemory(mem, [old, ...live], trends, now, { programme, onAir: special.title });
  const node = mem.nodes["new year's eve"]!;
  expect(node.weight).toBe(2);
  expect(node.onAir?.[special.title]).toBe(2);
  mem.nodes["happy new year's eve"] = { ...node, label: "Happy New Year's Eve" };
  expect(canonicalizeTrends(mem, trends)[0]?.word).toBe("New Year's Eve");
});
