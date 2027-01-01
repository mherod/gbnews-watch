import {
  createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode,
} from "react";
import type { CaptionWindow, ProgrammeStream } from "../src/wire";
import { Icon } from "./icon";
import { createRadio, type RadioState } from "./radio";
import { mentionClip, type Clip } from "./replay";
import { YouTubePlayer } from "./youtube-player";

function useProgrammeStream(start?: number) {
  const [result, setResult] = useState<{ start: number; source: ProgrammeStream | null }>();
  useEffect(() => {
    if (start === undefined) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    const load = async () => {
      let source: ProgrammeStream | null = null;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        const response = await fetch("/api/programme-stream", { signal });
        const data = response.ok && await response.json();
        if (data?.programmeStart === start && Number.isFinite(data.startedAt)
          && typeof data.videoId === "string" && /^[\w-]{11}$/.test(data.videoId)) {
          source = data;
        }
      } catch { /* The audio-only station remains available. */ }
      if (controller.signal.aborted) return;
      setResult({ start, source });
      // The broadcaster sometimes opens a new stream just after the listed time.
      if (!source) retry = setTimeout(load, Date.now() - start < 120_000 ? 15_000 : 90_000);
    };
    void load();
    return () => { controller.abort(); clearTimeout(retry); };
  }, [start]);
  return start === undefined ? null : result?.start === start ? result.source : undefined;
}

type Live = { kind: "live"; radioOnly?: boolean };
type Request = Live | {
  kind: "replay"; clip: Clip; resume: Live | null; failed?: boolean;
};
interface Controls {
  source?: ProgrammeStream | null;
  request: Request | null;
  radio: RadioState;
  play: (word: string, at: number) => void;
  live: () => void;
  radioOnly: () => void;
  stop: () => void;
  finish: (word: string) => void;
  fail: () => void;
}

const Playback = createContext<Controls | null>(null);
export const usePlayback = () => useContext(Playback)!;

/** Live and replay share one playback request. TuneIn is live-only. */
export function PlaybackProvider({ programme, children }: { programme?: CaptionWindow; children: ReactNode }) {
  const source = useProgrammeStream(programme?.start);
  const [request, setRequest] = useState<Request | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const player = useRef<ReturnType<typeof createRadio> | null>(null);
  const [radio, setRadio] = useState<RadioState>("idle");
  const stop = useCallback(() => {
    setRequest(null);
    player.current?.stop();
    setRadio("idle");
  }, []);
  useEffect(() => {
    player.current = createRadio(audio.current!, setRadio);
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      player.current?.stop();
      player.current = null;
    };
  }, [stop]);

  const fallback = useCallback(() => {
    setRequest(null);
    player.current?.toggle();
  }, []);
  const live = () => {
    if (source === null || (request?.kind === "replay" && request.resume?.radioOnly)) return fallback();
    player.current?.stop();
    setRadio("idle");
    setRequest({ kind: "live" });
  };
  useEffect(() => {
    if (request?.kind === "live" && (request.radioOnly || source === null)) fallback();
    if (request?.kind === "replay" && !source) setRequest(request.resume);
  }, [request, source, fallback]);

  const play = (word: string, at: number) => {
    const clip = programme && source && mentionClip(word, at, programme, source);
    if (!clip) return;
    const resume: Live | null = request?.kind === "replay" ? request.resume
      : radio === "playing" || radio === "connecting" ? { kind: "live", radioOnly: true } : request;
    player.current?.stop();
    setRadio("idle");
    setRequest({ kind: "replay", clip, resume });
  };
  const finish = useCallback((word: string) => {
    setRequest(current => current?.kind === "replay" && current.clip.word === word ? current.resume : current);
  }, []);
  const fail = () => setRequest(current => current?.kind === "replay" ? { ...current, failed: true } : current);
  const watching = request?.kind === "live" && !request.radioOnly && source;
  return (
    <Playback.Provider value={{ source, request, radio, play, live, radioOnly: fallback, stop, finish, fail }}>
      <audio ref={audio} preload="none" />
      {children}
      {watching && (
        <section className="live-player" aria-label="GB News live">
          <div className="player-bar">
            <strong>GB News live</strong>
            <button type="button" onClick={fallback} title="Switch to TuneIn radio">
              <Icon name="headphones" size={16} /> Radio only
            </button>
            <button type="button" aria-label="Stop live playback" onClick={stop}><Icon name="close" /></button>
          </div>
          <YouTubePlayer videoId={watching.videoId} onError={fallback} onEnd={fallback} />
        </section>
      )}
    </Playback.Provider>
  );
}

export function ReplayPlayer({ word }: { word: string }) {
  const { source, request, live, stop, fail, finish } = usePlayback();
  if (request?.kind !== "replay" || request.clip.word !== word || !source) return null;
  return (
    <section className="replay-player" aria-label={`Replay of ${word}`}>
      <div className="player-bar">
        <strong role="status">{request.failed ? "Replay unavailable" : "Replay"}</strong>
        <button type="button" onClick={live}><Icon name="play" size={13} /> Listen live</button>
        <button type="button" aria-label="Stop replay" onClick={stop}><Icon name="close" /></button>
      </div>
      {!request.failed && (
        <YouTubePlayer videoId={source.videoId} clip={request.clip} onError={fail} onEnd={() => finish(word)} />
      )}
    </section>
  );
}

const controls = {
  idle: { icon: "headphones", text: "Listen", suffix: " live", label: "Listen live to GB News", status: "" },
  live: { icon: "stop", text: "Stop", suffix: " live", label: "Stop GB News live", status: "GB News live player open" },
  replay: { icon: "play", text: "Live", suffix: " now", label: "Live now on GB News", status: "" },
  loading: { icon: "loading", text: "Cancel", suffix: "", label: "Cancel loading GB News", status: "Finding the live programme" },
  connecting: { icon: "loading", text: "Cancel", suffix: "", label: "Cancel connecting to TuneIn", status: "Connecting to TuneIn radio" },
  playing: { icon: "stop", text: "Stop", suffix: " radio", label: "Stop TuneIn radio", status: "Playing GB News Radio on TuneIn" },
  error: { icon: "retry", text: "Retry", suffix: " radio", label: "Retry TuneIn radio", status: "Radio unavailable. Press Retry to reconnect." },
} as const;

export function ListenButton() {
  const { request, source, radio, live, radioOnly, stop } = usePlayback();
  const state = request?.kind === "live" && !source ? "loading" : request?.kind ?? radio;
  const { icon, text, suffix, label, status } = controls[state];
  const action = state === "error" ? radioOnly : state === "idle" || state === "replay" ? live : stop;
  return (
    <>
      <button className="listen" data-state={state} type="button" aria-label={label}
        title={state === "error" ? status : label} onClick={action}>
        <Icon name={icon} size={17} />
        <span>{text}<span className="listen__suffix">{suffix}</span></span>
      </button>
      <span className="sr-only" role="status">{status}</span>
    </>
  );
}
