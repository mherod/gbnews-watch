/**
 * A curated lexicon of stable, well-known named entities — abbreviations
 * (NHS, EU), countries, UK political parties, and a few persistent topics —
 * that the generic trend detector would otherwise miss or fragment.
 *
 * It does three jobs the plain word-counter can't:
 *   1. Surfaces short abbreviations the `length >= 3` filter drops (EU, GB, UK).
 *   2. Merges aliases into ONE canonical topic ("Tory"/"Tories" → "Conservative").
 *   3. Marks these as strong, real-world topics so they rank above generic words.
 *
 * "Constant" is the operative word: everything here is stable — it won't vanish
 * next week — which is what makes a hand-curated list safe. Ambiguity is the
 * enemy, so any alias that is also a common lowercase word ("reform" the verb,
 * "greens" the vegetable, country names that are also first names, "vat" the
 * container) carries `requireCaps`: it only counts when Capitalised.
 *
 * The bulk was harvested and adversarially ambiguity-vetted by a multi-agent
 * pass; a few precision calls (un/vat/Dover require caps; Rwanda added) are
 * deliberate overrides of that pass's recall-first defaults.
 *
 * Framework-free and pure so it unit-tests cleanly, and imports nothing from
 * `trending.ts` to avoid a cycle.
 */

export interface EntityAlias {
  /** Lowercase alias with whitespace-separated words. */
  text: string;
  /** Must appear Capitalised in the comment to count (disambiguates common words). */
  requireCaps?: boolean;
  /** Sticky matcher for the complete alias. Reuse its source in filters and highlights. */
  guard?: RegExp;
}

export interface Entity {
  /** Canonical label shown on the chip; aliases upgrade to this. */
  canonical: string;
  category: "institution" | "country" | "party" | "other";
  aliases: EntityAlias[];
  /** Safe to relabel complete historical topics and filter URLs as well as
   * new hits. Opt in only for aliases that are unambiguous in this room. */
  mergeTopics?: boolean;
}

/** Convenience: an alias that only counts when Capitalised. */
const caps = (text: string): EntityAlias => ({ text, requireCaps: true });

// A surname can also be a verb or belong to somebody else. Keep these
// exclusions in the alias itself so captions and clickable text agree.
const trumpEnd = String.raw`\b(?![\s,‐‑-]+(?:jr|jnr|junior|cards?|suits?|up|tower|hotels?|organi[sz]ation)\b)`;
const otherTrump = String.raw`(?<!\b(?:ivanka|melania|ivana|eric|barr?on|tiffany|fred|mary|lara|vanessa|mrs\.?|ms\.?|miss|top)\s+)`;
const trumpAlias = (text: string, source: string): EntityAlias => ({
  text, guard: new RegExp(source + trumpEnd, "iy"),
});

// Filters combine aliases under /i. Preserve case on just the part that
// needs it on browsers that support scoped regular expression flags.
function caseSensitive(source: string, fallback = source): string {
  try {
    return new RegExp("(?-i:" + source + ")").source;
  } catch {
    return fallback;
  }
}

// Accept capitalised surnames, including "Trumps" without its apostrophe.
// In lowercase, look for a subject or an object rather than a verb.
const trumpBefore = String.raw`(?:^|(?<=[.!?]\s+)|(?<=\b(?:with|about|of|by|for|against|like|if|as|think|wants?|understand|backing|support|blame|love|hate)\s+))`;
const trumpAfter = String.raw`(?=$|[.,!?'"’]|\s+(?:is|was|has|had|says?|said|would|will|should|could|can|does|did|wants?|needs?|gets?|again|and|to|[a-z]+ed|administration|campaign|derangement)\b)`;
function trumpSurname(ending: string) {
  const word = "trump" + ending;
  const start = otherTrump + (ending ? String.raw`(?<!\bthe\s+)` : "");
  const forms = [caseSensitive("T", "(?!)") + "rump" + ending, trumpBefore + word, word + trumpAfter];
  return trumpAlias(word, start + "(?:" + forms.join("|") + ")");
}

// Reject noun phrases ("the waiting LIST") and imperatives ("List the
// reasons"). Older browsers still get the context checks.
const listAsName = (() => {
  const before = String.raw`(?<!\b(?:a|the|this|that|my|your|our|their|his|her|its|any|shopping|waiting|mailing|guest|wish|bucket|short|long|full|please)[\s-]+)`;
  const after = String.raw`\b(?!\s+(?:of|the|all|some|your|any|these|those|them|every|a|one|two|three|\d+)\b)`;
  return new RegExp(before + caseSensitive("L") + "ist" + after, "iy");
})();

