type Preview = { word: string; pinned: boolean } | null;
export type PreviewAction = { type: "hover" | "focus" | "toggle" | "leave" | "dismiss"; word: string };

/** One quote for the whole row. Only a hover ends when the pointer leaves. */
export function trendPreview(current: Preview, { type, word }: PreviewAction): Preview {
  const same = current?.word === word;
  switch (type) {
    case "hover": return same ? current : { word, pinned: false };
    case "focus": return { word, pinned: true };
    case "toggle": return same && current.pinned ? null : { word, pinned: true };
    case "leave": return same && !current.pinned ? null : current;
    case "dismiss": return same ? null : current;
  }
}
