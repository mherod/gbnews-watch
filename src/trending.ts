/**
 * Surfacing words and two-word phrases that are surging in the live comment
 * stream. Pure and framework-free so it can be unit-tested; the UI calls
 * `computeTrends` on a short interval.
 */

import { BOILERPLATE_STEMS, ENTITIES, entityPattern, matchEntityAt, TOPIC_GAP } from "./entities";
import type { ProgrammeHints, ProgrammeReason } from "./programme-hints";
import { CAPTION_WINDOW_MS, recentCaptions, type CaptionLine } from "./wire";

export const STOPWORDS = new Set(
  ("the a an and or but if then than that this these those they them their there here "
    + "you your yours we our ours us he she him her his it its i me my mine "
    + "is are was were be been being am do does did doing have has had having "
    + "will would can could should shall may might must of to in on at by for with "
    + "from into over under out up down off about as so not no yes just like get got "
    + "since through throughout during until across against between within without among towards "
    + "one two all any some more most much many very too also even still now then when only "
    // Quantifiers, determiners and indefinite pronouns: breadth without a topic.
    // Stems only ("others" normalizes to "other"), since isContentWord tests the
    // stem — the hole "sometimes" slipped through.
    + "another other several few certain none both each either neither plenty "
    + "anyone everyone nobody somebody everybody anybody "
    // Prepositional/connective glue and a stock typo, all seen minting phrase
    // chips on the live board: "via Left", "motors etc", "teh price". "cent"
    // rides along with "per" — without its glue word it is a bare fragment.
    + "via per cent vs versus amid etc teh "
    + "what who whom which why how where whose because while after before again once "
    + "he's she's it's i'm you're they're we're don't didn't doesn't isn't aren't wasn't "
    + "can't won't wouldn't couldn't shouldn't i'd you'd he'd she'd we'd they'd i've you've we've they've "
    + "i'll you'll he'll she'll we'll they'll it'll that's there's here's what's let's "
    + "people country going think know say said want need make made good bad thing things "
    + "back way well own see look come came around really actually something someone "
    + "everything nothing anything please thanks thank yeah okay gonna wanna every always "
    + "never ever mean means give gives took take time long lot bit sure today tonight "
    + "probably maybe sometimes sometime quite pretty correct wrong agree agreed done says told tell let lets "
    // Frequency, emphasis and reactions recur across unrelated conversations.
    + "often usually rarely hardly almost nearly mostly especially simply exactly certainly clearly "
    + "obviously absolutely completely totally literally basically definitely surely perhaps indeed omg "
    + "allow allowed allowing continue continued continuing coming using try tried trying able "
    + "happen happened happening regarding "
    + "stand put keep keeps got getting such next else anyway already "
    + "cheers hello guys love loved loving funny haha amazing lovely brilliant great nice enjoy enjoying "
    // contraction stems left behind when a non-standard apostrophe splits the word
    + "doesn don didn isn aren wasn weren won wouldn couldn shouldn haven hasn hadn ain mustn "
    + "wont cant dont didnt doesnt isnt arent wasnt werent wouldnt couldnt shouldnt havent").split(/\s+/),
);

export interface CaptionMention {
  at: number;
  excerpt: { before: string; match: string; after: string };
}

export interface Trend {
  word: string;
  /** An independently recurring subject on air. Counts still describe real comments. */
  source?: "captions";
  recent: number;
  prior: number;
  score: number;
  /** Set for two-word phrases; the component words. */
  parts?: string[];
  /**
   * Regex-source alternation of every form this trend should highlight/filter
   * on — set for known entities so the "Conservative" chip still lights up
   * "Tory". Undefined for ordinary trends (they match their own word).
   */
  pattern?: string;
  /** Which part of the active listing helped rank this topic. */
  hint?: ProgrammeReason;
  /** The matched viewer topic can be shorter than the final label from memory.
   * Keep its unaided score so a lingering chip can shed the temporary lift. */
  caption?: CaptionMention & {
    topic: string;
    /** Other corroborated terms that memory resolved to this same trend. */
    related?: string[];
    baseScore: number;
  };
  /** Viewer terms folded into a longer label, even after the live boost fades. */
  captionAliases?: string[];
  /** Distinct viewer accounts. An on-air subject can have none. */
  authors?: number;
  /** Filler shown only to keep the row populated when little is trending; the UI mutes it. */
  weak?: boolean;
}

/** The fields `computeTrends` needs from a comment. */
export interface TrendInput {
  body: string;
  /** ISO timestamp of when the comment was posted. */
  postedAt: string;
  /** Distinct authors give a term breadth; one person can't manufacture a trend. */
  author?: string;
  authorUuid?: string;
  /** Engagement signals — a liked/replied-to comment lifts the words it uses. */
  likes?: number;
  replies?: number;
}

/**
 * Whole-word, case-insensitive matcher for filtering the feed by a trend. Pass
 * a trend's `pattern` (an alias alternation) to match every form of an entity —
 * so filtering by "Conservative" also catches "Tory".
 */
