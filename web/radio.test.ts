import { expect, jest, test } from "bun:test";
import { createRadio, type RadioState } from "./radio";

class TestAudio extends EventTarget {
  src = "";
  paused = true;
  ended = false;
  error = null;
  loads = 0;
  plays = 0;
  result = Promise.resolve();
  play() {
    this.paused = false;
    this.plays++;
    return this.result;
  }
  pause() { this.paused = true; }
  removeAttribute(name: string) { if (name === "src") this.src = ""; }
  load() { this.loads++; }
  emit(name: string) { this.dispatchEvent(new Event(name)); }
}

function setup() {
  const audio = new TestAudio();
  const states: RadioState[] = [];
  const radio = createRadio(audio, state => states.push(state));
  return { audio, states, ...radio };
}

test("radio only connects on demand, stops downloading and rejoins the live station", () => {
  const { audio, states, toggle, stop } = setup();
  expect([audio.plays, audio.src]).toEqual([0, ""]);
  toggle();
  const url = "https://tunein-live-e.cdnstream1.com/4994_128.mp3";
  expect(audio.src).toBe(url);
  expect(states).toEqual(["connecting"]);
  audio.emit("playing");
  toggle();
  expect([audio.paused, audio.src, audio.loads]).toEqual([true, "", 1]);
  audio.emit("error");
  expect(states).toEqual(["connecting", "playing", "idle"]);
  toggle();
  expect([audio.src, audio.plays]).toEqual([url, 2]);
  stop();
  stop();
  expect(audio.loads).toBe(2);
});

test("a late rejection after Cancel cannot stop the next stream", async () => {
  const { audio, states, toggle, stop } = setup();
  const pending = Promise.withResolvers<void>();
  audio.result = pending.promise;
  toggle();
  toggle();
  audio.result = Promise.resolve();
  toggle();
  audio.emit("playing");
  pending.reject(new Error("aborted"));
  await Promise.resolve();
  expect(states).toEqual(["connecting", "idle", "connecting", "playing"]);
  expect(audio.paused).toBe(false);
  stop();
});

test("failed playback and a dropped station both allow a fresh retry", async () => {
  const { audio, states, toggle } = setup();
  audio.result = Promise.reject(new Error("playback blocked"));
  toggle();
  await Promise.resolve();
  expect([states.at(-1), audio.src]).toEqual(["error", ""]);
  audio.result = Promise.resolve();
  for (const cause of ["error", "ended", "pause"]) {
    toggle();
    audio.emit("playing");
    audio.ended = cause === "pause";
    audio.paused = true;
    audio.emit(cause);
    expect([states.at(-1), audio.src]).toEqual(["error", ""]);
  }
});

test("an external pause releases the station without automatically restarting it", () => {
  const { audio, states, toggle } = setup();
  toggle();
  audio.emit("playing");
  audio.pause();
  audio.emit("pause");
  expect([states.at(-1), audio.src, audio.plays]).toEqual(["idle", "", 1]);
});

test("buffering has a deadline which clears when audio starts or the user cancels", () => {
  jest.useFakeTimers();
  try {
    const { audio, states, toggle } = setup();
    toggle();
    audio.emit("playing");
    jest.advanceTimersByTime(20_000);
    expect(states.at(-1)).toBe("playing");
    audio.emit("waiting");
    expect(states.at(-1)).toBe("connecting");
    jest.advanceTimersByTime(10_000);
    audio.emit("waiting");
    jest.advanceTimersByTime(5_000);
    expect([states.at(-1), audio.src]).toEqual(["error", ""]);
    toggle();
    toggle();
    jest.advanceTimersByTime(20_000);
    expect(states.at(-1)).toBe("idle");
  } finally {
    jest.useRealTimers();
  }
});
