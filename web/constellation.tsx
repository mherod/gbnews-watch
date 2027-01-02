import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { scaleSqrt } from "d3-scale";
import type { TopicGraph, TopicNode } from "../src/graph";
import { placeTopics, seatsFor, type Seat } from "./topic-layout";
import "./constellation.css";

// Keep the scale fixed across polls. The halo is outside the measured disc.
const diameter = scaleSqrt().domain([1, 40]).range([12, 50]).clamp(true);

function feeling(node: TopicNode) {
  if (node.sentiment === null) return "Unscored";
  if (node.sentiment > 0) return "Positive";
  if (node.sentiment < 0) return "Negative";
  return "Neutral";
}

function describe(node: TopicNode) {
  const broadcast = node.onAir?.[0];
  const count = node.voicesCapped ? `at least ${node.voices} voices`
    : `${node.voices} ${node.voices === 1 ? "voice" : "voices"}`;
  const attribution = broadcast ? ` · ${Math.round(broadcast.share * 100)}% during ${broadcast.title}` : "";
  return `${node.label} · ${count} · ${feeling(node)}${attribution}`;
}

export const Constellation = memo(function Constellation({ graph, filter, onToggle, hostRe }: {
  graph: TopicGraph;
  filter: string | null;
  onToggle: (topic: string) => void;
  hostRe?: RegExp | null;
}) {
  const plot = useRef<HTMLDivElement>(null);
  const last = useRef(new Map<string, Seat>());
  const [seats, setSeats] = useState(() => seatsFor(400));
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = plot.current!;
    const resize = () => {
      if (el.clientWidth) setSeats(seatsFor(el.clientWidth));
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    return () => observer.disconnect();
  }, []);

  const positions = useMemo(() => placeTopics(graph, seats, last.current), [graph, seats]);
  useLayoutEffect(() => { last.current = positions; }, [positions]);
  const nodes = graph.nodes.slice(0, seats.length);
  const pointed = nodes.find(n => n.id === (hover ?? focus));
  const selected = nodes.find(n => n.label.toLowerCase() === filter?.toLowerCase());
  const lit = pointed ?? selected;

  return (
    <div className="room">
      <div ref={plot} className="room__plot" role="group" aria-label="Filter comments by topic">
        <svg aria-hidden="true" className="room__links" viewBox="0 0 100 100" preserveAspectRatio="none">
          {graph.links.map(({ source, target, weight }) => {
            const a = positions.get(source);
            const b = positions.get(target);
            if (!a || !b) return null;
            const active = lit && (source === lit.id || target === lit.id);
            const cx = (a.x + b.x) / 2 + (b.y - a.y) * 0.12;
            const cy = (a.y + b.y) / 2 - (b.x - a.x) * 0.12;
            return (
              <path
                key={source + "/" + target}
                d={`M${a.x},${a.y} Q${cx},${cy} ${b.x},${b.y}`}
                vectorEffect="non-scaling-stroke"
                stroke={active ? "var(--accent)" : "currentColor"}
                strokeWidth={Math.min(3, 1 + weight * 0.55)}
                opacity={lit && !active ? 0.22 : 1}
              />
            );
          })}
        </svg>
        {nodes.length === 0 && <p className="room__empty">Waiting for topics to emerge…</p>}
        {nodes.map((node) => {
          const { x, y, width } = positions.get(node.id)!;
          const score = node.sentiment ?? 0;
          const tone = score < 0 ? "var(--negative)" : "var(--positive)";
          const size = diameter(Math.max(node.mentions, node.voices));
          return (
            <button
              key={node.id}
              type="button"
              className="room__topic-btn"
              style={{
                left: x + "%", top: y + "%", width: width + "%",
                "--size": size + "px",
                "--tint": `color-mix(in srgb, ${tone} ${Math.min(100, Math.abs(score) * 70)}%, var(--neutral))`,
              } as CSSProperties}
              data-host={hostRe?.test(node.label) || undefined}
              data-weak={node.weak || undefined}
              aria-label={describe(node)}
              aria-pressed={selected === node}
              onClick={() => onToggle(node.label)}
              onPointerEnter={() => setHover(node.id)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setFocus(node.id)}
              onBlur={() => setFocus(null)}
            >
              <i aria-hidden="true" />
              <span><b>{node.label}</b> {node.voices}{node.voicesCapped && "+"}</span>
            </button>
          );
        })}
      </div>
      <div className="room__legend">
        {pointed ? <span>{describe(pointed)}</span> : (
          <>
            <span><i /> Negative</span>
            <span><i /> Neutral</span>
            <span><i /> Positive</span>
          </>
        )}
      </div>
    </div>
  );
});
