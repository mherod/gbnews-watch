import { canonicalTopic, entityPattern, matchEntityAt } from "./entities";
import type { Programme, WireProgramme } from "./schedule";
import { canStandAlone, isContentWord, normalize, stripNonProse, termRegex } from "./trending";

type Slot = Programme | WireProgramme;
export type ProgrammeReason = "Programme title" | "Presenter" | "Programme description";
const words = (text: string) => stripNonProse(text).match(/[\p{L}][\p{L}\p{N}]*(?:['’]s)?/gu) ?? [];
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const time = (value: Date | string) => typeof value === "string" ? Date.parse(value) : +value;
const generic = new Set(("join bring welcome live news new gbn show special replay today tonight morning evening " +
  "watch latest story debate discussion family channel viewer guest presenter host every week hour style " +
  "current affair headline interview issue coverage report top update highlights edition").split(" ").map(normalize));
const keyFor = (s: string) => s.toLowerCase().replace(/['’]s\b/g, "s");
const ambiguous = new Set(["will", "bill", "mark", "may", "hope", "rose", "dawn", "grace", "rich", "frank", "rob"]);

/** Score only language the audience actually uses. Repeated programme
 * descriptions count once each when estimating common schedule vocabulary. */
export function programmeHints(slot: Slot | undefined, grid: readonly Slot[]) {
  if (!slot) return undefined;
  const frequency = new Map<string, number>();
  const docs = new Set(grid.map(p => p.description).filter(Boolean));
  for (const description of docs) {
    for (const stem of new Set(words(description).map(normalize))) {
      frequency.set(stem, (frequency.get(stem) ?? 0) + 1);
    }
  }
  const distinctive = (stem: string) => isContentWord(stem) && !generic.has(stem)
    && (docs.size < 5 || (frequency.get(stem) ?? 0) / docs.size < 0.25);
  const synopsis = new Set(words(slot.description).map(normalize).filter(distinctive));
  const title = slot.title.replace(/\s+with\s+.*$/i, "").replace(/\s+(?:live|replay|special)$/i, "").trim();
  const parts = words(title);
  const titleStems = parts.map(normalize);
  const significant = new Set(titleStems.filter(s => isContentWord(s) && !generic.has(s)));
  // A two-word overlap can explain a longer phrase ("Happy New Year").
  // The audience's phrase keeps its own identity and count.
  const titlePairs = new Set<string>();
  for (let i = 1; i < titleStems.length; i++) {
    const a = titleStems[i - 1]!, b = titleStems[i]!;
    if (isContentWord(a) && isContentWord(b) && (significant.has(a) || significant.has(b))) {
      titlePairs.add(a + " " + b);
    }
  }

  // These aliases live for just one slot. Never register a presenter's first
  // name or a programme's initials in the global entity dictionary.
  const cues = new Map<string, { reason: ProgrammeReason; pattern: string }>();
  const aliases = new Map<string, string>();
  const names = [...new Set(slot.presenters.map(n => canonicalTopic(n.trim())).filter(Boolean))];
  const presenters = names.map(display => {
    const first = display.split(/\s+/)[0]!;
    const simple = first.toLowerCase();
    const unique = names.filter(name => name.split(/\s+/)[0]?.toLowerCase() === simple).length === 1;
    const safe = unique && first.length >= 4 && !ambiguous.has(simple) && !generic.has(normalize(simple)) && isContentWord(simple);
    const pattern = [entityPattern(display) ?? escape(display)];
    if (display !== first) aliases.set(keyFor(display), display);
    if (safe && !matchEntityAt([first], 0)) {
      aliases.set(simple, display);
      pattern.push(escape(first));
    }
    const source = pattern.join("|");
    cues.set(display, { reason: "Presenter", pattern: source });
    return { display, first, pattern: source, re: termRegex(display, source) };
  });

  // A short multi-word title yields both its spelling and a conservative
  // initialism. Keep the year in "New Year's Eve" across apostrophe variants.
  if (parts.length >= 2 && parts.length <= 5 && significant.size >= 2 && !cues.has(title)
      && parts.join(" ") === title && !matchEntityAt(parts, 0)) {
    const pattern = parts.map(word => escape(word).replace(/['’]s$/i, "['’]?s")).join("\\s+");
    aliases.set(keyFor(title), title);
    let source = pattern;
    const initials = parts.map(p => p[0]).join("");
    if (parts.length >= 3 && /^[A-Z]+$/.test(initials) && !matchEntityAt([initials], 0) && !aliases.has(keyFor(initials))
        && isContentWord(initials.toLowerCase()) && canStandAlone(normalize(initials))) {
      aliases.set(initials.toLowerCase(), title);
      source += "|" + initials;
    }
    cues.set(title, { reason: "Programme title", pattern: source });
  }

  const starts = new Set([...aliases.keys()].map(k => k.split(" ")[0]!));
  return {
    title: slot.title, start: time(slot.start), end: time(slot.end), presenters, cues, titlePairs,
    resolve(label: string) {
      return aliases.get(keyFor(label.trim().replace(/\s+/g, " ")));
    },
    match(tokens: string[], matches: RegExpExecArray[], i: number) {
      if (!starts.has(keyFor(tokens[i]!))) return null;
      let key = "";
      let best = null;
      for (let j = i; j < Math.min(i + 5, tokens.length); j++) {
        if (j > i) {
          const prev = matches[j - 1]!;
          const gap = prev.input.slice(prev.index + prev[0].length, matches[j]!.index);
          if (!/^\s+$/.test(gap)) break;
        }
        key += (j === i ? "" : " ") + keyFor(tokens[j]!);
        const canonical = aliases.get(key) ?? (/['’]s$/i.test(tokens[j]!) ? aliases.get(key.slice(0, -1)) : undefined);
        if (canonical) best = { canonical, length: j - i + 1 };
      }
      return best;
    },
    reason(word: string): ProgrammeReason | undefined {
      const cue = cues.get(word);
      if (cue) return cue.reason;
      const stems = words(word).map(normalize);
      if (stems.length === 1 && significant.has(stems[0]!)) return "Programme title";
      if (stems.some((s, i) => i > 0 && titlePairs.has(stems[i - 1] + " " + s))) return "Programme title";
      if (stems.length && stems.every(s => synopsis.has(s))) return "Programme description";
    },
  };
}

export type ProgrammeHints = ReturnType<typeof programmeHints>;
