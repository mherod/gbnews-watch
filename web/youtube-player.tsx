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
  onEnd: () => void;
  onError: () => void;
}

/** One visible, inline player. The official player owns playback, ads and captions. */
export function YouTubePlayer({ videoId, clip, onEnd, onError }: Props) {
  const mount = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onEnd, onError });
  callbacks.current = { onEnd, onError };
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
      if (!clip || !player || done || player.getPlayerState() !== YT.PlayerState.PLAYING) return;
      // The end parameter alone is ignored on some live broadcasts.
      const position = clipPosition(clip, player.getCurrentTime(), started);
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
          ...(clip && { start: clip.start, end: clip.end }),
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
              if (clip) timer ??= setInterval(check, 250);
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
