import { useState } from "react";
import type { CaptionLine } from "../src/wire";
import { Icon } from "./icon";

/** Lines on screen. The box keeps this height, so new speech never moves the feed. */
const LINES = 3;
/** Speech pauses for adverts and music. After this long the last words are history. */
const QUIET_MS = 30_000;

/**
 * Live subtitles. Each caption keeps its own row, because running them together
 * would re-wrap the whole passage every time the oldest one leaves.
 * Deliberately not a live region: a screen reader would never stop talking.
 */
export function Captions({ lines, now }: { lines: CaptionLine[]; now: number }) {
  const [shown, setShown] = useState(true);
  const latest = lines.at(-1);
  if (!latest) return null;
  const quiet = now - Date.parse(latest.at) > QUIET_MS;
  return (
    <section className="captions" aria-label="Live subtitles">
      <span className="captions__label"><Icon name="captions" size={19} /><span>Subtitles</span></span>
      <div id="captions-text" className="captions__text" hidden={!shown}>
        {quiet ? <p className="quiet">Waiting for subtitles…</p>
          : lines.slice(-LINES).map(line => <p key={line.at}>{line.text}</p>)}
      </div>
      <button type="button" className="captions__toggle" aria-expanded={shown} aria-controls="captions-text"
        aria-label={shown ? "Hide subtitles" : "Show subtitles"} onClick={() => setShown(!shown)}>
        {shown ? "Hide" : "Show"}<Icon name="down" size={15} />
      </button>
    </section>
  );
}