export const BOILERPLATE_STEMS = new Set([
  "gbnews",
  "gbn",
  "gbfamily",
  "livestream",
]);

// A first name needs a programme where the room has identified the guest
// and nobody else shares the name. Full names work across programmes.
const jonathan = ["jonathan", "jonathon", "johnathan", "johnathon"];
export const guestFirstNames = new Map([
  ["Jonathan Lis", jonathan],
  ["Tobias Ellwood", ["tobias"]],
  ["Donald Trump", ["donald"]],
]);

// Never let a short form bypass a rejected full name ("Donald Trump Jr")
// or take the first half of another name ("Donald Tusk"). Use the same
// pattern in the counter, the comment filter and the caption highlighter.
const otherSurname = caseSensitive("[A-Z][a-z]{2,}", "(?!)");
export function guestFirstNamePattern(name: string, forms: readonly string[]) {
  const surname = escapeRegex(name.split(" ").at(-1)!);
  const following = "(?!\\s+(?:[a-z]\\.?\\s+)?(?:" + surname + "|jr|jnr|junior|" + otherSurname + ")\\b)";
  return new RegExp("(?:" + forms.map(escapeRegex).join("|") + ")\\b" + following, "iy");
}

export const ENTITIES: Entity[] = [
  // ---- Institutions, bodies & abbreviations ----
  // All-caps forms match case-insensitively (commenters SHOUT and whisper both),
  // except where the lowercase form is a real word (vat, un).
  { canonical: "NHS", category: "institution", aliases: [{ text: "nhs" }] },
  { canonical: "EU", category: "institution", aliases: [{ text: "eu" }, { text: "european union" }] },
  { canonical: "UK", category: "institution", aliases: [{ text: "uk" }, { text: "united kingdom" }, caps("britain")] },
  { canonical: "GB News", category: "institution", aliases: [{ text: "gb news" }, { text: "gbnews" }] },
  { canonical: "The Sun", category: "institution", aliases: [{ text: "the sun" }] },
  { canonical: "GB", category: "institution", aliases: [{ text: "gb" }] }, // note: often GB News itself
  { canonical: "USA", category: "institution", aliases: [{ text: "usa" }, { text: "united states" }, caps("america")] },
  { canonical: "UN", category: "institution", aliases: [caps("un"), { text: "united nations" }] }, // caps: avoid "wrong'un"
  { canonical: "NATO", category: "institution", aliases: [{ text: "nato" }] },
  { canonical: "BBC", category: "institution", aliases: [{ text: "bbc" }] },
  { canonical: "ITV", category: "institution", aliases: [{ text: "itv" }] },
  { canonical: "Channel 4", category: "institution", aliases: [{ text: "channel 4" }, { text: "channel four" }] },
  { canonical: "Sky News", category: "institution", aliases: [{ text: "sky news" }] },
  { canonical: "Ofcom", category: "institution", aliases: [{ text: "ofcom" }] },
  { canonical: "Ofgem", category: "institution", aliases: [{ text: "ofgem" }] },
  { canonical: "HMRC", category: "institution", aliases: [{ text: "hmrc" }] },
  { canonical: "DWP", category: "institution", aliases: [{ text: "dwp" }] },
  { canonical: "DVLA", category: "institution", aliases: [{ text: "dvla" }] },
  { canonical: "VAT", category: "institution", aliases: [caps("vat")] }, // caps: avoid the container
  { canonical: "MP", category: "institution", aliases: [{ text: "mp" }, { text: "mps" }] },
  { canonical: "Home Office", category: "institution", aliases: [caps("home office")] }, // caps: WFH room
  { canonical: "Border Force", category: "institution", aliases: [{ text: "border force" }] },
  { canonical: "Met Office", category: "institution", aliases: [{ text: "met office" }] },
  { canonical: "Royal Navy", category: "institution", aliases: [{ text: "royal navy" }] },
  { canonical: "Buckingham Palace", category: "institution", aliases: [{ text: "buckingham palace" }] },
  { canonical: "Parliament", category: "institution", aliases: [{ text: "parliament" }] },
  { canonical: "Westminster", category: "institution", aliases: [{ text: "westminster" }] },
  { canonical: "Whitehall", category: "institution", aliases: [{ text: "whitehall" }] },
  { canonical: "Downing Street", category: "institution", aliases: [{ text: "downing street" }] },

  // ---- Countries & UK home nations (proper nouns → requireCaps) ----
  { canonical: "England", category: "country", aliases: [caps("england")] },
  { canonical: "Scotland", category: "country", aliases: [caps("scotland")] },
  { canonical: "Wales", category: "country", aliases: [caps("wales")] }, // note: also Prince/Princess of Wales
  { canonical: "Northern Ireland", category: "country", aliases: [caps("northern ireland"), caps("ulster")] },
  { canonical: "Ireland", category: "country", aliases: [caps("ireland")] },
  { canonical: "France", category: "country", aliases: [caps("france")] },
  { canonical: "Germany", category: "country", aliases: [caps("germany")] },
  { canonical: "Russia", category: "country", aliases: [caps("russia")] },
  { canonical: "Ukraine", category: "country", aliases: [caps("ukraine")] },
  { canonical: "China", category: "country", aliases: [caps("china")] },
  { canonical: "India", category: "country", aliases: [caps("india")] },
  { canonical: "Pakistan", category: "country", aliases: [caps("pakistan")] },
  { canonical: "Afghanistan", category: "country", aliases: [caps("afghanistan")] },
  { canonical: "Iran", category: "country", aliases: [caps("iran")] },
  { canonical: "Iraq", category: "country", aliases: [caps("iraq")] },
  { canonical: "Syria", category: "country", aliases: [caps("syria")] },
  { canonical: "Israel", category: "country", aliases: [caps("israel")] },
  { canonical: "Palestine", category: "country", aliases: [caps("palestine")] },
  { canonical: "Australia", category: "country", aliases: [caps("australia")] },
  { canonical: "Canada", category: "country", aliases: [caps("canada")] },
  { canonical: "Poland", category: "country", aliases: [caps("poland")] },
  { canonical: "Albania", category: "country", aliases: [caps("albania")] },
  { canonical: "Rwanda", category: "country", aliases: [caps("rwanda")] }, // added: deportation policy
  { canonical: "Somalia", category: "country", aliases: [caps("somalia")] },
  { canonical: "Eritrea", category: "country", aliases: [caps("eritrea")] },
  { canonical: "Sudan", category: "country", aliases: [caps("sudan")] },
  { canonical: "Nigeria", category: "country", aliases: [caps("nigeria")] },
  { canonical: "Turkey", category: "country", aliases: [caps("turkey")] }, // caps: the bird is lowercase

  // ---- UK political parties (canonical names fixed by the product owner) ----
  {
    canonical: "Labour", category: "party",
    // The captions switch spelling mid-discussion. Leave manual labor and
    // the Australian party alone when looking up the UK party.
    aliases: [caps("labour"), { text: "labour party" },
      { ...caps("labor"), guard: new RegExp("(?<!\\baustralian\\s+)" + caseSensitive("L") + "abor\\b", "iy") }],
  },
  {
    canonical: "Conservative",
    category: "party",
    aliases: [caps("conservative"), caps("conservatives"), caps("tory"), caps("tories"), { text: "conservative party" }],
  },
  { canonical: "Reform UK", category: "party", aliases: [caps("reform"), { text: "reform uk" }] },
  {
    canonical: "Liberal Democrats",
    category: "party",
    aliases: [
      { text: "liberal democrats" },
      { text: "liberal democrat" },
      { text: "lib dem" },
      { text: "lib dems" },
      { text: "libdems" },
    ],
  },
  { canonical: "Green Party", category: "party", aliases: [{ text: "green party" }, caps("greens")] },
  { canonical: "SNP", category: "party", aliases: [{ text: "snp" }] },
  { canonical: "UKIP", category: "party", aliases: [{ text: "ukip" }] },
  { canonical: "DUP", category: "party", aliases: [caps("dup")] }, // caps: avoid "dup"/duplicate
  { canonical: "Plaid Cymru", category: "party", aliases: [{ text: "plaid cymru" }] },
  { canonical: "Sinn Féin", category: "party", aliases: [{ text: "sinn fein" }, { text: "sinn féin" }] },

  // ---- Other persistent topics ----
  { canonical: "Brexit", category: "other", aliases: [{ text: "brexit" }] },
  { canonical: "English Channel", category: "other", aliases: [{ text: "english channel" }, { text: "channel crossings" }] },
  { canonical: "Calais", category: "other", aliases: [caps("calais")] },
  { canonical: "Dover", category: "other", aliases: [caps("dover")] }, // caps: the port, not the fish
  { canonical: "Gaza", category: "other", aliases: [caps("gaza")] },
  { canonical: "ULEZ", category: "other", aliases: [{ text: "ulez" }] },
  { canonical: "Net Zero", category: "other", aliases: [{ text: "net zero" }, { text: "netzero" }] },
  // Count the political phrases as units. Ordinary "you're right" and
  // "nothing left" must never add mentions to either one.
  { canonical: "Far right", category: "other", mergeTopics: true, aliases: [{ text: "far right" }, { text: "far-right" }] },
  { canonical: "Far left", category: "other", mergeTopics: true, aliases: [{ text: "far left" }, { text: "far-left" }] },
  { canonical: "Monarchy", category: "other", aliases: [{ text: "monarchy" }, { text: "royal family" }] },

  // ---- GB News-isms: presenters and channel vocabulary the room uses ----
  // Nicknames merge into the presenter's proper name so the wire, the map and
  // the host machinery all tell one story. Same stability rule as above: only
  // long-running on-air names; ambiguous short forms carry requireCaps.
  {
    canonical: "Christopher Hope",
    category: "other",
    aliases: [caps("chopper"), { text: "christopher hope" }, { text: "chris hope" }], // caps: a helicopter is lowercase
  },
  {
    canonical: "Nigel Farage",
    category: "other",
    aliases: [{ text: "nigel farage" }, caps("farage"), caps("nige")],
  },
  {
    canonical: "Jacob Rees-Mogg",
    category: "other",
    aliases: [{ text: "jacob rees-mogg" }, { text: "rees-mogg" }, { text: "rees mogg" }, caps("mogg"), caps("moggster")],
  },
  {
    canonical: "Cristo Foufas",
    category: "other",
    mergeTopics: true,
    // The feed also drops the apostrophe in "Cristo's" and "Christo's".
    aliases: [
      { text: "cristo foufas" }, { text: "christo foufas" }, { text: "foufas" },
      { text: "cristo" }, { text: "christo" }, { text: "cristos" }, { text: "christos" },
    ],
  },
  {
    canonical: "Jonathan Lis",
    category: "other",
    mergeTopics: true,
    aliases: [
      ...jonathan.flatMap(first => ["lis", "liss", "list"].map(last => ({ text: first + " " + last }))),
      { text: "mr list" }, { text: "lis" }, { text: "liss" }, { ...caps("list"), guard: listAsName },
    ],
  },
  { canonical: "Patrick Christys", category: "other", aliases: [{ text: "patrick christys" }, caps("christys")] },
  { canonical: "Tom Harwood", category: "other", aliases: [{ text: "tom harwood" }, caps("harwood")] },
  { canonical: "Eamonn Holmes", category: "other", aliases: [{ text: "eamonn holmes" }, caps("eamonn")] },
  {
    canonical: "Michelle Dewberry",
    category: "other",
    aliases: [{ text: "michelle dewberry" }, caps("dewberry"), caps("dewbs")], // Dewbs & Co
  },
  { canonical: "Martin Daubney", category: "other", aliases: [{ text: "martin daubney" }, caps("daubney")] },
  { canonical: "Beverley Turner", category: "other", aliases: [{ text: "beverley turner" }, { text: "bev turner" }] },

  // ---- Politicians & room vocabulary harvested from the live feed ----
  {
    canonical: "Tobias Ellwood",
    category: "other",
    mergeTopics: true,
    // Explicit missing apostrophes keep the filter in step with the plural
    // stemmer. A family or a different full name is a separate topic.
    aliases: ["ellwood", "elwood", "elwoood"].flatMap(last => [
      { text: "tobias " + last }, { text: "tobias " + last + "s" },
      { text: last, guard: new RegExp(last + "\\b(?!\\s+blues\\b)", "iy") },
      { text: last + "s", guard: new RegExp("(?<!\\bthe\\s+)" + last + "s\\b", "iy") },
    ]),
  },
  {
    canonical: "Donald Trump",
    category: "other",
    mergeTopics: true,
    aliases: [
      trumpAlias("president donald j trump", String.raw`president\s+donald\s+j\.?\s+trump`),
      trumpAlias("president donald trump", String.raw`president\s+donald\s+trump`),
      trumpAlias("president trump", String.raw`president\s+trump`),
      trumpAlias("donald j trump", String.raw`donald\s+j\.?\s+trump`),
      trumpAlias("donald trump", String.raw`donald\s+trump`),
      trumpAlias("mr trump", String.raw`mr\.?\s+trump`),
      trumpSurname(""), trumpSurname("s"),
    ],
  },
  // Reserve the longer name so a rejected surname cannot fall back to
  // the generic two-word trend "Donald Trump".
  {
    canonical: "Donald Trump Jr",
    category: "other",
    mergeTopics: true,
    aliases: ["donald j trump", "donald trump", "trump"].flatMap(prefix =>
      ["jr", "jnr", "junior"].map(suffix => ({
        text: prefix + " " + suffix,
        guard: new RegExp(prefix.replace(" j ", " j\\.? ").replaceAll(" ", "\\s+") + ",?\\s+" + suffix + "\\b", "iy"),
      }))),
  },
  // (scripts/debug-sentiment-gaps.ts surfaced these fragmenting as bare
  // first/last names; stable public figures, so safe to curate.)
  { canonical: "Keir Starmer", category: "other", aliases: [{ text: "keir starmer" }, caps("starmer")] },
  { canonical: "Kemi Badenoch", category: "other", aliases: [{ text: "kemi badenoch" }, caps("badenoch"), caps("kemi")] },
  { canonical: "Andy Burnham", category: "other", aliases: [{ text: "andy burnham" }, caps("burnham")] },
  { canonical: "Count Binface", category: "other", aliases: [{ text: "count binface" }, caps("binface")] },
  // The room's name for Labour and the Tories being one party — a GB News-ism
  // that trends as fragments ("uni party") without this merge.
  { canonical: "Uniparty", category: "other", aliases: [{ text: "uniparty" }, { text: "uni party" }] },
];

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface AliasEntry {
  canonical: string;
  requireCaps: boolean;
  guard?: RegExp;
  length: number;
}

