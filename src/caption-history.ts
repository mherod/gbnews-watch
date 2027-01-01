import type { RoomStore } from "./room-store";
import { broadcastsAt } from "./airtime";
import type { Programme } from "./schedule";
import { mergeCaptionHistory, type CaptionLine, type CaptionWindow } from "./wire";

// The live relay carries 40 cues. Overlap it even when speech is unusually fast.
const CHECKPOINT_MS = 60_000;
const CHECKPOINT_LINES = 30;

export interface CaptionStorage {
  storeFor?: (start: number) => RoomStore | null;
  /** Overlap the last checkpoint and the first live line after a restart. */
  relay?: RoomStore | null;
  /** The server following the shared relay must never publish its shorter view. */
  readOnly?: boolean;
}

interface HistoryOptions extends CaptionStorage {
  schedule: () => Promise<Programme[]>;
  onProgramme?: (slot: Programme) => void;
  now?: () => number;
}

async function loadLines(store: RoomStore) {
  const data = JSON.parse(await store.load() ?? "[]");
  return Array.isArray(data) ? data as CaptionLine[] : [];
}

/** Keep the longer transcript off the live socket and health poll. The source
 * checkpoints it even with no viewers. A cold reader joins that snapshot to
 * its live tail and never replays historical speech into the trend ranking. */
export function createCaptionHistory({ schedule, storeFor, relay, readOnly, onProgramme, now = Date.now }: HistoryOptions) {
  let lines: CaptionLine[] = [];
  let programme: CaptionWindow | undefined;
  let store: RoomStore | null | undefined;
  let restored: number | undefined;
  let nextCheck = 0;
  let pending = 0;
  let syncing: Promise<void> | undefined;

  async function sync() {
    const grid = await schedule().catch(() => []);
    const time = now();
    const { onAir, nextUp } = broadcastsAt(grid, time);
    if (onAir) {
      if (!readOnly) onProgramme?.(onAir);
      if (programme?.start !== +onAir.start) store = storeFor?.(+onAir.start);
      programme = { start: +onAir.start, end: +onAir.end };
    } else if (programme && time >= programme.end) {
      programme = undefined;
      store = undefined;
    }
    nextCheck = Math.min(time + CHECKPOINT_MS, programme?.end ?? Infinity, nextUp ? +nextUp.start : Infinity);
    pending = 0;
    let saved: CaptionLine[] = [];
    if (programme && store && (readOnly || restored !== programme.start)) {
      // Don't replace a longer snapshot if the first read failed. Retry on
      // the next checkpoint, keeping everything received in the meantime.
      restored = undefined;
      const [snapshot, latest] = await Promise.all([
        loadLines(store), relay ? loadLines(relay).catch(() => []) : [],
      ]);
      // Keep cues that arrived while the previous programme was loading.
      if (now() >= programme.end) return;
      saved = snapshot.concat(latest);
      restored = programme.start;
    }
    lines = mergeCaptionHistory(saved, lines, now(), programme);
    if (!readOnly && programme && store && lines.length) {
      await store.save(JSON.stringify(lines), { expireAtMs: programme.end });
    }
  }

  function refresh() {
    syncing ??= sync().catch(error => {
      console.warn("programme captions unavailable:", error);
      nextCheck = now() + 10_000;
    }).finally(() => { syncing = undefined; });
    return syncing;
  }

  return {
    record(line: CaptionLine) {
      // Readers already have the live relay. Fetch a checkpoint only when
      // someone asks for history, never on each polling instance's timer.
      if (readOnly) return;
      lines.push(line);
      pending++;
      if (now() >= nextCheck || pending >= CHECKPOINT_LINES) void refresh();
    },
    async read(tail: readonly CaptionLine[] = []) {
      if (syncing || now() >= nextCheck) await refresh();
      // A slow store read can straddle a handover.
      if (programme && now() >= programme.end) await refresh();
      return {
        programmeStart: programme?.start ?? null,
        captions: mergeCaptionHistory(lines, tail, now(), programme),
        // An incomplete restore should not strand a new tab with only the tail.
        ...(programme && store && restored !== programme.start && { retry: true }),
      };
    },
  };
}
