/**
 * A long-lived association memory for the topic map.
 *
 * The window-based graph in `graph.ts` is amnesiac: every recalculation rebuilds
 * from the last few minutes, so a pair of topics argued together all evening
 * looks exactly like a pair argued together once. This module keeps the
 * association instead of severing it — each comment *reinforces* the links it
 * contains, and everything decays exponentially with a half-life, so the map
 * reflects what this audience persistently connects while still letting go of
 * what has genuinely moved on.
 *
 * Reinforcement + decay (rather than a rolling window) means the graph is
 * always learning: a link seen once an hour survives, a link seen once ever
 * fades out, and a link hammered repeatedly becomes structural.
 *
 * Pure and storage-free — the caller owns persistence.
 */

import { scoreText } from "./sentiment";
import { isTopicLabel, normalize, STOPWORDS, termRegex, TOPIC_TOKEN, type Trend } from "./trending";
import { canonicalTopic, entityPattern, guestFirstNames, isCanonicalName, matchEntityAt } from "./entities";
import type { ProgrammeHints } from "./programme-hints";
import type { TopicGraph, TopicNode, TopicLink } from "./graph";

export interface MemoryNode {
  /**
   * Nicest spelling seen for this topic. Nodes are keyed case-folded, because
   * the trend detector picks whichever casing was most common that tick — so
   * "stop" and "Stop" arrived as two separate remembered topics.
   */
  label?: string;
  /** Decayed reinforcement — how much this topic has mattered lately. */
  weight: number;
  /**
   * Display names of the distinct voices behind the topic, kept as a list
   * rather than a counter: comments arrive incrementally, so a running total
   * would credit the same commenter again on every batch and turn one
   * obsessive into a crowd. Capped — beyond a handful, "lots of people" is
   * the only signal that matters. Damping identity does NOT live here (the
   * cap would blind it); that is the memory-wide `voices` ledger.
   */
  authors: string[];
  sentSum: number;
  sentCount: number;
  lastSeen: number;
  /**
   * Which broadcasts this topic was argued under: decayed reinforcement per
   * programme title, aged exactly like `weight`. The comments carry no
   * timestamps worth trusting for this — attribution happens at learning time,
   * against whatever the schedule says is on air *now*.
   */
  onAir?: Record<string, number>;
}

/** Plenty for sizing; past this the exact number stops meaning anything. */
const MAX_AUTHORS = 16;

/** A topic that outlives this many programmes has stopped being *about* any of them. */
const MAX_PROGRAMMES = 6;

export interface MemoryEdge {
  weight: number;
  lastSeen: number;
}

export interface TopicMemory {
  nodes: Record<string, MemoryNode>;
  /** Keyed by `edgeKey(a, b)`. */
  edges: Record<string, MemoryEdge>;
  /** Comment ids already folded in, so re-renders never double-count. */
  seen: string[];
  /**
   * Fingerprints of comment bodies already folded in — what was said, not who
   * said it. A body that reappears is copy-pasta (one keyboard or fifty sock
   * accounts) and reinforces at a fraction rather than in full.
   */
  bodies: string[];
  /**
   * Hashed (topic, voice) pairs that have already spoken, kept apart from the
   * capped display list on each node: `authors` stops admitting at
   * MAX_AUTHORS, and a damping check against it alone would treat every voice
   * past the cap as forever fresh — one obsessive keyboard could pump an
   * already-hot topic at full weight. This ledger has no cap-off.
   */
  voices: string[];
  /** When the weights were last decayed. */
  decayedAt: number;
}

export interface MemoryInput {
  id: string;
  body: string;
  postedAt: string;
  /** Display name — labels and the voices list only, never identity. */
  author?: string;
  /**
   * Stable account id. Voice damping keys on this when present: display names
   * are user-chosen, collide ("Dave"), and every failed profile lookup shares
   * the literal "Anonymous" — an outage must not alias the whole room into one
   * quarter-stepped voice.
   */
  authorUuid?: string;
}

export interface MemoryOptions {
  /** Time for a weight to halve. Long enough to span ad breaks and lulls. */
  halfLifeMs?: number;
  /** Weights below this are forgotten entirely. */
  floor?: number;
  /** Cap on remembered comment ids. */
  maxSeen?: number;
  maxNodes?: number;
  maxEdges?: number;
  /**
   * Stem-joined phrases known to be real names/topics (from the RSS corpus).
   * Lets consolidation join two single-word topics — "andy" and "burnham" —
   * that never co-trended as a phrase, which subset containment alone can't
   * justify. Identification signal only; nothing from it is rendered.
   */
  knownPhrases?: ReadonlySet<string>;
  /**
   * Title of the programme on air while these comments are being folded in.
   * Every topic reinforced this pass is attributed to it, building a decayed
   * picture of which broadcasts provoke which arguments.
   */
  onAir?: string;
  /** Scope short forms and attribution to the slot that supplied them. */
  programme?: ProgrammeHints;
}

const HALF_LIFE_MS = 45 * 60_000;
const FLOOR = 0.05;
const MAX_SEEN = 600;
const MAX_NODES = 90;
const MAX_EDGES = 300;

