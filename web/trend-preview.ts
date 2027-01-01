type Preview = { word: string; pinned: boolean; at?: number } | null;
export type PreviewAction =
  | { type: "hover" | "focus" | "toggle" | "leave" | "dismiss"; word: string }
  | { type: "select"; word: string; at: number };

/** One quote for the whole row. Only a hover ends when the pointer leaves. */
export function trendPreview(current: Preview, action: PreviewAction): Preview {
  const { type, word } = action;
  const same = current?.word === word;
  switch (type) {
    case "hover": return same ? current : { word, pinned: false };
    case "focus": return same && current.pinned ? current : { word, pinned: true };
    case "select": return same ? { word, pinned: true, at: action.at } : current;
    case "toggle": return same && current.pinned ? null : { word, pinned: true };
    case "leave": return same && !current.pinned ? null : current;
    case "dismiss": return same ? null : current;
  }
}

/** Follow the newest mention until the reader navigates. A broadcast time
 * stays put as history fills in or new matches arrive at the other end. */
export function mentionIndex(mentions: readonly { at: number }[], at?: number) {
  const index = at === undefined ? -1 : mentions.findIndex(m => m.at >= at);
  return index < 0 ? mentions.length - 1 : index;
}

/** Leave taps, scrolling and diagonal drags to the browser. */
export function swipeStep(dx: number, dy: number) {
  if (Math.abs(dx) < 36 || Math.abs(dx) < 1.5 * Math.abs(dy)) return 0;
  return dx > 0 ? -1 : 1;
}