const SINGLE = new Map<string, AliasEntry>();
const PHRASES = new Map<string, AliasEntry[]>();
const PATTERNS = new Map<string, string>();
const TOPIC_ALIASES = new Map<string, string>();

// Detection and filtering must agree about "far right" and "far-right".
// A sentence break in "too far. Right then" separates two unrelated words.
const wordGap = String.raw`(?:\s+|[-‐‑])`;
export const TOPIC_GAP = new RegExp("^" + wordGap + "$");

function indexEntity(e: Entity): void {
  const forms = new Map<string, string>();
  const source = (s: string) => escapeRegex(s).replaceAll(" ", wordGap);
  forms.set(e.canonical.toLowerCase(), source(e.canonical.toLowerCase()));
  for (const a of e.aliases) {
    const key = a.text.trim().toLowerCase();
    const parts = key.split(/\s+/);
    const guard = a.guard ?? (parts.length > 2 ? new RegExp(source(key) + "\\b", "iy") : undefined);
    const entry: AliasEntry = { canonical: e.canonical, requireCaps: !!a.requireCaps, guard, length: parts.length };
    if (parts.length === 1) {
      // Last writer wins; the synthesized list is de-conflicted so a single
      // alias never legitimately points at two canonicals.
      SINGLE.set(parts[0]!, entry);
    } else {
      // Index by the opening pair, then verify the entire phrase, longest first.
      const pair = parts.slice(0, 2).join(" ");
      const choices = PHRASES.get(pair) ?? [];
      choices.push(entry);
      PHRASES.set(pair, choices.sort((a, b) => b.length - a.length));
    }
    forms.set(key, guard?.source ?? source(key));
  }
  if (e.mergeTopics) for (const form of forms.keys()) TOPIC_ALIASES.set(form, e.canonical);
  // Longest form first so a multi-word alias wins over a bare word in highlights.
  PATTERNS.set(
    e.canonical,
    [...forms].sort(([a], [b]) => b.length - a.length).map(([, pattern]) => pattern).join("|"),
  );
}