/**
 * Reinforcement fraction for repetition — a voice the topic has already
 * counted, or a body the room has already read. Novelty carries the weight;
 * repetition only keeps it warm. Observed live: one rant reposted by ~50
 * generated-name accounts pegged a dozen topics at 47–90 while every organic
 * multi-voice topic sat under 7.
 */
const REPEAT_STEP = 0.25;

/**
 * A stripped print shorter than this is too little text to call two bodies
 * "the same rant" — short slogans legitimately differ only in a number or an
 * exclamation mark, so they fall back to the exact wording.
 */
const MIN_PRINT_LETTERS = 12;

/**
 * Cheap fingerprint of what a comment says: lowercased, whitespace-collapsed,
 * then hashed (djb2-xor) so the rolling `bodies` list stays small in the
 * snapshot. Digits and punctuation are the cheapest things for a flood to
 * vary ("…pure evil 1", "…pure evil 2"), so the print is taken over letters
 * and spaces only — unless that residue is too short to be distinctive
 * ("send 100 quid" vs "send 500 quid" are genuinely different comments),
 * where the exact text stands. The length rides along so accidental hash
 * collisions stay vanishing.
 */
function fingerprint(body: string): string {
  const text = body.toLowerCase().replace(/\s+/g, " ").trim();
  const letters = text.replace(/[^\p{L} ]+/gu, "").replace(/\s+/g, " ").trim();
  const base = letters.length >= MIN_PRINT_LETTERS ? letters : text;
  let h = 5381;
  for (let i = 0; i < base.length; i++) h = (Math.imul(h, 33) ^ base.charCodeAt(i)) >>> 0;
  return `${h.toString(36)}:${base.length.toString(36)}`;
}

/**
 * One-way key marking that a voice has already spoken on a topic. Hashed so
 * the snapshot never stores account ids next to topic names. Folded nodes
 * change id, so a survivor briefly reads its inherited voices as fresh — a
 * one-step, decaying imprecision not worth reverse-mapping hashes for.
 */
