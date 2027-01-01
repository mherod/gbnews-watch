// The station path works without TuneIn's per-listener and programme parameters.
const stream = "https://tunein-live-e.cdnstream1.com/4994_128.mp3";

export type RadioState = "idle" | "connecting" | "playing" | "error";
type Player = Pick<HTMLAudioElement,
  "src" | "play" | "pause" | "load" | "removeAttribute" | "addEventListener" | "paused" | "ended" | "error"
>;

/** Stop discards the buffer so the next press always joins the live broadcast. */
export function createRadio(audio: Player, update: (state: RadioState) => void) {
  let session: AbortController | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  function stop(state: "idle" | "error" = "idle") {
    if (!session) return;
    session.abort();
    session = undefined;
    clearTimeout(timeout);
    timeout = undefined;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    update(state);
  }

  function toggle() {
    if (session) return stop();
    session = new AbortController();
    const { signal } = session;
    // A cancelled play() can reject after a subsequent press has started a new stream.
    const fail = () => { if (!signal.aborted) stop("error"); };
    const buffering = () => {
      update("connecting");
      timeout ??= setTimeout(fail, 15_000);
    };
    audio.addEventListener("playing", () => {
      clearTimeout(timeout);
      timeout = undefined;
      update("playing");
    }, { signal });
    audio.addEventListener("waiting", buffering, { signal });
    // Some browsers fire pause before ended. A live stream ending needs a retry.
    audio.addEventListener("pause", () => {
      if (audio.paused) stop(audio.ended || audio.error ? "error" : "idle");
    }, { signal });
    audio.addEventListener("ended", fail, { signal });
    audio.addEventListener("error", fail, { signal });

    buffering();
    audio.src = stream;
    void audio.play().catch(fail);
  }

  return { toggle, stop };
}
