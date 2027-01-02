/// <reference types="youtube" />
import { useEffect, useRef, useState } from "react";
import type { Clip } from "./replay";
import { clipPosition } from "./replay";

let api: Promise<void> | undefined;

// Nothing outside this site is loaded into the page until someone asks to listen.
function loadApi() {
  if (typeof YT !== "undefined" && YT.Player) return Promise.resolve();
  return api ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    const host = window as Window & { onYouTubeIframeAPIReady?: () => void };
    const timer = setTimeout(failed, 10_000);
    function failed() {
      clearTimeout(timer);
      script.remove();
      api = undefined;
      reject(new Error("Player unavailable"));
    }
    host.onYouTubeIframeAPIReady = () => { clearTimeout(timer); resolve(); };
    script.onerror = failed;
    script.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(script);
  });
}

interface Props {
  videoId: string;
  clip?: Clip;
  continuing?: boolean;
  onEnd: () => void;
  onError: () => void;
}

/** One visible, inline player. The official player owns playback, ads and captions. */
export function YouTubePlayer({ videoId, clip, continuing = false, onEnd, onError }: Props) {
  const mount = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onEnd, onError, continuing });
  callbacks.current = { onEnd, onError, continuing };
  const [prompt, setPrompt] = useState("");

  useEffect(() => {
    const box = mount.current!;
    let player: YT.Player | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let done = false;
    let started = false;
    const finish = (reason: "onEnd" | "onError") => {
      if (done) return;
      done = true;
      callbacks.current[reason]();
    };
    const timeout = setTimeout(() => finish("onError"), 15_000);
    const check = () => {
      if (callbacks.current.continuing) clearInterval(timer);
      if (!clip || !player || done || player.getPlayerState() !== YT.PlayerState.PLAYING) return;
      const position = clipPosition(clip, player.getCurrentTime(), started, callbacks.current.continuing);
      if (position !== "playing") finish(position === "finished" ? "onEnd" : "onError");
      started = true;
    };
    setPrompt("");
    void loadApi().then(() => {
      if (done) return;
      const node = document.createElement("div");
      box.replaceChildren(node);
      player = new YT.Player(node, {
        videoId, host: "https://www.youtube-nocookie.com",
        width: "100%", height: "100%",
        playerVars: {
          origin: location.origin, autoplay: 1, playsinline: 1, rel: 0,
          // Enforce a preview's end locally. A fixed YouTube end time would
          // also cut off listeners who opted to carry on mid-sentence.
          ...(clip && { start: clip.start }),
        },
        events: {
          onReady: () => { clearTimeout(timeout); },
          onError: () => finish("onError"),
          onAutoplayBlocked: () => { if (!done) setPrompt("Press play in the player to listen."); },
          onStateChange: ({ data }) => {
            if (done) return;
            if (data === YT.PlayerState.ENDED) finish("onEnd");
            if (data === YT.PlayerState.PLAYING) {
              setPrompt("");
              check();
              if (clip && !done && !callbacks.current.continuing) timer ??= setInterval(check, 250);
            }
          },
        },
      });
    }).catch(() => finish("onError"));
    return () => {
      done = true;
      clearTimeout(timeout);
      clearInterval(timer);
      player?.destroy();
      box.replaceChildren();
    };
  }, [videoId, clip]);

  return (
    <>
      <div className="broadcast-video" ref={mount} />
      {prompt && <p className="broadcast-prompt" role="status">{prompt}</p>}
    </>
  );
}