function voiceKey(nodeId: string, voiceId: string): string {
  const s = `${nodeId}${SEP}${voiceId}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * Separator for edge keys. Explicit (and exported with `edgeKey`) because
 * topics can themselves contain spaces — "Matthew Stadlen", "stop the boats" —
 * so a space would make the key ambiguous to split back apart.
 */
const SEP = String.fromCharCode(31); // ASCII unit separator; topics contain spaces, so a space would be ambiguous

export function emptyMemory(now = 0): TopicMemory {
  return { nodes: {}, edges: {}, seen: [], bodies: [], voices: [], decayedAt: now };
}

/** Stable, order-independent key for the link between two topics. */
export function edgeKey(a: string, b: string): string {
  return a < b ? a + SEP + b : b + SEP + a;
}

/** Splits an edge key back into its two topics. */
export function edgeEnds(key: string): [string, string] {
  const i = key.indexOf(SEP);
  return [key.slice(0, i), key.slice(i + 1)];
}

/**
 * Ages every weight toward zero. Called before reinforcement so new evidence is
 * always measured against a fairly-aged past.
 */
export function decayMemory(mem: TopicMemory, now: number, opts: MemoryOptions = {}): TopicMemory {
  const halfLife = opts.halfLifeMs ?? HALF_LIFE_MS;
  const floor = opts.floor ?? FLOOR;
  const elapsed = now - mem.decayedAt;
  if (elapsed <= 0) return mem;

  const factor = Math.pow(0.5, elapsed / halfLife);
  for (const [id, n] of Object.entries(mem.nodes)) {
    n.weight *= factor;
    n.sentCount *= factor;
    n.sentSum *= factor;
    if (n.onAir) {
      for (const [title, w] of Object.entries(n.onAir)) {
        if (w * factor < floor) delete n.onAir[title];
        else n.onAir[title] = w * factor;
      }
      if (Object.keys(n.onAir).length === 0) delete n.onAir;
    }
    if (n.weight < floor) delete mem.nodes[id];
  }
  for (const [key, e] of Object.entries(mem.edges)) {
    e.weight *= factor;
    if (e.weight < floor) delete mem.edges[key];
  }
  mem.decayedAt = now;
  return mem;
}

/**
 * Folds any comments not yet seen into the memory: each topic present gains
 * weight, and every pair argued in the same comment strengthens its link.
 * Returns the same (mutated) memory for convenience.
 */
export function reinforceMemory(
  mem: TopicMemory,
  comments: readonly MemoryInput[],
  trends: readonly Trend[],
  now: number,
  opts: MemoryOptions = {},
): TopicMemory {
  decayMemory(mem, now, opts);
  if (trends.length === 0) return mem;

  const maxSeen = opts.maxSeen ?? MAX_SEEN;
  const seen = new Set(mem.seen);
  const matchers = trends.map(t => {
    const label = canonicalTopic(t.word);
    const re = termRegex(label, t.pattern ?? entityPattern(label));
    const outside = opts.programme?.cues.has(label) ? termRegex(label, entityPattern(label)) : re;
    return { label, re, outside };
  });

  const knownBodies = new Set((mem.bodies ??= []));
  const knownVoices = new Set((mem.voices ??= []));

  for (const c of comments) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    mem.seen.push(c.id);

    const posted = Date.parse(c.postedAt);
    const during = !opts.programme || (opts.programme.start <= posted && posted < opts.programme.end);
    const hits = matchers.filter(m => (during ? m.re : m.outside).test(c.body)).map(m => m.label);
    if (hits.length === 0) continue;
    const mood = scoreText(c.body);

    // Copy-pasta check before author damping: a rant reposted verbatim adds
    // only a fraction however many puppet accounts take turns posting it.
    const print = fingerprint(c.body);
    const copied = knownBodies.has(print);
    if (!copied) {
      knownBodies.add(print);
      mem.bodies.push(print);
    }

    // Resolve each hit to the node it belongs to before touching anything, so
    // a folded typo and its edges land on the same id. Deduped by id: when a
    // typo and its canonical spelling both trend and one comment matches both,
    // the node must count the comment once — not read its second hit as a
    // self-repeat and quarter-step its own edges.
    const byId = new Map<string, { label: string; id: string; folded: boolean }>();
    for (const label of hits) {
      const own = label.toLowerCase();
      // Only ever at creation time: an established node is never re-examined.
      const folded = mem.nodes[own] ? null : foldTypo(mem, own);
      const id = folded ?? own;
      if (!byId.has(id) || byId.get(id)!.folded) {
        byId.set(id, { label, id, folded: folded !== null });
      }
    }
    const resolved = [...byId.values()];

    const steps = new Map<string, number>();
    for (const { label, id, folded } of resolved) {
      const node = (mem.nodes[id] ??= {
        label,
        weight: 0,
        authors: [],
        sentSum: 0,
        sentCount: 0,
        lastSeen: now,
      });
      // Keep the best-cased spelling seen so far. The old rule froze on the
      // first non-lowercase form, so one SHOUTED "BURNHAM" branded the topic
      // "Andy BURNHAM" forever while the trend row showed "Andy Burnham".
      // A misspelling never gets to rename the topic it folded into, however
      // smartly it happens to be capitalised.
      if (!folded && (!node.label || labelQuality(label) > labelQuality(node.label))) {
        node.label = label;
      }
      // Identity comes from the account id when the feed supplies one; the
      // display name is only a fallback (and the voices-list label below).
      const voiceId = c.authorUuid ?? c.author ?? "";
      const vkey = voiceKey(id, voiceId);
      // Novelty carries the weight, repetition only keeps it warm: a repeated
      // body or an already-counted voice reinforces at a fraction. The voice
      // ledger has no cap, so damping keeps working on hot topics whose
      // display list stopped admitting names long ago.
      const knownVoice = knownVoices.has(vkey);
      const step = copied || knownVoice ? REPEAT_STEP : 1;
      steps.set(id, Math.min(steps.get(id) ?? 1, step));
      node.weight += step;
      node.lastSeen = now;
      if (during && opts.onAir) bumpOnAir(node, opts.onAir, step);
      if (mood !== null) {
        node.sentSum += mood * step;
        node.sentCount += step;
      }
      // Breadth counts people who brought their own words — a copy-pasted body
      // never adds its poster to the voices, so fifty socks reposting one rant
      // read as one voice, not a crowd. The ledger remembers them either way;
      // the capped display list additionally dedupes by name, since two "Dave"s
      // are two voices for damping but one line on a disc.
      if (!copied && !knownVoice) {
        knownVoices.add(vkey);
        mem.voices.push(vkey);
        const name = c.author ?? "";
        if (node.authors.length < MAX_AUTHORS && !node.authors.includes(name)) {
          node.authors.push(name);
        }
      }
    }

    for (let i = 0; i < resolved.length; i++) {
      for (let j = i + 1; j < resolved.length; j++) {
        if (resolved[i]!.id === resolved[j]!.id) continue; // a topic and its own typo
        const key = edgeKey(resolved[i]!.id, resolved[j]!.id);
        const edge = (mem.edges[key] ??= { weight: 0, lastSeen: now });
        // The tether thickens at the pace of its more-saturated end.
        edge.weight += Math.min(steps.get(resolved[i]!.id) ?? 1, steps.get(resolved[j]!.id) ?? 1);
        edge.lastSeen = now;
      }
    }
  }

  if (mem.seen.length > maxSeen) mem.seen = mem.seen.slice(-maxSeen);
  if (mem.bodies.length > maxSeen) mem.bodies = mem.bodies.slice(-maxSeen);
  // Each comment can add one entry per topic it argues, so the voice ledger
  // fills faster than the others — give it proportionate room before rolling.
  if (mem.voices.length > maxSeen * 2) mem.voices = mem.voices.slice(-maxSeen * 2);
  consolidateMemory(mem, opts);
  prune(mem, opts);
  return mem;
}

/**
 * Optimal string alignment distance — Damerau–Levenshtein restricted to
 * adjacent transpositions, which is what a mistyped topic actually looks like
 * ("Univerity", "Burnhma"). Abandoned as soon as the distance passes `max` so
 * scanning every remembered node stays cheap.
 */
function typoDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > max) return max + 1;

  let prevPrev = new Array<number>(bl + 1).fill(0);
  let prev = new Array<number>(bl + 1);
  let cur = new Array<number>(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;

  for (let i = 1; i <= al; i++) {
    cur[0] = i;
    let rowMin = i;
    for (let j = 1; j <= bl; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prevPrev[j - 2]! + 1);
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    const spare = prevPrev;
    prevPrev = prev;
    prev = cur;
    cur = spare;
  }
  return prev[bl]!;
}

/** A word the entity corpus already recognises — a real thing, not a slip. */
function isEntityWord(word: string): boolean {
  if (word.length === 0) return false;
  return matchEntityAt([word.charAt(0).toUpperCase() + word.slice(1)], 0) !== null;
}

/**
 * The remembered node `id` is probably a typo of, or null.
 *
 * Commenters misspell the thing they are arguing about, and the memory used to
 * keep both spellings as separate topics — "Oxford Univerity" sitting beside
 * "Oxford University", each with its own weight and its own disc on the map.
 * The guards are deliberately tight, because a wrong merge silently rewrites
 * what the room said: same word count, at most one word different, a distance
 * budget that grows only with word length, and never two words the entity
 * corpus both recognises ("Iran" and "Iraq" are one edit apart).
 */
function foldTypo(mem: TopicMemory, id: string): string | null {
  const words = id.split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;

  let best: { id: string; weight: number } | null = null;
  for (const [otherId, node] of Object.entries(mem.nodes)) {
    const other = otherId.split(/\s+/).filter(Boolean);
    if (other.length !== words.length) continue;

    let differing = -1;
    let ok = true;
    for (let i = 0; i < words.length; i++) {
      if (words[i] === other[i]) continue;
      if (differing !== -1) {
        ok = false; // two slips in one label is a different topic, not a typo
        break;
      }
      differing = i;
    }
    if (!ok || differing === -1) continue;

    const a = words[differing]!;
    const b = other[differing]!;
    if (isEntityWord(a) && isEntityWord(b)) continue;
    // A digit difference is deliberate content, never a slip — "Channel 5" is
    // one keystroke from "Channel 4" and a different broadcaster entirely.
    if (/\p{N}/u.test(a) || /\p{N}/u.test(b)) continue;
    const allowed = Math.max(a.length, b.length) <= 7 ? 1 : 2;
    if (typoDistance(a, b, allowed) > allowed) continue;

    // Fold into the best-established spelling when several are close.
    if (!best || node.weight > best.weight) best = { id: otherId, weight: node.weight };
  }
  return best?.id ?? null;
}

const PURE_DIGITS = /^\p{N}{1,4}$/u;
const guestForenames = new Set([...guestFirstNames.values()].flat());

/** The content words a topic is really made of — casing, possessives, plurals
 *  and filler words removed, so "Andy Burnham's" and "Burnham" can be compared.
 *  Digit stems survive the length gate: the "4" IS what tells topics apart. */
function topicTokens(label: string): Set<string> {
  const out = new Set<string>();
  // Let old filler decay in place. Folding "use" into "land use" would
  // transfer unrelated mentions, voices and links to the longer phrase.
  // A shared first name alone cannot establish a match by subset. These
  // names have a programme-aware check in mergeAliases instead.
  if (!isTopicLabel(label) || isCanonicalName(label) || guestForenames.has(label.toLowerCase())) return out;
  for (const m of label.matchAll(TOPIC_TOKEN)) {
    const stem = normalize(m[0]);
    if ((stem.length >= 3 || PURE_DIGITS.test(stem)) && !STOPWORDS.has(stem)) out.add(stem);
  }
  return out;
}

/** Display form: drop a trailing possessive so a chip reads "Andy Burnham". */
function prettyLabel(label: string): string {
  return label.replace(/['’]s$/i, "");
}

/**
 * Drops the faintest attributions once a topic holds more than the cap — a
 * topic that outlives more broadcasts has stopped being about any of them.
 * The sort is stable, so among equals the earliest-learned goes first and a
 * freshly-bumped or freshly-merged title is never the casualty.
 */
function trimOnAir(buckets: Record<string, number>): void {
  const titles = Object.keys(buckets);
  if (titles.length <= MAX_PROGRAMMES) return;
  titles.sort((a, b) => buckets[a]! - buckets[b]!);
  for (const t of titles.slice(0, titles.length - MAX_PROGRAMMES)) delete buckets[t];
}

/** One more comment argued this topic under the given broadcast. */
function bumpOnAir(node: MemoryNode, title: string, step = 1): void {
  const buckets = (node.onAir ??= {});
  buckets[title] = (buckets[title] ?? 0) + step;
  trimOnAir(buckets);
}

/**
 * Carries programme attribution across a node merge. Max per title, not sum,
 * for the same reason weight merges as max: the variants counted the same
 * comments, so adding their buckets would double the evidence. Trimmed after
 * the union: two capped variants can offer up to twice the cap between them,
 * and the fold must not smuggle the invariant past bumpOnAir's gate.
 */
function mergeOnAir(dst: MemoryNode, src: MemoryNode): void {
  if (!src.onAir) return;
  const buckets = (dst.onAir ??= {});
  for (const [title, w] of Object.entries(src.onAir)) {
    buckets[title] = Math.max(buckets[title] ?? 0, w);
  }
  trimOnAir(buckets);
}

/**
 * How readable a spelling is, per word: Title case scores highest, SHOUTING
 * and lowercase below it — except short all-caps words, which are almost
 * always genuine acronyms (UK, NHS, UKIP) and rank alongside Title case so a
 * stray "Uk" can never displace them. Averaged so word count doesn't matter.
 */
function labelQuality(label: string): number {
  const words = label.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  let score = 0;
  for (const w of words) {
    const first = w[0]!;
    const capFirst = first !== first.toLowerCase();
    if (!capFirst) continue; // lowercase: 0
    if (w !== w.toUpperCase()) score += 2; // Title case
    else score += w.length <= 4 ? 2 : 1; // acronym vs SHOUTING
  }
  return score / words.length;
}

const isSubset = (a: Set<string>, b: Set<string>) => [...a].every((t) => b.has(t));

/**
 * Folds variant spellings of one topic together.
 *
 * The per-tick trend merge only ever sees the topics detected in that tick, so
 * two spellings that peaked at different times — "Burnham" this evening,
 * "Andy Burnham's" an hour ago — accumulate as separate remembered topics and
 * appear on the map as two bodies for one person.
 *
 * A topic folds into another when its content words are a subset of the
 * other's ("burnham" ⊂ "andy burnham"), or when both reduce to the same words
 * and one is simply the tidier spelling. The fuller label wins, and weight is
 * carried across rather than summed: a comment saying "Andy Burnham" was
 * already counted under "Burnham" too, so adding them would double count.
 */
export function consolidateMemory(mem: TopicMemory, opts: MemoryOptions = {}): TopicMemory {
  mergeAliases(mem);
  const ids = Object.keys(mem.nodes);
  if (ids.length < 2) return mem;

  const tokens = new Map(ids.map((id) => [id, topicTokens(mem.nodes[id]!.label ?? id)]));
  // Higher rank absorbs lower: heavier first, then the fuller label, then id
  // order so the choice is stable and two nodes can never absorb each other.
  const rank = (id: string): [number, number, string] => [
    mem.nodes[id]!.weight,
    tokens.get(id)!.size,
    id,
  ];
  const outranks = (a: string, b: string) => {
    const [aw, at, ai] = rank(a);
    const [bw, bt, bi] = rank(b);
    if (aw !== bw) return aw > bw;
    if (at !== bt) return at > bt;
    return ai < bi;
  };

  const target = new Map<string, string>();
  for (const a of ids) {
    const ta = tokens.get(a)!;
    if (ta.size === 0) continue;
    let best: string | null = null;
    for (const b of ids) {
      if (a === b) continue;
      const tb = tokens.get(b)!;
      if (!isSubset(ta, tb)) continue;
      // Same words: only the tidier/heavier spelling survives. Strict subset:
      // the longer phrase always wins, however small it is.
      if (tb.size === ta.size && !outranks(b, a)) continue;
      if (best === null || outranks(b, best)) best = b;
    }
    if (best !== null) target.set(a, best);
  }
  mergeNodes(mem, target);
  return pairKnownPhrases(mem, opts);
}

/** Migrate known spellings even if the proper billing hasn't trended yet.
 * Reuse normal node consolidation so aliases carry their links and history. */
function mergeAliases(mem: TopicMemory) {
  const target = new Map<string, string>();
  for (const [id, node] of Object.entries(mem.nodes)) {
    // The id is always lowercase. Only the saved spelling can distinguish
    // the surname "List" from the everyday word "list".
    const original = node.label ?? id;
    const label = canonicalTopic(original);
    if (label === original) continue;
    const key = label.toLowerCase();
    if (id !== key) {
      target.set(id, key);
      if (!mem.nodes[key]) {
        mem.nodes[key] = node;
        delete mem.nodes[id];
      }
    }
    mem.nodes[key]!.label = label;
  }
  // Stored ids have no surrounding sentence. Only join a first-name node
  // when it shares a broadcast with one unambiguous full name.
  for (const [name, spellings] of guestFirstNames) {
    const key = name.toLowerCase();
    const guest = mem.nodes[key];
    if (!guest?.onAir) continue;
    for (const first of spellings) {
      const short = mem.nodes[first];
      if (!short?.onAir) continue;
      const shared = Object.keys(short.onAir).filter(title => guest.onAir![title]);
      if (!shared.length) continue;
      const ambiguous = Object.entries(mem.nodes).some(([id, n]) =>
        id !== key && target.get(id) !== key && id.includes(" ") && spellings.includes(id.split(" ", 1)[0]!)
        && shared.some(title => n.onAir?.[title]));
      if (!ambiguous) target.set(first, key);
    }
  }
  mergeNodes(mem, target);
}

function mergeNodes(mem: TopicMemory, target: Map<string, string>) {
  if (!target.size) return;

  // Follow chains ("burnham" → "andy burnham" → "andy burnham speech") to the
  // final survivor, guarding against a cycle the ranking should already prevent.
  const resolve = (id: string): string => {
    const seen = new Set<string>([id]);
    let cur = id;
    while (target.has(cur)) {
      const next = target.get(cur)!;
      if (seen.has(next)) break;
      seen.add(next);
      cur = next;
    }
    return cur;
  };

  for (const [from] of target) {
    const to = resolve(from);
    if (to === from) continue;
    const src = mem.nodes[from];
    const dst = mem.nodes[to];
    if (!src || !dst) continue;

    dst.weight = Math.max(dst.weight, src.weight);
    dst.sentSum += src.sentSum;
    dst.sentCount += src.sentCount;
    dst.lastSeen = Math.max(dst.lastSeen, src.lastSeen);
    mergeOnAir(dst, src);
    for (const author of src.authors) {
      if (dst.authors.length >= MAX_AUTHORS) break;
      if (!dst.authors.includes(author)) dst.authors.push(author);
    }
    dst.label = prettyLabel(dst.label ?? to);
    delete mem.nodes[from];
  }

  // Re-point every edge at the survivors, dropping links a topic now has to
  // itself, and keeping the strongest weight where two edges collapse into one.
  for (const key of Object.keys(mem.edges)) {
    const [a, b] = edgeEnds(key);
    const ra = resolve(a);
    const rb = resolve(b);
    if (ra === a && rb === b) continue;
    const edge = mem.edges[key]!;
    delete mem.edges[key];
    if (ra === rb) continue; // the pair became one topic
    const merged = edgeKey(ra, rb);
    const existing = mem.edges[merged];
    mem.edges[merged] = existing
      ? { weight: Math.max(existing.weight, edge.weight), lastSeen: Math.max(existing.lastSeen, edge.lastSeen) }
      : edge;
  }

}

/**
 * Joins two single-word topics the news cycle knows as one name. Subset
 * containment can never merge "andy" and "burnham" — neither contains the
 * other — but a corpus phrase "andy burnham" is outside evidence that they are
 * one person, so the pair becomes the phrase node the map should be showing.
 * Weight is carried as a max (the same comment often mentioned both words) and
 * their mutual edge dissolves into the merged body.
 */
function pairKnownPhrases(mem: TopicMemory, opts: MemoryOptions): TopicMemory {
  const phrases = opts.knownPhrases;
  if (!phrases || phrases.size === 0) return mem;

  // Lone-word topics only; multi-word nodes already carry their own identity.
  const stemOf = new Map<string, string>();
  for (const id of Object.keys(mem.nodes)) {
    const t = topicTokens(mem.nodes[id]!.label ?? id);
    if (t.size === 1) stemOf.set(id, [...t][0]!);
  }
  if (stemOf.size < 2) return mem;

  const redirect = new Map<string, string>();
  const singles = [...stemOf.keys()].sort(); // stable pairing order
  for (const a of singles) {
    if (redirect.has(a) || !mem.nodes[a]) continue;
    for (const b of singles) {
      if (a === b || redirect.has(b) || !mem.nodes[b]) continue;
      const phraseId = `${stemOf.get(a)!} ${stemOf.get(b)!}`;
      if (!phrases.has(phraseId)) continue;

      const na = mem.nodes[a]!;
      const nb = mem.nodes[b]!;
      const joined = prettyLabel(`${na.label ?? a} ${nb.label ?? b}`);
      const dst = (mem.nodes[phraseId] ??= {
        label: joined,
        weight: 0,
        authors: [],
        sentSum: 0,
        sentCount: 0,
        lastSeen: 0,
      });
      if (labelQuality(joined) > labelQuality(dst.label ?? phraseId)) dst.label = joined;
      dst.weight = Math.max(dst.weight, na.weight, nb.weight);
      dst.sentSum += na.sentSum + nb.sentSum;
      dst.sentCount += na.sentCount + nb.sentCount;
      dst.lastSeen = Math.max(dst.lastSeen, na.lastSeen, nb.lastSeen);
      mergeOnAir(dst, na);
      mergeOnAir(dst, nb);
      for (const author of [...na.authors, ...nb.authors]) {
        if (dst.authors.length >= MAX_AUTHORS) break;
        if (!dst.authors.includes(author)) dst.authors.push(author);
      }
      delete mem.nodes[a];
      delete mem.nodes[b];
      redirect.set(a, phraseId);
      redirect.set(b, phraseId);
      break;
    }
  }
  if (redirect.size === 0) return mem;

  for (const key of Object.keys(mem.edges)) {
    const [a, b] = edgeEnds(key);
    const ra = redirect.get(a) ?? a;
    const rb = redirect.get(b) ?? b;
    if (ra === a && rb === b) continue;
    const edge = mem.edges[key]!;
    delete mem.edges[key];
    if (ra === rb) continue; // the pair's own link dissolves into the merged body
    const merged = edgeKey(ra, rb);
    const existing = mem.edges[merged];
    mem.edges[merged] = existing
      ? { weight: Math.max(existing.weight, edge.weight), lastSeen: Math.max(existing.lastSeen, edge.lastSeen) }
      : edge;
  }

  return mem;
}

/** Keeps the memory bounded: strongest nodes and edges win. */
export function prune(mem: TopicMemory, opts: MemoryOptions = {}): TopicMemory {
  const maxNodes = opts.maxNodes ?? MAX_NODES;
  const maxEdges = opts.maxEdges ?? MAX_EDGES;

  const nodeIds = Object.keys(mem.nodes);
  if (nodeIds.length > maxNodes) {
    const keep = new Set(
      nodeIds.sort((a, b) => mem.nodes[b]!.weight - mem.nodes[a]!.weight).slice(0, maxNodes),
    );
    for (const id of nodeIds) if (!keep.has(id)) delete mem.nodes[id];
  }
  // Drop edges whose endpoints are gone, then cap by strength.
  for (const key of Object.keys(mem.edges)) {
    const [a, b] = edgeEnds(key);
    if (!mem.nodes[a] || !mem.nodes[b]) delete mem.edges[key];
  }
  const edgeKeys = Object.keys(mem.edges);
  if (edgeKeys.length > maxEdges) {
    const keep = new Set(
      edgeKeys.sort((a, b) => mem.edges[b]!.weight - mem.edges[a]!.weight).slice(0, maxEdges),
    );
    for (const key of edgeKeys) if (!keep.has(key)) delete mem.edges[key];
  }
  return mem;
}

/**
 * Projects the memory into the graph the constellation draws. `live` marks the
 * topics currently trending so the map can show what's hot *now* against the
 * associations it has learned over time.
 */
export function memoryToGraph(
  mem: TopicMemory,
  opts: { maxNodes?: number; minWeight?: number; live?: ReadonlySet<string> } = {},
): TopicGraph {
  const maxNodes = opts.maxNodes ?? 14;
  const minWeight = opts.minWeight ?? 0.6;
  const live = opts.live;

  const ranked = Object.entries(mem.nodes)
    .filter(([id, n]) => n.weight >= minWeight && isTopicLabel(n.label ?? id))
    .sort((a, b) => b[1].weight - a[1].weight)
    .slice(0, maxNodes);
  const present = new Set(ranked.map(([id]) => id));

  const nodes: TopicNode[] = ranked.map(([id, n]) => ({
    id,
    label: prettyLabel(n.label ?? id),
    voices: Math.max(1, n.authors?.length ?? 1),
    voicesCapped: n.authors?.length >= MAX_AUTHORS,
    mentions: Math.round(n.weight),
    sentiment: n.sentCount >= 0.5 ? n.sentSum / n.sentCount : null,
    // "Weak" now means faded from the live conversation, not merely single-voice.
    weak: live ? !live.has(id.toLowerCase()) : false,
    onAir: topProgrammes(n),
  }));

  const links: TopicLink[] = Object.entries(mem.edges)
    .map(([key, e]) => {
      const [source, target] = edgeEnds(key);
      return { source, target, weight: e.weight };
    })
    .filter((l) => present.has(l.source) && present.has(l.target))
    .sort((a, b) => b.weight - a.weight);

  return { nodes, links };
}

/**
 * A node's programme attribution as the graph wants it: strongest first, as
 * shares of the topic's total attributed weight — "74% of this argument
 * happened during X" survives decay, absolute bucket numbers don't mean much.
 */
function topProgrammes(n: MemoryNode): TopicNode["onAir"] {
  if (!n.onAir) return undefined;
  const entries = Object.entries(n.onAir);
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  if (total <= 0) return undefined;
  return entries
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([title, w]) => ({ title, share: w / total }));
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Two short forms may resolve to one topic. Keep both for browsing, the
 * latest match for the preview and the strongest score without captions. */
function mergeSupport(existing: Trend, t: Trend) {
  const aliases = new Set([...(existing.captionAliases ?? []), ...(t.captionAliases ?? []), t.word]);
  aliases.delete(existing.word);
  if (aliases.size) existing.captionAliases = [...aliases];
  const caption = !existing.caption || (t.caption && t.caption.at > existing.caption.at)
    ? t.caption : existing.caption;
  if (caption) {
    const baseScore = Math.max(existing.caption?.baseScore ?? existing.score, t.caption?.baseScore ?? t.score);
    const topics = new Set([existing.caption, t.caption].flatMap(c => c ? [c.topic, ...(c.related ?? [])] : []));
    topics.delete(caption.topic);
    existing.caption = { ...caption, baseScore };
    if (topics.size) existing.caption.related = [...topics];
  }
  existing.recent = Math.max(existing.recent, t.recent);
  existing.score = Math.max(existing.score, t.score);
  existing.authors = Math.max(existing.authors ?? 0, t.authors ?? 0);
  if (t.weak === false || existing.weak === false) existing.weak = undefined;
}

/**
 * Gives live trends the identity the memory has already worked out, so the
 * trend row and the map tell one story. A fresh tick that only saw "Burnham"
 * is relabelled "Andy Burnham" when the memory holds that consolidated topic —
 * and two fresh trends resolving to the same person collapse into one chip.
 *
 * The relabelled trend keeps a pattern that still matches its short form:
 * highlighting, filtering and — critically — the memory's own reinforcement
 * must keep matching comments that just say "Burnham", or the consolidated
 * topic would starve and decay while it is at its hottest.
 *
 * As a side effect, a better-cased fresh word heals the remembered label
 * word-by-word, so a "BURNHAM" shouted into the memory recovers to "Burnham"
 * from live Title-cased evidence.
 */
export function canonicalizeTrends(mem: TopicMemory, trends: readonly Trend[]): Trend[] {
  const ids = Object.keys(mem.nodes);
  if (trends.length === 0) return [];

  const nodeTokens = new Map(ids.map((id) => [id, topicTokens(mem.nodes[id]!.label ?? id)]));
  const byNode = new Map<string, Trend>();
  const out: Trend[] = [];

  for (const t of trends) {
    const billing = canonicalTopic(t.word);
    if (billing !== t.word) {
      out.push({ ...t, word: billing, pattern: entityPattern(billing) });
      continue;
    }
    // A recognised entity or programme phrase is already a complete
    // identity. A longer remembered greeting cannot supply a better label.
    if (t.source === "captions" || t.hint === "Presenter" || t.hint === "Programme title" || entityPattern(t.word)) {
      out.push(t);
      continue;
    }
    const tt = topicTokens(t.word);
    let best: string | null = null;
    if (tt.size > 0) {
      for (const id of ids) {
        const nt = nodeTokens.get(id)!;
        if (nt.size <= tt.size || !isSubset(tt, nt)) continue;
        // Smallest strict superset wins; weight settles ties deterministically.
        if (
          best === null ||
          nt.size < nodeTokens.get(best)!.size ||
          (nt.size === nodeTokens.get(best)!.size && mem.nodes[id]!.weight > mem.nodes[best]!.weight)
        ) {
          best = id;
        }
      }
    }
    if (best === null) {
      out.push(t);
      continue;
    }

    const node = mem.nodes[best]!;
    // Heal the remembered casing from live evidence, word by word.
    if (node.label) {
      node.label = node.label
        .split(/\s+/)
        .map((w) => {
          if (normalize(w) !== normalize(t.word) || t.word.includes(" ")) return w;
          return labelQuality(t.word) > labelQuality(w) ? t.word : w;
        })
        .join(" ");
    }

    const word = prettyLabel(node.label ?? best);
    const pattern = [t.pattern ?? escapeRegex(t.word.toLowerCase()), escapeRegex(word.toLowerCase())].join("|");
    const existing = byNode.get(best);
    if (existing) {
      // Two fresh trends resolved to the same topic — one chip, not two.
      mergeSupport(existing, t);
      existing.pattern = [existing.pattern, escapeRegex(t.word.toLowerCase())].filter(Boolean).join("|");
      continue;
    }
    const canonical: Trend = { ...t, word, pattern, captionAliases: [t.word] };
    byNode.set(best, canonical);
    out.push(canonical);
  }

  // Distinct memory nodes can render identical display labels (punctuation and
  // casing variants collapsed by prettyLabel) — one display word gets one chip,
  // with the alias patterns merged so filtering still catches every variant.
  const byLabel = new Map<string, Trend>();
  const deduped: Trend[] = [];
  for (const t of out) {
    const key = t.word.toLowerCase();
    const existing = byLabel.get(key);
    if (existing) {
      mergeSupport(existing, t);
      if (t.pattern && t.pattern !== existing.pattern) {
        existing.pattern = [existing.pattern, t.pattern].filter(Boolean).join("|");
      }
      continue;
    }
    byLabel.set(key, t);
    deduped.push(t);
  }
  return deduped;
}

/** Round-trips the memory through storage, tolerating anything malformed. */
export function serializeMemory(mem: TopicMemory): string {
  return JSON.stringify(mem);
}

export function deserializeMemory(raw: string | null, now: number): TopicMemory {
  if (!raw) return emptyMemory(now);
  try {
    const parsed = JSON.parse(raw) as Partial<TopicMemory>;
    if (!parsed || typeof parsed !== "object" || !parsed.nodes || !parsed.edges) return emptyMemory(now);
    const mem = {
      nodes: parsed.nodes,
      edges: parsed.edges,
      seen: Array.isArray(parsed.seen) ? parsed.seen : [],
      bodies: Array.isArray(parsed.bodies) ? parsed.bodies : [],
      voices: Array.isArray(parsed.voices) ? parsed.voices : [],
      decayedAt: typeof parsed.decayedAt === "number" ? parsed.decayedAt : now,
    };
    mergeAliases(mem);
    return mem;
  } catch {
    return emptyMemory(now);
  }
}