export function termRegex(term: string, pattern?: string): RegExp {
  const source = pattern ?? term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b(?:${source})\\b`, "i");
}

// Digit runs are tokens too: without them "Saturday 5" tokenises as just
// ["Saturday"], so it could never match "Saturday Five" — and the corpus's
// "channel 4" alias could never fire at all. Only *standalone* runs, though:
// "5th"/"5pm"/"70s" must not shed a bare "5" that mints a phantom "Saturday 5"
// trend whose own matcher can't find it in the source text.
export const TOPIC_TOKEN = /\p{L}[\p{L}\p{N}]*(?:['’][\p{L}\p{N}]+)*|(?<![\p{L}\p{N}])\p{N}+(?![\p{L}\p{N}])/gu;

/**
 * Written numbers folded to digits for *comparison* — "Saturday Five" and
 * "SATURDAY 5" are one topic. Deliberately three–twenty only: "one"/"two" are
 * stopwords (and would stop being if their stems became digits), and "zero"
 * belongs to Net Zero.
 */
const NUMBER_WORDS: Record<string, string> = {
  three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  ten: "10", eleven: "11", twelve: "12", thirteen: "13", fourteen: "14",
  fifteen: "15", sixteen: "16", seventeen: "17", eighteen: "18", nineteen: "19",
  twenty: "20",
};

const DIGIT_WORDS: Record<string, string> = Object.fromEntries(
  Object.entries(NUMBER_WORDS).map(([w, d]) => [d, w]),
);

/** Matches the digit runs `normalize` can produce from phrase stems. */
const PURE_DIGITS = /^\p{N}{1,4}$/u;

/**
 * Highlight/filter pattern for a phrase whose key contains a folded number, so
 * the "Saturday 5" chip lights up "Saturday Five" and "SATURDAY 5" alike.
 * Undefined when no number is involved — ordinary trends keep the cheap
 * match-own-word path.
 */
export function numberAwarePattern(key: string, display?: string): string | undefined {
  const words = key.split(" ");
  if (!words.some((w) => DIGIT_WORDS[w] !== undefined)) return undefined;
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const fromStems = words
    .map((w) => (DIGIT_WORDS[w] !== undefined ? `(?:${w}|${DIGIT_WORDS[w]}s?)` : esc(w)))
    .join("\\s+");
  // The chip must always match its own display spelling — the key holds stems,
  // and "Rugby Sevens" would otherwise show a count its filter can't reproduce.
  if (display && display.toLowerCase() !== key) return `${fromStems}|${esc(display)}`;
  return fromStems;
}

const URL_OR_NON_PROSE: RegExp[] = [
  // Full http/https URLs with query params/fragments
  /https?:\/\/\S+/gi,
  // www. links
  /\bwww\.\S+/gi,
  // Common bare domain links (e.g. youtube.com/watch?v=..., youtu.be/...)
  /\b[a-zA-Z0-9-]+\.(?:com|org|net|co\.uk|gov\.uk|io|tv|me|be|app|info|news|edu|co)(?:\/\S*)?\b/gi,
  // Email addresses
  /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi,
  // User mentions (@handle)
  /@[\w-]+/g,
  // HTML tags
  /<[^>]+>/g,
];

/**
 * Strips URLs, domain links, email addresses, and @handles from comment text,
 * replacing each with a punctuation break (" . "). This prevents URL fragments
 * (e.g. youtube, com, watch, opaque video IDs) from decomposing into tokens and
 * dominating the topic map, while also breaking any accidental bigram/phrase bridging.
 */
export function stripNonProse(body: string, boundary = " . "): string {
  let text = body;
  for (const re of URL_OR_NON_PROSE) {
    text = text.replace(re, boundary);
  }
  return text;
}

/**
 * Light stemmer: lowercases, drops a possessive/contraction "'s", and folds
 * common plurals so "toilet"/"toilets" and "party"/"parties" count as one. Not
 * a full Porter stemmer — just enough to stop obvious duplicates splitting a
 * trend, and it turns "there's" into the stopword "there".
 */
export function normalize(word: string): string {
  const s = word.toLowerCase().replaceAll("’", "'").replace(/'s$/, "");
  let stem = s;
  if (s.length > 4 && s.endsWith("ies")) stem = `${s.slice(0, -3)}y`;
  else if (s.length > 4 && /(?:s|x|z|ch|sh)es$/.test(s)) stem = s.slice(0, -2);
  else if (s.length > 3 && s !== "news" && s.endsWith("s") && !/(?:ss|us|is)$/.test(s)) stem = s.slice(0, -1);
  // Number fold last, so "fives" stems to "five" and lands on "5".
  return NUMBER_WORDS[stem] ?? stem;
}

// The detector tests stems, while some callers also test original words.
// Keep "always" and "alway" (and "cheers" and "cheer") out of both paths.
for (const word of [...STOPWORDS]) STOPWORDS.add(normalize(word));

// Keep these inside phrases (Big Ben, far right, land use, used cars).
// Isolated mentions must neither inflate the phrase nor crowd it out.
const phraseOnly = new Set((
  "big small little huge high low new old real same first last latest main " +
  "far farther further near left right better worse best worst less extra straight away " +
  "hundred thousand million billion " +
  "use used set talking start bring brought stay started went absolute interesting wonder"
).split(" ").map(normalize));
// When a name guard rejects a word ("the Trumps", "shopping list"), the
// ordinary word counter must not promote it back to the same person.
for (const { aliases } of ENTITIES) {
  for (const { text, guard } of aliases) if (guard && !text.includes(" ")) phraseOnly.add(normalize(text));
}

export function canStandAlone(stem: string) {
  return !STOPWORDS.has(stem) && !phraseOnly.has(stem) && !PURE_DIGITS.test(stem);
}

function isTopicPhrase(stems: string[]) {
  // In "use gas" the subject is gas. In "land use" both words matter.
  if (stems.length === 2 && (stems[0] === "use" || stems[1] === "far")) return false;
  return stems.some(canStandAlone);
}

/** Apply the current rules to labels saved by older versions of the detector.
 * A recognised phrase such as "Far left" can have two ambiguous parts. */
export function isTopicLabel(label: string) {
  return isTopicPhrase(label.split(/\s+/).map(normalize)) || !!entityPattern(label);
}

// Studio greetings and reactions are common on both sides of the broadcast.
// They should earn neither a caption boost nor a place in the topic controls.
const chat = new Set(("all best brilliant day evening enough everyone family feel great guys hello hi hope " +
  "live lol looking lovely mentioned missed morning news night please send show start thanks today tonight " +
  "watch watching wish wishes work year yes yesterday yoursay").split(" "));

export function usefulTopic(label: string) {
  const lower = label.toLowerCase();
  if (lower === "gb news" || !isTopicLabel(lower)) return false;
  return !chat.has(lower.split(/\s+/, 1)[0]!) && !/^(rid of|good (morning|evening|night))\b/.test(lower);
}

/** Capitalised but not SHOUTING — a rough proper-noun signal (names, places). */
export function isCapitalized(word: string): boolean {
  const first = word[0];
  return first !== undefined && first !== first.toLowerCase() && word !== word.toUpperCase();
}

/**
 * True when the match at `index` opens the comment or follows end-of-sentence
 * punctuation (closing quotes/brackets skipped). English capitalises there
 * regardless of noun-ness, so the position carries no proper-noun signal —
 * "Sometimes I wonder…" must not read as a name the way "blame Pinfold" does.
 */
export function isSentenceInitial(text: string, index: number): boolean {
  let i = index - 1;
  while (i >= 0 && /[\s"'""''()\[\]]/.test(text[i]!)) i--;
  if (i < 0) return true;
  return /[.!?…\n]/.test(text[i]!);
}

export const isContentWord = (stem: string) =>
  stem.length >= 3 && !STOPWORDS.has(stem) && !BOILERPLATE_STEMS.has(stem) && !/\d/.test(stem);

/**
 * A word allowed *inside* a phrase: a content word, or a short digit run so
 * "Saturday 5" can form. Digits still can't trend alone (isContentWord rejects
 * them, so years and counts stay out), and every phrase must contain at least
 * one true content word — checked at the call sites.
 */
export const isPhrasePart = (stem: string) => isContentWord(stem) || PURE_DIGITS.test(stem);
const bestForm = (forms: Map<string, number>) =>
  [...forms].sort((a, b) => b[1] - a[1])[0]?.[0];

interface Stat {
  /** Distinct authors who used the term in the recent window (breadth). */
  authors: Set<string>;
  /** Comments using it in the recent window. */
  recent: number;
  /** Comments using it in the prior window (for the surge factor). */
  prior: number;
  /** Recent comments where it appeared capitalised (proper-noun signal). */
  caps: number;
  /** Extra weight from likes/replies on the comments using it. */
  engagement: number;
  /** Original spellings seen, for display casing. */
  forms: Map<string, number>;
}

function statFor(map: Map<string, Stat>, key: string): Stat {
  let s = map.get(key);
  if (!s) map.set(key, (s = { authors: new Set(), recent: 0, prior: 0, caps: 0, engagement: 0, forms: new Map() }));
  return s;
}

function record(map: Map<string, Stat>, key: string, display: string, ctx: {
  isRecent: boolean;
  author: string;
  weight: number;
  cap: boolean;
}) {
  const s = statFor(map, key);
  if (ctx.isRecent) {
    s.recent += 1;
    s.engagement += ctx.weight;
    s.authors.add(ctx.author);
    if (ctx.cap) s.caps += 1;
    s.forms.set(display, (s.forms.get(display) ?? 0) + 1);
  } else {
    s.prior += 1;
  }
}

export interface TrendOptions {
  /** Window treated as "now". Wider = steadier, less flicker. */
  recentMs?: number;
  priorMs?: number;
  limit?: number;
  /** Always return this many when the window has enough distinct terms. */
  minTrends?: number;
  /**
   * Vocabulary from the current news cycle (RSS headlines). Terms found here
   * rank higher — the chat reacting to a story the channel is running is very
   * likely the real topic. Detection weight only; never rendered.
   */
  corpus?: { stems: ReadonlySet<string>; phrases: ReadonlySet<string> };
  /** Temporary title aliases, presenters and distinctive synopsis words. */
  programme?: ProgrammeHints;
  /** Speech can corroborate a viewer topic or introduce its own. It never adds votes. */
  captions?: readonly CaptionLine[];
  /** The shared viewer map uses only the corroboration, never independent speech. */
  captionTopics?: boolean;
}

function topicAt(tokens: string[], matches: RegExpExecArray[], i: number, programme?: ProgrammeHints) {
  const known = matchEntityAt(tokens, i, matches);
  const scheduled = programme?.match(tokens, matches, i);
  // A complete known name wins over another host's first name.
  return scheduled && (!known || scheduled.length > known.length) ? scheduled : known;
}

interface CaptionHit {
  at: number;
  start: number;
  end: number;
}

const CAPTION_SIDE_LIMIT = 140;

/** Keep the spoken form and enough of the surrounding thought to explain it.
 * At a sentence edge, borrow one sentence from the same stretch of speech. */
function captionExcerpt(body: string, { start, end }: CaptionHit) {
  const boundary = /…|>>/u;
  const sentence = /(?<=[.!?])\s+/u;
  const lead = body.slice(0, start).split(boundary).at(-1)!.trimStart().split(sentence);
  const tail = body.slice(end).split(boundary, 1)[0]!.trimEnd().split(sentence, 2);
  const nearEdge = (text: string) => (text.match(TOPIC_TOKEN)?.length ?? 0) < 2;
  let before = lead.at(-1)!;
  let after = tail[0]!;
  if (lead.length > 1 && nearEdge(before)) before = lead.slice(-2).join(" ");
  if (tail.length > 1 && nearEdge(after)) after = tail.join(" ");

  // Leave space for the ellipsis and drop partial words at the outer edges.
  const limit = CAPTION_SIDE_LIMIT - 1;
  return {
    before: before.length > CAPTION_SIDE_LIMIT ? "…" + before.slice(-limit).replace(/^\S*/, "") : before,
    match: body.slice(start, end),
    after: after.length > CAPTION_SIDE_LIMIT ? after.slice(0, limit).replace(/\S*$/, "") + "…" : after,
  };
}

/** Discover phrases only in the short live window. The programme archive
 * looks up selected terms, never mining hours of speech on each update. */
function indexCaptions(words: string[], lines: readonly CaptionLine[], purpose: "ranking" | "history", programme?: ProgrammeHints,
  discover = false) {
  const named = new Map<string, CaptionHit[]>();
  const spoken = new Map<string, CaptionHit[]>();
  const nameParts = new Set<string>();
  let body = "";
  // Each cue has one broadcast time. If a caption ends with the same
  // phrase the next one starts with, keep the text but offer one stop.
  const record = (index: Map<string, CaptionHit[]>, key: string, hit: CaptionHit) => {
    const hits = index.get(key) ?? [];
    const previous = hits.at(-1);
    const overlap = purpose === "history" && previous && previous.end + 1 === hit.start
      && body.slice(previous.start, previous.end).toLowerCase() === body.slice(hit.start, hit.end).toLowerCase();
    if (previous?.at === hit.at || overlap) hits.pop();
    hits.push(hit);
    index.set(key, hits);
  };
  const lastLine = new Map<string, string>();
  const stemKey = (label: string) => label.split(/\s+/).map(normalize).join(" ");
  const wanted = new Set(words.map(stemKey));
  // A sentence can wrap across several cues. Keep each cue's end offset so
  // a match gets the time of its final word, even when that word is an alias.
  const cues: { end: number; at: number; key: string }[] = [];
  for (const line of lines) {
    const prev = cues.at(-1);
    const at = Date.parse(line.at);
    if (programme && !(at >= programme.start && at < programme.end)) continue;
    const text = stripNonProse(line.text, " … ").trim();
    const key = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const gap = prev && at - prev.at > 6_000;
    // A replay is never extra evidence. Identical words spoken again after
    // a break are still a separate time a reader can visit.
    if (prev && (at <= prev.at || (key === prev.key && (!gap || purpose === "ranking")))) continue;
    if (prev) body += gap ? " … " : " ";
    body += text;
    cues.push({ end: body.length, at, key });
  }
  const matches = [...body.matchAll(TOPIC_TOKEN)];
  const tokens = matches.map(m => m[0]);
  const trail: string[] = [];
  let cueIndex = 0;
  for (let i = 0; i < tokens.length; i++) {
    const hit = topicAt(tokens, matches, i, programme);
    if (hit) i += hit.length - 1;
    const m = matches[i]!;
    while (m.index >= cues[cueIndex]!.end) cueIndex++;
    const cue = cues[cueIndex]!;
    const span = (length: number): CaptionHit => ({
      at: cue.at, start: matches[i - length + 1]!.index, end: m.index + m[0].length,
    });
    if (hit) {
      record(named, hit.canonical, span(hit.length));
      if (discover && hit.canonical.includes(" ")) {
        for (const part of hit.canonical.split(" ")) nameParts.add(normalize(part));
      }
      trail.length = 0;
      continue;
    }
    const prev = matches[i - 1];
    if (prev && !TOPIC_GAP.test(body.slice(prev.index + prev[0].length, m.index))) trail.length = 0;
    const stem = normalize(m[0]);
    const previousStem = trail.at(-1);
    if (discover && previousStem && prev && previousStem !== stem && isCapitalized(m[0]) && isCapitalized(prev[0])
        && isContentWord(previousStem) && isContentWord(stem)) {
      nameParts.add(previousStem);
      nameParts.add(stem);
    }
    trail.push(stem);
    if (trail.length > 4) trail.shift(); // two endpoints and up to two linking words
    for (let size = 2; size <= trail.length; size++) {
      const key = trail.slice(-size).join(" ");
      if (wanted.has(key) || (discover && size <= 3)) record(spoken, key, span(size));
    }
    if (!discover && !wanted.has(stem)) continue;
    if (purpose === "ranking" && lastLine.get(stem) === cue.key) continue;
    lastLine.set(stem, cue.key);
    record(spoken, stem, span(1));
  }
  const lookup = (word: string) => {
    const entity = !!entityPattern(word) || !!programme?.cues.has(word);
    const hits = entity ? named.get(word) : spoken.get(stemKey(word));
    if (!hits || !usefulTopic(word)) return;
    return { body, hits, entity };
  };
  return { lookup, body, cues, named, spoken, nameParts };
}

type CaptionIndex = ReturnType<typeof indexCaptions>;

function captionEvidence(index: CaptionIndex, word: string, now: number) {
  const found = index.lookup(word);
  if (!found) return;
  const { body, hits, entity } = found;
  // One ordinary word needs a second distinct line, not a stutter.
  if (!entity && !word.includes(" ") && hits.length < 2) return;
  const hit = hits.at(-1)!;
  const lift = entity || word.includes(" ") ? 0.25 : 0.15;
  return {
    at: hit.at, excerpt: captionExcerpt(body, hit),
    factor: 1 + lift * (1 - (now - hit.at) / CAPTION_WINDOW_MS),
  };
}

const broadcastNoise = new Set(("channel welcome join watch break hour minute second morning evening today tonight " +
  "coming ahead still show programme presenter guest viewers listeners studio headline question answer story " +
  "entry competition prize network phone call text number email website app sponsor link share subscribe " +
  "day month year week pound million kind sort point fact matter part thing lot level place idea course " +
  "January February March April May June July August September October November December " +
  "Monday Tuesday Wednesday Thursday Friday Saturday Sunday").split(" ").map(normalize));
const genericSingle = new Set("secretary minister president nation british english scottish prime launch talk home eve bill".split(" "));
const promotion = /\b(?:gb news|gbnews|news channel|sponsors?|freeview|download our|scan the|our app|podcast (?:available|join me)|on all platforms)\b/;
const competition = /\b(?:uk only|terms and conditions|standard network|per entry|enter now|chance to win|bonus draw|cash prize|giveaway|how to win|all inclusive stay)\b/;
export const trendKey = (word: string) => word.split(/[\s‐‑-]+/).map(normalize).join(" ");
const containsTopic = (a: string, b: string) => (" " + a + " ").includes(" " + b + " ");

/** A short stretch of speech can introduce a topic before the first reply.
 * Count different lines, never the number of times a word stutters in one. */
function discoverCaptionTopics(index: CaptionIndex, now: number, viewers: Trend[], options: TrendOptions,
  programme: ProgrammeHints) {
  const { body, named, spoken, cues } = index;
  // Station idents and competition instructions often wrap across cues.
  const lines = new Map(cues.map((cue, i) => {
    const nearby = cues.slice(Math.max(0, i - 1), i + 2).filter(c => Math.abs(c.at - cue.at) <= 6_000);
    const context = nearby.map(c => c.key).join(" ");
    return [cue.at, promotion.test(context) || competition.test(context) ? "" : cue.key];
  }));
  // A wrap changes the time of the final word, which the timeline uses.
  // Compare the start of each phrase when deciding if it was repeated.
  const began = (hit: CaptionHit) => cues.find(c => c.end > hit.start)!.at;
  const candidates: Trend[] = [];
  const consider = (key: string, occurrences: CaptionHit[], entity: boolean) => {
    if (occurrences.length < 2) return;
    const stems = key.split(" ");
    const phrase = stems.length > 1;
    if (entity) {
      if (key === "GB" || !usefulTopic(key) || programme?.cues.get(key)?.reason) return;
    } else {
      if (new Set(stems).size !== stems.length) return;
      if (!stems.every((s, i) => (stems.length === 3 && i === 1 && s === "of")
          || (isContentWord(s) && canStandAlone(s) && !broadcastNoise.has(s) && !chat.has(s)))) return;
    }
    const seen = new Set<string>();
    const hits = occurrences.filter(hit => {
      const line = lines.get(hit.at)!;
      if (!line || seen.has(line)) return false;
      // "We head into Tuesday" and "they train" use nouns from the
      // headlines as verbs. Still keep complete phrases like "head injury".
      if (!entity && !phrase && /^[a-z]/.test(body[hit.start]!)
          && /\b(?:i|we|you|he|she|they|it)\s+$/i.test(body.slice(Math.max(0, hit.start - 12), hit.start))) return false;
      seen.add(line);
      return true;
    });
    // A single sentence often wraps over several subtitle lines.
    const last = hits.at(-1);
    if (!last || began(last) - began(hits[0]!) < 10_000) return;
    const forms = new Map<string, number>();
    for (const hit of hits) {
      const form = body.slice(hit.start, hit.end).replace(/['’]s$/i, "");
      forms.set(form, (forms.get(form) ?? 0) + 1);
    }
    const word = entity ? key : bestForm(forms)!;
    if (!usefulTopic(word)) return;
    const hint = programme?.reason(word);
    const supported = hint || options.corpus?.phrases.has(key) || stems.every(s => options.corpus?.stems.has(s));
    const proper = !entity && hits.filter(h => !isSentenceInitial(body, h.start)
      && body.slice(h.start, h.end).split(/\s+/).every(isCapitalized)).length >= 2;
    // Ordinary words need stronger evidence than a name or a specific phrase.
    if (!entity && !phrase) {
      if (genericSingle.has(key) || key.endsWith("ly")) return;
      const subject = /(?:tion|ment|ism|ity|ance|ence|ship|ness|ics)$/.test(key);
      if (!proper && !supported && !subject) return;
      // One introduction followed by "thanks, James" is weak evidence
      // for a separate topic when the full name has dropped out of rank.
      if (hits.length < 3 && (!proper || index.nameParts.has(key))) return;
    }
    if (phrase && !entity && !proper && !supported && !stems.includes("of") && hits.length < 3) return;
    if (word === "UK" && hits.length < 3) return;
    const pattern = programme?.cues.get(word)?.pattern ?? entityPattern(word)
      ?? [...forms.keys()].map(form => form.replace(/[\s‐‑-]+/g, "(?:\\s+|[-‐‑])")).join("|");
    const score = (Math.min(hits.length, 6) + (entity || phrase || proper ? 2 : 0) + (supported ? 1 : 0))
      * (1 - (now - last.at) / CAPTION_WINDOW_MS);
    candidates.push({ word, pattern, score, source: "captions", recent: 0, prior: 0, authors: 0,
      caption: { topic: word, at: last.at, excerpt: captionExcerpt(body, last), baseScore: 0 } });
  };
  for (const [name, hits] of named) consider(name, hits, true);
  for (const [key, hits] of spoken) consider(key, hits, false);

  // A viewer trend already owns its caption timeline. Prefer a repeated
  // phrase to its individual words, e.g. "energy bills" over "energy".
  const result: Trend[] = [];
  candidates.sort((a, b) => b.score - a.score || b.word.split(" ").length - a.word.split(" ").length);
  for (const t of candidates) {
    const key = trendKey(t.word);
    // Two known identities can legitimately share words, including a family name.
    const distinct = (other: Trend) => named.has(t.word) && other.word !== t.word
      && (named.has(other.word) || !!entityPattern(other.word));
    if (viewers.some(v => !distinct(v) && (containsTopic(key, trendKey(v.word)) || containsTopic(trendKey(v.word), key)))) continue;
    if (!key.includes(" ") && candidates.some(c => c !== t && !distinct(c) && containsTopic(trendKey(c.word), key))) continue;
    const parts = new Set(key.split(" ").filter(p => p !== "of"));
    if (result.some(r => !distinct(r) && trendKey(r.word).split(" ").some(p => parts.has(p)))) continue;
    result.push(t);
    if (result.length === 3) break;
  }
  return result;
}

/** Keep the discussion in front, with one on-air discovery visible in a
 * busy row. A quiet room can show more of what the studio is discussing. */
function mixTrends(viewers: Trend[], speech: Trend[], limit: number) {
  const count = Math.min(speech.length, Math.max(limit - viewers.length, limit >= 3 ? 1 : 0));
  const row = viewers.slice(0, limit - count);
  if (count) row.splice(2, 0, speech[0]!);
  return row.concat(speech.slice(1, count));
}

type TrendCaption = NonNullable<Trend["caption"]>;
// Prefer the primary term when two parts of a merged trend share a cue.
const captionTopics = (caption: TrendCaption) => [...(caption.related ?? []), caption.topic];

function searchCaptions(words: string[], lines: readonly CaptionLine[], programme?: ProgrammeHints) {
  const { lookup } = indexCaptions(words, lines, "history", programme);
  const result = new Map<string, CaptionMention[]>();
  for (const word of words) {
    const found = lookup(word);
    if (!found) continue;
    const { hits, body } = found;
    // Counting only needs the time. Cut the quote when someone reads it.
    result.set(word, hits.map(hit => ({
      at: hit.at, get excerpt() { return captionExcerpt(body, hit); },
    })));
  }
  return result;
}

/** Reuse completed stretches when the live feed appends a line. Keep enough
 * speech on both sides for a wrapped phrase, replay detection and a full
 * excerpt. Only the block containing the final word owns the mention. */
export function createCaptionSearch(): typeof searchCaptions {
  const blockSize = 192;
  const blocks: { lines: CaptionLine[]; matches: ReturnType<typeof searchCaptions> }[] = [];
  let previousWords = "";
  let previousProgramme: ProgrammeHints;
  return (words, lines, programme) => {
    const key = [...words].sort().join("\n");
    if (key !== previousWords || programme !== previousProgramme) blocks.length = 0;
    previousWords = key;
    previousProgramme = programme;
    blocks.length = Math.ceil(lines.length / blockSize);
    const result = new Map<string, CaptionMention[]>();
    for (let i = 0; i < blocks.length; i++) {
      const start = i * blockSize;
      const end = Math.min(start + blockSize, lines.length);
      // A guide alias can span five words. Allow for unusually short cues.
      let from = Math.max(0, start - 5), to = Math.min(lines.length, end + 5);
      for (let n = 0; from && n <= CAPTION_SIDE_LIMIT;) n += lines[--from]!.text.length;
      for (let n = 0; to < lines.length && n <= CAPTION_SIDE_LIMIT;) n += lines[to++]!.text.length;
      const cached = blocks[i];
      if (!cached || cached.lines.length !== to - from || !cached.lines.every((l, j) => l === lines[from + j])) {
        const slice = lines.slice(from, to);
        blocks[i] = { lines: slice, matches: searchCaptions(words, slice, programme) };
      }
      const first = Date.parse(lines[start]!.at), last = Date.parse(lines[end - 1]!.at);
      for (const [word, mentions] of blocks[i]!.matches) {
        const matches = result.get(word) ?? [];
        for (const m of mentions) if (m.at >= first && m.at <= last) matches.push(m);
        result.set(word, matches);
      }
    }
    return result;
  };
}

type CaptionTrend = Pick<Trend, "word" | "caption" | "captionAliases" | "weak" | "authors">;

/** A programme can corroborate a viewer topic long after its two-minute
 * ranking boost expired. Without a listing, only extend confirmed live hits. */
export function captionMentionsByTrend(
  trends: readonly CaptionTrend[], history: readonly CaptionLine[], programme?: ProgrammeHints,
  search = searchCaptions,
) {
  const result = new Map<string, CaptionMention[]>();
  const candidates = trends.map(({ word, caption, captionAliases, weak, authors }) => {
    if (caption && programme && (caption.at < programme.start || caption.at >= programme.end)) caption = undefined;
    const topics = new Set<string>();
    const confirmed = caption ? captionTopics(caption) : [];
    if (programme && !weak && (authors ?? 2) >= 2) {
      for (const alias of captionAliases ?? []) topics.add(alias);
      topics.add(word);
    }
    for (const topic of confirmed) topics.add(topic);
    return { word, caption, confirmed, topics: [...topics] };
  });
  const words = [...new Set(candidates.flatMap(c => c.topics))];
  if (!words.length) return result;
  const matches = search(words, history, programme);
  for (const { word, caption, confirmed, topics } of candidates) {
    const mentions = new Map<number, CaptionMention>();
    // Memory can expand "energy" to "energy bills". Prefer the actual
    // phrase over its parts. The entity index already groups true aliases.
    const direct = programme && matches.get(word)?.length;
    for (const topic of direct ? [word] : topics) {
      const hits = matches.get(topic);
      if (!hits?.length) continue;
      // Require a second cue for an ordinary word, just as ranking does.
      if (hits.length < 2 && !confirmed.includes(topic) && !topic.includes(" ")
          && !entityPattern(topic) && !programme?.cues.has(topic)) continue;
      for (const hit of hits) mentions.set(hit.at, hit);
    }
    // A live match is useful while the archive loads. Once the cue is in
    // the transcript, respect its corrected time and any deduplication.
    if (caption && (!direct || caption.topic === word) && !mentions.has(caption.at)
        && !history.some(line => Math.abs(Date.parse(line.at) - caption.at) < 1000)) {
      mentions.set(caption.at, { at: caption.at, excerpt: caption.excerpt });
    }
    if (mentions.size) result.set(word, [...mentions.values()].sort((a, b) => a.at - b.at));
  }
  return result;
}

export function captionMentions(
  caption: TrendCaption, history: readonly CaptionLine[], programme?: ProgrammeHints,
): CaptionMention[] {
  const word = caption.topic;
  return captionMentionsByTrend([{ word, caption }], history, programme).get(word) ?? [];
}

/**
 * Ranks words and two-word phrases by how much the chat is talking about them
 * *now*, blending three signals so the list stays populated and stable rather
 * than flickering on a hard threshold:
 *
 *   - breadth: how many distinct people mention it (one ranter can't trend)
 *   - engagement: likes and replies on the comments that use it
 *   - surge: a clamped recent-vs-prior ratio that lifts rising topics without
 *     dropping steady ones
 *
 * Phrases ("Paul Cox") beat their parts and suppress the bare words. The top
 * `limit` are returned, backfilled toward `minTrends` from weaker terms so the
 * bar rarely sits empty.
 */
export function computeTrends(comments: readonly TrendInput[], now: number, options: TrendOptions = {}): Trend[] {
  const recentMs = options.recentMs ?? 240_000; // 4 min — greedier than a single minute
  const priorMs = options.priorMs ?? recentMs * 2;
  const limit = options.limit ?? 4;
  const minTrends = options.minTrends ?? 3;
  const corpus = options.corpus;
  const programme = options.programme && options.programme.start <= now && now < options.programme.end
    ? options.programme : undefined;

  /**
   * News-cycle boost for a stem key ("bbq", "andy burnham"). A full phrase
   * match is the strongest signal; all-words-known is a softer one. Kept
   * modest so the corpus steers ties rather than overruling the room.
   */
  const corpusBoost = (stemKey: string): number => {
    if (!corpus) return 1;
    if (corpus.phrases.has(stemKey)) return 1.5;
    const parts = stemKey.split(" ");
    return parts.every((p) => corpus.stems.has(p)) ? 1.25 : 1;
  };

  const uni = new Map<string, Stat>();
  const bi = new Map<string, Stat>();
  const tri = new Map<string, Stat>(); // three-word proper-noun names (Muhammad Ziauddin Yusuf)
  const conn = new Map<string, Stat>(); // two topics bridged by short stopword glue
  const ent = new Map<string, Stat>(); // curated known entities (NHS, Tory→Conservative)

  interface ParsedComment {
    isRecent: boolean;
    during: boolean;
    author: string;
    weight: number;
    cleanBody: string;
    matches: RegExpExecArray[];
    tokens: string[];
  }

  const parsed: ParsedComment[] = [];
  let recentCommentCount = 0;
  const docCounts = new Map<string, number>();

  for (const c of comments) {
    const posted = Date.parse(c.postedAt);
    const age = now - posted;
    if (!Number.isFinite(age) || age < 0 || age > priorMs) continue;
    const isRecent = age <= recentMs;
    const during = !!programme && posted >= programme.start;
    const author = c.authorUuid || c.author || "";
    // Diminishing engagement weight so a viral comment can't fully dominate.
    const weight = Math.min(6, (c.likes ?? 0) * 0.25 + (c.replies ?? 0) * 0.5);
    const cleanBody = stripNonProse(c.body);
    const matches = [...cleanBody.matchAll(TOPIC_TOKEN)];
    const tokens = matches.map((m) => m[0]);
    if (isRecent) {
      recentCommentCount += 1;
      const seen = new Set(tokens.map(normalize).filter(isContentWord));
      for (const stem of seen) {
        docCounts.set(stem, (docCounts.get(stem) ?? 0) + 1);
      }
    }
    parsed.push({ isRecent, during, author, weight, cleanBody, matches, tokens });
  }

  const isBoilerplate = (stem: string): boolean => {
    if (BOILERPLATE_STEMS.has(stem)) return true;
    if (phraseOnly.has(stem) || corpus?.stems.has(stem)) return false;
    if (recentCommentCount >= 15 && (docCounts.get(stem) ?? 0) / recentCommentCount > 0.35) {
      return true;
    }
    return false;
  };

  for (const { isRecent, during, author, weight, cleanBody, matches, tokens } of parsed) {
    // Known-entity pass first: greedily match curated aliases (longest wins),
    // canonicalise ("Tory" → "Conservative"), and mark the consumed token spans
    // so the generic passes below skip them. Entities count as strong topics
    // (cap: true) and reach the candidate list even when 2 letters long (EU).
    const entIdx = new Set<number>();
    const seenEnt = new Set<string>();
    for (let i = 0; i < tokens.length; ) {
      const hit = topicAt(tokens, matches, i, during ? programme : undefined);
      if (hit) {
        for (let k = i; k < i + hit.length; k++) entIdx.add(k);
        seenEnt.add(hit.canonical);
        i += hit.length;
      } else {
        i += 1;
      }
    }
    for (const canonical of seenEnt) {
      // A title introduced by the guide earns the guide's small boost only.
      // The separate proper-name bonus belongs to established entities.
      const cap = !programme?.cues.has(canonical) || !!entityPattern(canonical);
      record(ent, canonical, canonical, { isRecent, author, weight, cap });
    }

    // Collect each unique stem once per comment, remembering a display spelling
    // and whether it showed up capitalised in an *informative* position — a
    // sentence-initial capital is obligatory English, not a proper-noun hint,
    // so "Apparently"/"Sometimes" openers earn nothing here.
    const seenUni = new Map<string, { display: string; cap: boolean }>();
    for (let mi = 0; mi < matches.length; mi++) {
      if (entIdx.has(mi)) continue; // already claimed by an entity
      const stem = normalize(tokens[mi]!);
      if (!isContentWord(stem) || !canStandAlone(stem) || isBoilerplate(stem)) continue;
      const cap = isCapitalized(tokens[mi]!) && !isSentenceInitial(cleanBody, matches[mi]!.index!);
      const prev = seenUni.get(stem);
      if (!prev) seenUni.set(stem, { display: tokens[mi]!.replace(/['’]s$/i, ""), cap });
      else if (cap) prev.cap = true;
    }
    for (const [stem, info] of seenUni) record(uni, stem, info.display, { isRecent, author, weight, cap: info.cap });

    // Adjacent content words separated by whitespace only, so "Yesss…. Paul"
    // never bridges punctuation into a phrase.
    const seenBi = new Set<string>();
    for (let i = 0; i + 1 < matches.length; i++) {
      if (entIdx.has(i) || entIdx.has(i + 1)) continue; // don't bridge into an entity
      const cur = matches[i]!;
      const next = matches[i + 1]!;
      const gap = cleanBody.slice(cur.index! + cur[0].length, next.index!);
      if (!/^\s+$/.test(gap)) continue;
      const a = normalize(cur[0]);
      const b = normalize(next[0]);
      if (!isPhrasePart(a) || !isPhrasePart(b)) continue;
      const guided = during && programme?.titlePairs.has(a + " " + b);
      if (!guided && (isBoilerplate(a) || isBoilerplate(b))) continue;
      // Repetition alone doesn't turn "far better" or "5 6" into a subject.
      if (!isTopicPhrase([a, b])) continue;
      const key = `${a} ${b}`;
      if (seenBi.has(key)) continue;
      seenBi.add(key);
      // Digits are neutral in a name pair, matching the trigram rule — but a
      // pair still needs at least one genuinely capitalised word to read as a
      // name, or "5 6" chatter would earn the proper-noun boost.
      const capNeutral = (w: string) => isCapitalized(w) || PURE_DIGITS.test(w);
      record(bi, key, `${cur[0]} ${next[0]}`, {
        isRecent,
        author,
        weight,
        cap:
          capNeutral(cur[0]) && capNeutral(next[0]) &&
          (isCapitalized(cur[0]) || isCapitalized(next[0])),
      });
    }

    // Proper names and phrases sharing two consecutive words with the
    // programme. A supported phrase like "Happy New Year" can be shouted
    // or lowercase, even when it briefly dominates the conversation.
    const seenTri = new Set<string>();
    for (let i = 0; i + 2 < matches.length; i++) {
      if (entIdx.has(i) || entIdx.has(i + 1) || entIdx.has(i + 2)) continue;
      const t0 = matches[i]!;
      const t1 = matches[i + 1]!;
      const t2 = matches[i + 2]!;
      const g1 = cleanBody.slice(t0.index! + t0[0].length, t1.index!);
      const g2 = cleanBody.slice(t1.index! + t1[0].length, t2.index!);
      if (!/^\s+$/.test(g1) || !/^\s+$/.test(g2)) continue;
      // A digit token is neutral in a name run — "Radio 5 Live" is one name.
      const capOrDigit = (w: string) => isCapitalized(w) || PURE_DIGITS.test(w);
      const cap = capOrDigit(t0[0]) && capOrDigit(t1[0]) && capOrDigit(t2[0]);
      if (!cap && (!during || !programme?.titlePairs.size)) continue;
      const a = normalize(t0[0]);
      const b = normalize(t1[0]);
      const d = normalize(t2[0]);
      const guided = during && (programme?.titlePairs.has(a + " " + b) || programme?.titlePairs.has(b + " " + d));
      if (!guided && (!cap || isBoilerplate(a) || isBoilerplate(b) || isBoilerplate(d))) continue;
      if (!isPhrasePart(a) || !isPhrasePart(b) || !isPhrasePart(d)) continue;
      const parts = [a, b, d];
      if (parts.filter(isContentWord).length < 2 || !isTopicPhrase(parts)) continue;
      const key = `${a} ${b} ${d}`;
      if (seenTri.has(key)) continue;
      seenTri.add(key);
      record(tri, key, `${t0[0]} ${t1[0]} ${t2[0]}`, { isRecent, author, weight, cap });
    }

    // Connective phrases: two content words bridged by 1–2 stopwords joined only
    // by whitespace — "stop the boats", "power to the people". They slip past the
    // adjacent-bigram net because a stopword sits between the two topics, yet the
    // bridged substring is often the real headline. We only record the phrase
    // formed with the *nearest* following content word so longer, noisier spans
    // don't accumulate.
    const seenConn = new Set<string>();
    for (let i = 0; i + 2 < matches.length; i++) {
      if (entIdx.has(i)) continue; // an entity isn't a bare connective endpoint
      const first = matches[i]!;
      const head = normalize(first[0]);
      if (!isContentWord(head) || isBoilerplate(head)) continue;
      let bridges = 0;
      for (let j = i + 1; j < matches.length && bridges <= 2; j++) {
        if (entIdx.has(j)) break; // stop at an entity token
        const prev = matches[j - 1]!;
        const cur = matches[j]!;
        const gap = cleanBody.slice(prev.index! + prev[0].length, cur.index!);
        if (!/^\s+$/.test(gap)) break; // punctuation ends the run — no phrase across it
        const stem = normalize(cur[0]);
        if (STOPWORDS.has(stem)) {
          bridges += 1; // a bit of glue ("the", "our", "all")
          continue;
        }
        if (!isContentWord(stem) || isBoilerplate(stem)) break;
        if (bridges >= 1) {
          const stems: string[] = [];
          const forms: string[] = [];
          for (let k = i; k <= j; k++) {
            stems.push(normalize(matches[k]![0]));
            forms.push(matches[k]![0]);
          }
          const key = stems.join(" ");
          if (!seenConn.has(key)) {
            seenConn.add(key);
            record(conn, key, forms.join(" "), {
              isRecent,
              author,
              weight,
              cap: isCapitalized(first[0]) && isCapitalized(cur[0]),
            });
          }
        }
        break; // pair only with the nearest content word (bridges === 0 → bigram loop)
      }
    }
  }

  const score = (s: Stat) => {
    const base = s.authors.size + s.engagement; // people + reactions
    const surge = Math.min(3, Math.max(0.6, (s.recent + 1) / (s.prior + 1)));
    // Capitalisation is a cheap hint toward proper nouns (names/places), which
    // are usually the real topics. Graduated by how consistently the word is
    // capitalised, so an always-capitalised "Burnham" (×1.8) beats a
    // sometimes-capitalised word (×1.3 at the 0.6 threshold) beats a generic one.
    const capRatio = s.recent > 0 ? s.caps / s.recent : 0;
    const properNoun = s.recent >= 2 && capRatio >= 0.6 ? 1 + 0.8 * capRatio : 1;
    return base * surge * properNoun;
  };
  const toTrend = (key: string, s: Stat, boost: number, parts?: string[]): Trend => ({
    word: bestForm(s.forms) ?? key,
    recent: s.recent,
    prior: s.prior,
    score: score(s) * boost * corpusBoost(key),
    authors: s.authors.size,
    parts,
  });

  const candidates: Trend[] = [];
  const consumed = new Set<string>();
  const claimed = new Set<string>(); // phrase endpoints already spoken for

  // Phrases already spoken for — kept or folded — with their raw stats, so a
  // later window of the same repeated sentence can be recognised by chaining
  // off one of these with lockstep support (same count, same voices).
  const spanAnchors: Array<{ parts: string[]; s: Stat }> = [];
  const sameVoices = (x: ReadonlySet<string>, y: ReadonlySet<string>) =>
    x.size === y.size && [...x].every((v) => y.has(v));
  // Drop a window but suppress the words that live only inside it, exactly as
  // the connective pass does — "comunisim" must not resurface as a bare chip.
  const foldWindow = (parts: string[], s: Stat) => {
    spanAnchors.push({ parts, s });
    for (const w of parts) {
      claimed.add(w);
      const u = uni.get(w);
      if (u && s.recent >= 0.6 * u.recent) consumed.add(w);
    }
  };

  // Proper-noun trigrams (full names) first, strongest first: they claim all
  // three words so the overlapping name-bigrams below fold into the single
  // full name — "Muhammad Ziauddin Yusuf", not "Muhammad Ziauddin" +
  // "Ziauddin Yusuf". Two trigrams sharing a whole bigram are re-windowings of
  // one longer span — "Fabian Society Invent" beside "Society Invent
  // Comunisim" — so the stronger speaks and the weaker folds into it.
  for (const [key, s] of [...tri.entries()].sort((a, b) => score(b[1]) - score(a[1]))) {
    if (s.recent < 2) continue;
    const parts = key.split(" ");
    // A re-windowing of one longer span: a single stronger anchor's two-word
    // tail is this trigram's head (or vice versa), with the very same support
    // — same count, same voices. Sharing one word with each of two different
    // names is NOT that, and a genuine third topic keeps its chip.
    const rewindowed = spanAnchors.some((k) => {
      if (k.s.recent !== s.recent || !sameVoices(k.s.authors, s.authors)) return false;
      const kp = k.parts;
      return (
        (kp[kp.length - 2] === parts[0] && kp[kp.length - 1] === parts[1]) ||
        (kp[0] === parts[1] && kp[1] === parts[2])
      );
    });
    if (rewindowed) {
      foldWindow(parts, s);
      continue;
    }
    const triWord = bestForm(s.forms) ?? key;
    candidates.push({
      word: triWord,
      recent: s.recent,
      prior: s.prior,
      score: score(s) * 1.6 * corpusBoost(key),
      authors: s.authors.size,
      parts,
      pattern: numberAwarePattern(key, triWord),
    });
    spanAnchors.push({ parts, s });
    for (const w of parts) {
      claimed.add(w);
      consumed.add(w);
    }
  }

  // Bigram phrases, boosted. A bare word is dropped when the phrase covers most
  // of it; and a proper-noun phrase *absorbs and upgrades* a more-popular bare
  // part — so "Stadlen" (20) and "Matthew Stadlen" (4) become one "Matthew
  // Stadlen" topic carrying the bigger count, not two chips for the same person.
  // Each bigram is a distinct phrase (kept), and claims its endpoints so the
  // connective pass below can't re-fragment the same topic.
  for (const [key, s] of [...bi.entries()].sort((a, b) => score(b[1]) - score(a[1]))) {
    if (s.recent < 2) continue;
    const parts = key.split(" ");
    if (parts.every((p) => claimed.has(p))) continue; // both words already in a full-name trigram
    // Consecutive windows of one repeated sentence chain off a spoken-for
    // phrase's edge with the very same support — "open mic" → "mic last" →
    // "last night", each sharing its junction word, count and voices. A
    // genuine sibling topic sharing a word ("stop boats" / "small boats")
    // brings its own commenters, breaks the lockstep, and survives.
    const chained = spanAnchors.some(
      (k) =>
        (k.parts[k.parts.length - 1] === parts[0] || k.parts[0] === parts[parts.length - 1]) &&
        k.s.recent === s.recent &&
        sameVoices(k.s.authors, s.authors),
    );
    if (chained) {
      foldWindow(parts, s);
      continue;
    }
    // A name either by the chat's own capitalisation, or vouched for by the
    // news cycle: "andy burnham" in a headline confirms the merge even when
    // commenters type it lowercase and the caps signal never fires.
    const isName = s.caps / s.recent >= 0.6 || (corpus?.phrases.has(key) ?? false);

    // Decide before mutating anything: a phrase either speaks for a bare word,
    // or the bare word speaks for it. Showing both is the redundancy that put
    // "bbq's" and "disposable BBQ" in the row as separate topics.
    const absorbs = new Map<string, Stat>();
    let redundant = false;
    for (const part of parts) {
      const u = uni.get(part);
      if (!u) continue;
      // The phrase leads when it accounts for a fair share of the word's
      // mentions; a name leads over its own shorter form at any share, since
      // "Stadlen" and "Matthew Stadlen" are unambiguously one person.
      if (s.recent >= 0.4 * u.recent || (isName && u.recent >= s.recent)) {
        absorbs.set(part, u);
      } else if (u.recent > s.recent) {
        // The bare word is the bigger topic and its count already includes
        // every comment this phrase matched — the phrase adds nothing.
        redundant = true;
      }
    }
    if (redundant) {
      // The bare word wins, but the phrase's other word ("disposable" of
      // "disposable BBQ") lives only inside this phrase — on its own it is a
      // meaningless chip, so let it go with the phrase.
      for (const part of absorbs.keys()) consumed.add(part);
      continue;
    }

    let recent = s.recent;
    let sc = score(s) * 1.6 * corpusBoost(key);
    for (const [part, u] of absorbs) {
      consumed.add(part);
      // Whatever absorbs a word inherits its weight — otherwise a topic
      // mentioned a dozen times is displayed with the phrase's small count.
      recent = Math.max(recent, u.recent);
      sc = Math.max(sc, score(u));
    }
    const biWord = bestForm(s.forms) ?? key;
    candidates.push({
      word: biWord,
      recent,
      prior: s.prior,
      score: sc,
      authors: s.authors.size,
      parts,
      pattern: numberAwarePattern(key, biWord),
    });
    spanAnchors.push({ parts, s });
    for (const w of parts) claimed.add(w);
  }

  // Connective phrases earn a slot only when ≥2 distinct people used the exact
  // bridged phrase AND both endpoints are themselves trending — so it surfaces
  // "stop the boats" by uniting two hot topics rather than inventing a phrase.
  const connectives: Trend[] = [];
  // The phrase's own mention count, kept apart from the merged `recent` above,
  // so a dropped phrase can tell which endpoints it actually speaks for.
  const rawCount = new Map<Trend, number>();
  for (const [key, s] of conn) {
    if (s.authors.size < 2) continue;
    const stems = key.split(" ");
    const head = uni.get(stems[0]!);
    const tail = uni.get(stems[stems.length - 1]!);
    if (!head || !tail || head.recent < 2 || tail.recent < 2) continue;
    const connWord = bestForm(s.forms) ?? key;
    const trend: Trend = {
      word: connWord,
      recent: Math.max(s.recent, head.recent, tail.recent),
      prior: s.prior,
      score: Math.max(score(s) * 1.8, score(head), score(tail)) * corpusBoost(key),
      authors: s.authors.size,
      parts: [stems[0]!, stems[stems.length - 1]!],
      pattern: numberAwarePattern(key, connWord),
    };
    rawCount.set(trend, s.recent);
    connectives.push(trend);
  }

  // Collapse overlapping fragments of the *same repeated sentence*. When ~7
  // people all post "Tucker Carlson is in bed with Dubai", the connectives
  // "Carlson is in bed" and "bed with Dubai" pile up beside the "Tucker Carlson"
  // bigram — three chips for one topic. Taking connectives strongest-first, we
  // keep one only if neither endpoint is already claimed (by a bigram or a
  // stronger connective).
  //
  // "Claimed" and "consumed" are deliberately different things. A dropped
  // phrase still *claims* its endpoints, so the next fragment of the same
  // sentence ("bed with Dubai" after "Carlson is in bed") can't chain off them
  // — but it must not *consume* them, because that also deleted the bare words
  // and a topic mentioned a dozen times could vanish behind a four-mention
  // phrase. Only a phrase that earns a chip suppresses the words it stands for.
  connectives.sort((a, b) => b.score - a.score);
  for (const p of connectives) {
    const parts = p.parts ?? [];
    const overlaps = parts.some((w) => claimed.has(w));
    for (const w of parts) claimed.add(w);

    if (overlaps) {
      // Dropped: suppress only the words this phrase effectively owns. "bed"
      // exists solely inside "…is in bed with Dubai" and is junk on its own,
      // whereas a word with a life of its own outside the phrase stays.
      const raw = rawCount.get(p) ?? 0;
      for (const w of parts) {
        const u = uni.get(w);
        if (u && raw >= 0.6 * u.recent) consumed.add(w);
      }
      continue;
    }

    for (const w of parts) consumed.add(w);
    candidates.push(p);
  }

  const singles: Trend[] = [];

  // Known entities: canonical label, alias-merged count, and an alias-aware
  // highlight/filter pattern. They already carry the strong proper-noun boost
  // (recorded with cap: true), so they rank like names without an extra nudge.
  for (const [key, s] of ent) {
    const trend: Trend = {
      word: bestForm(s.forms) ?? key,
      recent: s.recent,
      prior: s.prior,
      score: score(s) * corpusBoost(key.toLowerCase()),
      authors: s.authors.size,
      pattern: programme?.cues.get(key)?.pattern ?? entityPattern(key),
    };
    (s.recent >= 2 ? candidates : singles).push(trend);
  }

  for (const [key, s] of uni) {
    if (consumed.has(key) || isBoilerplate(key)) continue;
    (s.recent >= 2 ? candidates : singles).push(toTrend(key, s, 1));
  }

  // A trend is "real" only with ≥2 distinct voices — one person can't make a
  // trend. Single-voice candidates and single-mention terms are filler: still
  // shown to keep the row from emptying when little is happening, but flagged
  // `weak` so the UI mutes them instead of passing them off as genuine trends.
  const real = candidates.filter((t) => (t.authors ?? 0) >= 2);
  const discover = options.captionTopics !== false;
  const spoken = options.captions?.length && (real.length || discover)
    ? indexCaptions(real.map(t => t.word), recentCaptions(options.captions, now), "ranking", programme, discover) : undefined;
  for (const t of real) {
    const reason = programme?.reason(t.word);
    const match = spoken && captionEvidence(spoken, t.word, now);
    if (!reason && !match) continue;
    if (programme && (reason || programme.start > now - recentMs)) {
      // At a handover, yesterday's comments can still be in the recent
      // window. Require independent support during this slot before boosting.
      const re = termRegex(t.word, t.pattern);
      const voices = new Set<string>();
      for (const c of parsed) {
        if (c.during && c.isRecent && re.test(c.cleanBody)) voices.add(c.author);
        if (voices.size >= 2) break;
      }
      if (voices.size < 2) continue;
    }
    // The guide and the spoken words often describe the same thing. Take
    // the stronger signal once, retaining both sources for the tooltip.
    const guide = reason === "Programme title" ? 1.25 : reason === "Presenter" ? 1.2 : reason ? 1.1 : 1;
    if (reason) t.hint = reason;
    if (match) t.caption = { topic: t.word, at: match.at, excerpt: match.excerpt, baseScore: t.score * guide };
    t.score *= Math.max(guide, match?.factor ?? 1);
  }
  real.sort((a, b) => b.score - a.score);
  const filler = [...candidates.filter((t) => (t.authors ?? 0) < 2), ...singles].sort((a, b) => b.score - a.score);

  const speech = spoken && discover ? discoverCaptionTopics(spoken, now, real, options, programme) : [];
  for (const t of speech) {
    const re = termRegex(t.word, t.pattern);
    const comments = parsed.filter(c => c.isRecent && (!programme || c.during) && re.test(c.cleanBody));
    t.recent = comments.length;
    t.authors = new Set(comments.map(c => c.author)).size;
  }
  const result = mixTrends(real, speech, limit);
  for (const t of filler) {
    if (result.length >= Math.min(minTrends, limit)) break;
    if (speech.some(s => containsTopic(trendKey(s.word), trendKey(t.word)))) continue;
    result.push({ ...t, weak: true });
  }
  return result;
}

export interface StickyEntry {
  /** Wall-clock time until which to keep showing this trend even if it fades. */
  until: number;
  trend: Trend;
}

/**
 * Keeps a topic on screen for a dwell time after it stops trending, so the row
 * doesn't churn — while letting fresh topics lead. Ordering is real fresh
 * trends, then still-sticky faded ones, then single-voice filler as a last
 * resort — so a lingering real topic always beats fresh filler, and filler
 * never lingers (weak trends aren't persisted). Mutates `sticky`.
 */
export function mergeStickyTrends(
  fresh: Trend[],
  sticky: Map<string, StickyEntry>,
  now: number,
  opts: { stickyMs?: number; display?: number } = {},
): Trend[] {
  const stickyMs = opts.stickyMs ?? 180_000; // 3 minutes
  const display = opts.display ?? 6;

  // One identity per topic across spellings: "Saturday Five" and "SATURDAY 5"
  // normalize to the same key, so a display-form flip between ticks overwrites
  // the sticky slot instead of parking the old spelling beside the new chip.
  const stemKey = (word: string) => word.toLowerCase().split(/\s+/).map(normalize).join(" ");

  // A speech-led topic expires with the short caption window. It must not
  // linger as a viewer topic with no comments or survive a handover.
  for (const t of fresh) {
    if (t.source === "captions") sticky.delete(stemKey(t.word));
    else if (!t.weak) sticky.set(stemKey(t.word), { until: now + stickyMs, trend: t });
  }
  for (const [key, entry] of sticky) if (entry.until <= now) sticky.delete(key);

  // A merged topic replaces its fragments. When "Cambridge University" arrives,
  // a lingering sticky "Cambridge" is the same topic's short form — showing
  // both puts the merge and its leftovers side by side in the row. Any sticky
  // entry whose every word is contained in a fresh trend's words is dropped.
  for (const t of fresh) {
    const full = new Set(stemKey(t.word).split(" "));
    if (full.size < 2) continue; // single words can't subsume anything
    for (const key of [...sticky.keys()]) {
      if (key === stemKey(t.word)) continue;
      const parts = key.split(" ");
      if (parts.length < full.size && parts.every((w) => full.has(w))) sticky.delete(key);
    }
  }

  const freshKeys = new Set(fresh.map((t) => stemKey(t.word)));
  const faded = [...sticky.entries()]
    .filter(([key]) => !freshKeys.has(key))
    .map(([, { trend }]) => {
      // A lingering chip no longer has fresh evidence of on-air support.
      if (!trend.caption) return trend;
      const { caption, ...rest } = trend;
      return { ...rest, score: caption.baseScore };
    })
    .sort((a, b) => b.score - a.score);
  const freshReal = fresh.filter((t) => !t.weak && !t.source).sort((a, b) => b.score - a.score);
  const speech = fresh.filter(t => t.source === "captions");
  const freshWeak = fresh.filter((t) => t.weak).sort((a, b) => b.score - a.score);

  // The row is deduped by the same normalized identity, so one topic renders
  // one chip whichever spelling each entry happens to carry.
  const seen = new Set<string>();
  const row: Trend[] = [];
  for (const t of [...mixTrends(freshReal, speech, display), ...faded, ...freshWeak]) {
    const key = stemKey(t.word);
    if (seen.has(key)) continue;
    seen.add(key);
    row.push(t);
    if (row.length === display) break;
  }
  return row;
}