for (const e of ENTITIES) indexEntity(e);

// ---- Dynamic presenters, sourced from the broadcast schedule ----

/**
 * Surnames that double as everyday words: a bare capitalised token at a
 * sentence start would false-positive constantly, so these only ever match
 * through the presenter's full billed name.
 */
const AMBIGUOUS_SURNAMES = new Set([
  "hope", "frost", "may", "west", "young", "long", "price", "wood", "banks",
  "brown", "white", "green", "black", "gray", "grey", "stone", "hill", "day",
  "knight", "bell", "fox", "field", "castle", "swift", "walker", "cook",
]);

const registeredPresenters = new Set<string>();

/**
 * Merge broadcast-schedule presenters into the live corpus. Every billed name
 * joins with its full form; a Capitalised bare-surname alias is added only
 * when the surname is neither a common word nor already claimed. Idempotent
 * per name, and hand-curated entries always win — the schedule never
 * overwrites a vetted static entity.
 */
export function registerPresenterEntities(names: readonly string[]): void {
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, " ");
    if (!name || !name.includes(" ")) continue; // single-word billings are too ambiguous
    const key = name.toLowerCase();
    if (registeredPresenters.has(key)) continue;
    registeredPresenters.add(key);
    if (PATTERNS.has(name) || TOPIC_ALIASES.has(key)) continue; // hand-curated above
    const aliases: EntityAlias[] = [{ text: key }];
    const surname = key.split(" ").pop()!;
    if (surname.length >= 3 && !AMBIGUOUS_SURNAMES.has(surname) && !SINGLE.has(surname)) {
      aliases.push(caps(surname));
    }
    indexEntity({ canonical: name, category: "other", aliases });
  }
}

