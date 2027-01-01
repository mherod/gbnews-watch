import { useEffect, useRef, useState } from "react";
import { listings } from "../src/airtime";
import type { WireProgramme } from "../src/schedule";
import { Icon } from "./icon";
import { LondonSkyline } from "./london-skyline";
import { createRadio, type RadioState } from "./radio";

const zone = "Europe/London";
const date = new Intl.DateTimeFormat("en-GB", {
  weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: zone,
});
const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: zone,
});
const slot = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone });
const presenters = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

function ThemeButton() {
  const [system] = useState(() => window.matchMedia("(prefers-color-scheme: dark)"));
  const [dark, setDark] = useState(() => {
    const theme = document.documentElement.dataset.theme;
    return theme ? theme === "dark" : system.matches;
  });
  useEffect(() => {
    const sync = () => {
      if (!document.documentElement.dataset.theme) setDark(system.matches);
    };
    system.addEventListener("change", sync);
    return () => system.removeEventListener("change", sync);
  }, [system]);
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#111316" : "#f8f7f3");
  }, [dark]);
  const next = dark ? "light" : "dark";
  const label = `Use ${next} mode`;
  return (
    <button className="theme" type="button" aria-label={label} data-tooltip={label} onClick={() => {
      const followSystem = system.matches === !dark;
      if (followSystem) delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = next;
      try {
        if (followSystem) localStorage.removeItem("gbnews-watch:theme");
        else localStorage.setItem("gbnews-watch:theme", next);
      } catch { /* Storage is optional. */ }
      setDark(!dark);
    }}>
      <Icon name={dark ? "sun" : "moon"} size={19} />
    </button>
  );
}

const radioControls = {
  idle: { icon: "headphones", text: "Listen", suffix: " live", label: "Listen live to GB News Radio", status: "" },
  connecting: { icon: "loading", text: "Cancel", suffix: "", label: "Cancel connecting to GB News Radio", status: "Connecting to GB News Radio" },
  playing: { icon: "stop", text: "Stop", suffix: " radio", label: "Stop GB News Radio", status: "Playing GB News Radio live" },
  error: { icon: "retry", text: "Retry", suffix: " radio", label: "Retry GB News Radio", status: "Radio unavailable. Press Retry to reconnect." },
} as const;

function ListenButton() {
  const audio = useRef<HTMLAudioElement>(null);
  const radio = useRef<ReturnType<typeof createRadio> | null>(null);
  const [state, setState] = useState<RadioState>("idle");
  useEffect(() => {
    const player = createRadio(audio.current!, setState);
    radio.current = player;
    const stop = () => player.stop();
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      stop();
      radio.current = null;
    };
  }, []);
  const { icon, text, suffix, label, status } = radioControls[state];
  return (
    <>
      <audio ref={audio} preload="none" />
      <button className="listen" data-state={state} type="button" aria-label={label}
        title={state === "error" ? status : label} onClick={() => radio.current?.toggle()}>
        <Icon name={icon} size={17} />
        <span>{text}<span className="listen__suffix">{suffix}</span></span>
      </button>
      <span className="sr-only" role="status">{status}</span>
    </>
  );
}

export function Masthead({ now }: { now: number }) {
  return (
    <header className="masthead">
      <div className="wrap masthead__row">
        <h1>
          <svg aria-hidden="true" width="38" height="34" viewBox="0 0 38 34" fill="currentColor">
            <path d="M2 2h15v15L6 31H1l6-14H2zm20 0h15v15L26 31h-5l6-14h-5z" />
          </svg>
          <span>Have Your <em>Say</em></span>
        </h1>
        <time dateTime={new Date(now).toISOString()}>
          <span>{date.format(now)}</span>
          <b>{clock.format(now)} UK</b>
        </time>
        <ThemeButton />
        <ListenButton />
        <a className="watch" href="https://www.gbnews.com/watch/live" target="_blank" rel="noreferrer"
          aria-label="Watch GB News live">
          <Icon name="play" size={15} />
          <span>Watch <span className="station">GB News</span></span>
          <Icon name="external" size={16} />
        </a>
      </div>
    </header>
  );
}

export function OnAir({ programme, next, now }: { programme?: WireProgramme; next?: WireProgramme; now: number }) {
  const source = listings[programme?.source ?? "gbnews"];
  const times = programme && `${slot.format(Date.parse(programme.start))} – ${slot.format(Date.parse(programme.end))}`;
  const billing = programme && `${programme.title} ${programme.description}`.toLowerCase();
  const showPresenters = programme?.presenters.some(name => !billing?.includes(name.toLowerCase()));
  return (
    <section className="onair" aria-label="On GB News" aria-live="polite" aria-atomic="true">
      <LondonSkyline time={slot.format(now)} />
      <div className="onair__copy">
        <div className="onair__line">
          {programme && (
            <span className={programme.type.toLowerCase() === "live" ? "air-badge live" : "air-badge"}>
              {programme.type || "On air"}
            </span>
          )}
          <span>GB News</span>
          {times && (
            <a className="slot" href={source.url} target="_blank" rel="noreferrer"
              title={`UK broadcast times from ${source.name}`}
              aria-label={`${times} UK time, view listings on ${source.name}`}>
              {times} <Icon name="external" size={14} />
            </a>
          )}
        </div>
        <h2>{programme?.title || "The live conversation"}</h2>
        {programme && (programme.description || showPresenters) && (
          <div className="onair__desc">
            {showPresenters && <p className="onair__host">With {presenters.format(programme.presenters)}</p>}
            {programme.description && <p>{programme.description}</p>}
          </div>
        )}
        {next && (
          <p className="onair__next" title={next.description || undefined}>
            <strong>Up next</strong>
            <span>{slot.format(Date.parse(next.start))}</span>
            <span>{next.title}</span>
          </p>
        )}
      </div>
    </section>
  );
}

export { slot as ukTime, clock as ukClock };
