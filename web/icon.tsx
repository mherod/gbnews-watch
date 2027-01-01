const paths = {
  tv: "M4 5h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM8 21h8",
  captions: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM6 11.5h4m3 0h5M6 15h7m3 0h2",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  external: "M6 18 18 6M7 6h11v11",
  up: "M12 20V4m-7 7 7-7 7 7",
  reply: "M10 6 4 12l6 6M4 12h10c4 0 6 2 6 6",
  comments: "M20 12a8 8 0 0 1-8 8 9 9 0 0 1-4-.95L3 20l1.3-4.7A8 8 0 1 1 20 12Z",
  heart: "M12 20 4 12a5 5 0 1 1 8-6 5 5 0 1 1 8 6Z",
  down: "M5 9l7 7 7-7",
  close: "M6 6l12 12M6 18 18 6",
  pause: "M8 5v14M16 5v14",
  play: "M6 4 19 12 6 20Z",
  headphones: "M3 15v-3a9 9 0 0 1 18 0v3M3 13h3a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM21 13h-3a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2Z",
  stop: "M6 6h12v12H6Z",
  loading: "M12 3a9 9 0 1 1-9 9",
  retry: "M3 11a9 9 0 1 1 2 7M3 5v6h6",
  echo: "M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3",
  mic: "M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5 10v1a7 7 0 0 0 14 0v-1m-7 8v4m-3 0h6",
  trend: "M2 17 9 10l4 4 8-8M15 6h6v6",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  moon: "M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10Z",
  users: "M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 20a8 7 0 0 1 16 0M17 4a4 4 0 0 1 0 8m1 2a7 7 0 0 1 4 6",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  map: "M8 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm14 4a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm-11 8a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 7l8 2M6 9l1 6m4 1 5-4",
  flag: "M5 21V4c5-5 8 4 15 0v10c-7 4-10-5-15 0",
  dislike: "M7 4h11a2 2 0 0 1 2 1.5l2 7A2 2 0 0 1 20 15h-6v4a2 2 0 0 1-3.8 1L7 14H3V4Zm0 0v10",
};

export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  const solid = name === "play" || name === "stop";
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill={solid ? "currentColor" : "none"}
      stroke="currentColor" strokeWidth={name === "pause" ? 3.5 : 1.85} strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}