/** True when the token begins with an uppercase letter (NHS, Wales, Reform). */
export function startsUppercase(token: string): boolean {
  const c = token[0];
  return c !== undefined && c === c.toUpperCase() && c !== c.toLowerCase();
}

/** Light plural fold for alias lookup only ("Tories"→"tory", "MPs" stays). */
function entityStem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith("s") && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

export interface EntityHit {
  /** Canonical label to record. */
  canonical: string;
  /** Number of tokens consumed by the whole alias. */
  length: number;
}

/**
 * Try to match a known entity starting at `tokens[i]`, longest alias first.
 * `requireCaps` aliases only match when the token
 * starts uppercase, so "reform" the verb is ignored while "Reform" the party is
 * caught. Returns null when nothing matches.
 */
export function matchEntityAt(tokens: readonly string[], i: number, matches?: readonly RegExpExecArray[]): EntityHit | null {
  const t0 = tokens[i];
  if (t0 === undefined) return null;
  const lower0 = t0.toLowerCase().replace(/['’]s$/, "");
  const cap0 = startsUppercase(t0);

  const t1 = tokens[i + 1];
  if (t1 !== undefined) {
    const lower1 = t1.toLowerCase().replace(/['’]s$/, "");
    const choices = PHRASES.get(`${lower0} ${lower1}`);
    if (choices) for (const d of choices) {
      if (d.requireCaps && !cap0) continue;
      const first = matches?.[i], second = matches?.[i + 1];
      if (d.guard ? matchesGuard(d.guard, tokens, i, matches)
        : !first || !second || TOPIC_GAP.test(first.input.slice(first.index + t0.length, second.index))) {
        return { canonical: d.canonical, length: d.length };
      }
    }
  }

  const s = SINGLE.get(lower0) ?? SINGLE.get(entityStem(lower0));
  if (!s || (s.requireCaps && !cap0)) return null;
  if (s.guard && !matchesGuard(s.guard, tokens, i, matches)) return null;
  return { canonical: s.canonical, length: 1 };
}

function matchesGuard(guard: RegExp, tokens: readonly string[], i: number, matches?: readonly RegExpExecArray[]) {
  const token = matches?.[i];
  guard.lastIndex = token?.index ?? (i ? tokens.slice(0, i).join(" ").length + 1 : 0);
  return guard.test(token?.input ?? tokens.join(" "));
}

/** Relabel only a complete alias. Older trend detectors sometimes saved
 * salutations such as "Love Cristo" as part of the presenter's name. */
export function canonicalTopic(label: string): string {
  const name = label.trim().replace(/\s+/g, " ").replace(/['’]s$/i, "").replace(/^(?:love|hi|hello|thanks|evening) /i, "");
  const key = name.toLowerCase().replace(/[.,]+(?= |$)/g, "");
  if (SINGLE.get(key)?.requireCaps && !startsUppercase(name)) return label;
  return TOPIC_ALIASES.get(key) ?? label;
}

/** Complete identities only merge through their explicit aliases. A subset
 * of the same words can refer to a different relative or a place. */
export function isCanonicalName(label: string) {
  return TOPIC_ALIASES.get(label.toLowerCase()) === label;
}

/** Regex-source alternation of every form of an entity, for highlight/filter. */
export function entityPattern(canonical: string): string | undefined {
  return PATTERNS.get(canonicalTopic(canonical));
}
