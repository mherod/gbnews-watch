import {
  createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject,
} from "react";
import type { CaptionWindow, ProgrammeStream } from "../src/wire";
import { Icon } from "./icon";
import { createRadio, type RadioState } from "./radio";
import { dismissClip, endReplay, keepListening, mentionClip, startReplay, type PlaybackRequest } from "./replay";
import { ukClock } from "./uk-time";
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

interface Controls {
  source?: ProgrammeStream | null;
  request: PlaybackRequest;
  replayFrame: RefObject<HTMLElement | null>;
  radio: RadioState;
  play: (word: string, at: number) => void;
  live: () => void;
  radioOnly: () => void;
  stop: () => void;
  finish: (word: string) => void;
  keep: () => void;
}

const Playback = createContext<Controls | null>(null);
export const usePlayback = () => useContext(Playback)!;

/** Live and replay share one playback request. TuneIn is live-only. */
export function PlaybackProvider({ programme, children }: { programme?: CaptionWindow; children: ReactNode }) {
  const source = useProgrammeStream(programme?.start);
  const [request, setRequest] = useState<PlaybackRequest>(null);
  const replayFrame = useRef<HTMLElement>(null);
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
    if (request?.kind === "replay" && !request.continuing && !source) setRequest(request.resume);
  }, [request, source, fallback]);

  const play = (word: string, at: number) => {
    if (!programme || !source) return;
    const clip = mentionClip(word, at, programme, source);
    if (!clip) return;
    const next = startReplay(request, clip, source.videoId, radio === "playing" || radio === "connecting");
    player.current?.stop();
    setRadio("idle");
    setRequest(next);
  };
  const finish = useCallback((word: string) => {
    setRequest(current => dismissClip(current, word));
  }, []);
  const keep = () => setRequest(keepListening);
  const watching = request?.kind === "live" && !request.radioOnly && source;
  const replay = request?.kind === "replay" ? request : null;
  return (
    <Playback.Provider value={{ source, request, replayFrame, radio, play, live, radioOnly: fallback, stop, finish, keep }}>
      <audio ref={audio} preload="none" />
      {children}
      {replay && (
        <section ref={replayFrame} id="replay-frame" aria-label={`Replay of ${replay.clip.word}`}
          className={replay.continuing ? "live-player" : "inline-replay"}>
          {replay.continuing && (
            <div className="player-bar">
              <strong role="status">
                {replay.failed ? "Replay unavailable" : replay.clip.word}
                <time dateTime={new Date(replay.clip.at).toISOString()}>Mention at {ukClock.format(replay.clip.at)} UK</time>
              </strong>
              <button type="button" onClick={live} autoFocus><Icon name="play" size={13} /> Go live</button>
              <button type="button" aria-label="Stop replay" onClick={stop}><Icon name="close" /></button>
            </div>
          )}
          {!replay.failed && (
            <YouTubePlayer videoId={replay.videoId} clip={replay.clip} continuing={replay.continuing}
              onEnd={() => setRequest(current => endReplay(current, replay))}
              onError={() => setRequest(current => current === replay ? { ...replay, failed: true } : current)} />
          )}
        </section>
      )}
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

export function ReplayControls() {
  const { request, live, stop, keep } = usePlayback();
  if (request?.kind !== "replay" || request.continuing) return null;
  return (
    <div className="replay-player" role="group" aria-label="Replay controls" aria-owns="replay-frame">
      <div className="player-bar">
        {request.failed ? <strong role="status">Replay unavailable</strong> : (
          <button type="button" className="replay-keep" onClick={keep}>
            <Icon name="headphones" size={16} /> Keep listening
          </button>
        )}
        <button type="button" onClick={live}>Go live</button>
        <button type="button" aria-label="Stop replay" onClick={stop}><Icon name="close" /></button>
      </div>
      {!request.failed && <div className="broadcast-video" aria-hidden="true" />}
    </div>
  );
}

const controls = {
  idle: { icon: "headphones", text: "Listen", suffix: " live", label: "Listen live to GB News", status: "" },
  live: { icon: "stop", text: "Stop", suffix: " live", label: "Stop GB News live", status: "GB News live player open" },
  replay: { icon: "play", text: "Go live", suffix: "", label: "Go live on GB News", status: "" },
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
