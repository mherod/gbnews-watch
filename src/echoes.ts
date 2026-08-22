/**
 * Collapses identical messages posted by different accounts into one card —
 * retweet semantics: the earliest poster is the original author, later posters
 * are "echoes" acknowledged on the same card rather than repeated below it.
 */

/** The slice of a feed item the collapser needs. */
export interface EchoSource {
  uuid: string;
  author: string;
  body: string;
  kind: string;
  timeMs: number;
}

export interface Echo {
  uuid: string;
  author: string;
  timeMs: number;
}

export type Echoed<T> = T & {
  /** Later posters of this same message, newest first. */
  echoes?: Echo[];
  /** When this card last happened — original post or latest echo. */
  bumpAt: number;
};

/**
 * Only messages long enough to be an unmistakable copy collapse — two people
 * independently typing "Good evening all" is not a repost.
 */
export const MIN_ECHO_LENGTH = 40;

/** Whitespace-insensitive, case-insensitive identity of a message body. */
export function echoKey(body: string): string {
  return body.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Folds duplicate top-level messages. `items` arrive newest-first (feed
 * order); the returned list is also newest-first, with each duplicated
 * message reduced to its earliest posting carrying the later posters as
 * `echoes` and `bumpAt` set to the latest posting so the card surfaces when
 * an echo lands. Replies and short messages pass through untouched.
 */
export function collapseEchoes<T extends EchoSource>(items: readonly T[]): Echoed<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    if (item.kind === "reply") continue;
    const key = echoKey(item.body);
    if (key.length < MIN_ECHO_LENGTH) continue;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }

  const drop = new Set<string>();
  const originals = new Map<string, Echoed<T>>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Oldest posting is the original; ties keep the later-in-list (older) one.
    let original = group[0]!;
    for (const item of group) if (item.timeMs <= original.timeMs) original = item;
    const echoes = group
      .filter((item) => item !== original)
      .map((item) => ({ uuid: item.uuid, author: item.author, timeMs: item.timeMs }))
      .sort((a, b) => b.timeMs - a.timeMs);
    for (const e of echoes) drop.add(e.uuid);
    originals.set(original.uuid, {
      ...original,
      echoes,
      bumpAt: Math.max(original.timeMs, echoes[0]?.timeMs ?? original.timeMs),
    });
  }

  const out: Echoed<T>[] = [];
  for (const item of items) {
    if (drop.has(item.uuid)) continue;
    out.push(originals.get(item.uuid) ?? { ...item, bumpAt: item.timeMs });
  }
  return out;
}
