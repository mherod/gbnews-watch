/** Shared by the schedule fetcher and the links in the programme header. */
export const listings = {
  tvweek: { name: "TVWeek", url: "https://www.tvweek.co.uk/channels/gb-news/" },
  gbnews: { name: "GB News", url: "https://www.gbnews.com/watch/schedule" },
};

const timestamp = (value: Date | string) => typeof value === "string" ? Date.parse(value) : value.getTime();

/** Use the same boundaries in the server's room, the API and a tab between polls.
 * The latest start wins overlaps. Zero-length continuity entries never air. */
export function broadcastsAt<T extends { start: Date | string; end: Date | string }>(
  programmes: readonly T[], now: number,
) {
  let onAir: T | undefined;
  let nextUp: T | undefined;
  let currentStart = -Infinity;
  let nextStart = Infinity;
  for (const programme of programmes) {
    const start = timestamp(programme.start);
    const end = timestamp(programme.end);
    if (start <= now && now < end && start >= currentStart) {
      onAir = programme;
      currentStart = start;
    }
    if (start > now && start < nextStart && end > start) {
      nextUp = programme;
      nextStart = start;
    }
  }
  return { onAir, nextUp };
}
