import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { MAP_SIZE, type Lit, type MapRegion, type MapSong } from "../lib/songMap";
import { Maximize, Minus, Plus } from "lucide-react";

/** Validated for colour-blind readers on the dashboard's card colour. */
export const LIT_COLOR = "#12b48c";
export const RELATED_COLOR = "#8f88ff";

const SWEEP_MS = 700; // the search passing over the map
const SPREAD_MS = 600; // then lines growing to the related songs
const REACH = 24; // px around a dot that count as pointing at it
const PADDING = 20;
const MAX_ZOOM = 8;

interface View {
  zoom: number;
  x: number;
  y: number;
}

const WHOLE: View = { zoom: 1, x: 0.5, y: 0.5 };

function inside({ zoom, x, y }: View): View {
  const half = 0.5 / zoom;
  const keep = (v: number) => Math.min(1 - half, Math.max(half, v));
  return { zoom, x: keep(x), y: keep(y) };
}

const still = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Props {
  songs: MapSong[];
  regions: MapRegion[];
  lit: Lit | null;
  /** Times each song was played here: its dot is larger. */
  plays: Map<number, number>;
  playing: number | null;
  selected: number | null;
  onSelect: (index: number | null) => void;
  label: string;
  tooltip: (index: number) => ReactNode;
}

/** The dots. Drawn on a canvas, since there may be thousands of them; all
 *  they say is also in the text around it (SongMap.tsx). */
export function SongMapCanvas({
  songs, regions, lit, plays, playing, selected, onSelect, label, tooltip,
}: Props) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState<View>(WHOLE);
  const [hovered, setHovered] = useState<number | null>(null);
  const drag = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null);
  const began = useRef(0);
  const shownBefore = useRef(new Set<number>());

  const height = Math.round(Math.min(480, Math.max(280, width * 0.62)));

  useEffect(() => {
    if (!box.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  const at = useCallback(
    (x: number, y: number): [number, number] => [
      width / 2 + (x / MAP_SIZE - view.x) * view.zoom * (width - 2 * PADDING),
      height / 2 + (y / MAP_SIZE - view.y) * view.zoom * (height - 2 * PADDING),
    ],
    [width, height, view],
  );

  const points = useMemo(() => songs.map((s) => at(s.x, s.y)), [songs, at]);

  // A new search starts a new pass over the map.
  useEffect(() => {
    began.current = performance.now();
  }, [lit]);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context || width === 0) return;
    const density = window.devicePixelRatio || 1;
    element.width = width * density;
    element.height = height * density;
    const style = getComputedStyle(element);
    const ink = style.getPropertyValue("--foreground") || "#e2e0f0";
    const muted = style.getPropertyValue("--muted-foreground") || "#8c8cb0";
    const surface = style.getPropertyValue("--card") || "#13151c";
    const base = songs.length > 1500 ? 2 : songs.length > 400 ? 2.75 : 4;
    const radius = (i: number) => {
      const count = plays.get(i);
      return count ? base + 1.5 + Math.min(7, Math.log2(1 + count) * 1.4) : base;
    };
    const matches = new Set(lit?.matches);
    const related = new Map(lit?.related.map((r) => [r.index, r.because]));
    const focus = hovered ?? selected;

    const dot = (i: number, color: string, size: number, alpha = 1) => {
      const [x, y] = points[i];
      context.globalAlpha = alpha;
      context.fillStyle = color;
      context.beginPath();
      context.arc(x, y, size, 0, 7);
      context.fill();
      context.globalAlpha = 1;
    };
    const ring = (i: number, color: string, size: number) => {
      context.strokeStyle = color;
      context.lineWidth = 2;
      context.beginPath();
      context.arc(points[i][0], points[i][1], size, 0, 7);
      context.stroke();
    };
    const line = (from: number, to: number, color: string, alpha: number, grown = 1) => {
      const [x, y] = points[from];
      const [toX, toY] = points[to];
      context.globalAlpha = alpha;
      context.strokeStyle = color;
      context.lineWidth = 1.25;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x + (toX - x) * grown, y + (toY - y) * grown);
      context.stroke();
      context.globalAlpha = 1;
    };

    const paint = (sweep: number, spread: number) => {
      context.setTransform(density, 0, 0, density, 0, 0);
      context.clearRect(0, 0, width, height);
      const edge = sweep * width;
      const reached = (i: number) =>
        sweep >= 1 || points[i][0] <= edge || shownBefore.current.has(i);

      for (let i = 0; i < songs.length; i++) {
        if (matches.has(i) || related.has(i)) continue;
        dot(i, muted, radius(i), lit ? 0.22 : 0.65);
      }
      if (sweep < 1) {
        const glow = context.createLinearGradient(edge - 90, 0, edge, 0);
        glow.addColorStop(0, "rgba(18, 180, 140, 0)");
        glow.addColorStop(1, "rgba(18, 180, 140, 0.28)");
        context.fillStyle = glow;
        context.fillRect(edge - 90, 0, 90, height);
      }
      for (const [to, from] of related) {
        if (spread > 0) line(from, to, RELATED_COLOR, 0.45, spread);
        const arrived = spread >= 1;
        dot(to, arrived ? RELATED_COLOR : muted, radius(to) + (arrived ? 1 : 0), arrived ? 1 : 0.3);
      }
      for (const i of matches) {
        if (!reached(i)) {
          dot(i, muted, radius(i), 0.22);
          continue;
        }
        // Just reached: a ripple that dies away.
        const since = sweep < 1 ? (edge - points[i][0]) / width : 1;
        if (since >= 0 && since < 0.15 && !shownBefore.current.has(i)) {
          dot(i, LIT_COLOR, radius(i) + 4 + since * 90, 0.3 * (1 - since / 0.15));
        }
        dot(i, surface, radius(i) + 3);
        dot(i, LIT_COLOR, radius(i) + 1.5);
      }
      if (focus !== null && songs[focus]) {
        for (const { index } of songs[focus].closest) line(focus, index, ink, 0.55);
        for (const { index } of songs[focus].closest) ring(index, ink, radius(index) + 2);
        dot(focus, ink, radius(focus) + 2);
        ring(focus, surface, radius(focus) + 3);
        ring(focus, ink, radius(focus) + 5);
      }
      if (playing !== null && points[playing]) {
        ring(playing, ink, radius(playing) + 4);
        ring(playing, ink, radius(playing) + 8);
      }

      context.font = `600 12px ${style.fontFamily || "sans-serif"}`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.lineJoin = "round";
      const written: [number, number, number][] = [];
      for (const region of regions) {
        if (!region.name) continue;
        const [x, y] = at(region.x, region.y);
        const half = context.measureText(region.name).width / 2 + 4;
        if (x < 0 || x > width || y < 0 || y > height) continue;
        const middle = Math.min(width - half, Math.max(half, x));
        // The larger regions come first; a name that would run into one of
        // theirs is left out. Zooming in makes room for it.
        if (written.some(([a, b, h]) => Math.abs(a - middle) < h + half && Math.abs(b - y) < 18)) {
          continue;
        }
        written.push([middle, y, half]);
        context.globalAlpha = lit || focus !== null ? 0.6 : 1;
        context.strokeStyle = surface;
        context.lineWidth = 4;
        context.strokeText(region.name, middle, y);
        context.fillStyle = ink;
        context.fillText(region.name, middle, y);
        context.globalAlpha = 1;
      }
    };

    const animated = lit !== null && lit.matches.length > 0 && !still();
    let frame = 0;
    const step = () => {
      const time = animated ? performance.now() - began.current : Infinity;
      paint(Math.min(1, time / SWEEP_MS), Math.min(1, Math.max(0, (time - SWEEP_MS) / SPREAD_MS)));
      if (time < SWEEP_MS + SPREAD_MS) frame = requestAnimationFrame(step);
      // Typing on must not blink out what was found already.
      else shownBefore.current = matches;
    };
    step();
    return () => cancelAnimationFrame(frame);
  }, [songs, regions, lit, plays, playing, selected, hovered, points, at, width, height]);

  const nearest = (event: PointerEvent): number | null => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - left;
    const y = event.clientY - top;
    let best = REACH;
    let found: number | null = null;
    points.forEach(([px, py], i) => {
      const gap = Math.hypot(px - x, py - y);
      if (gap < best) {
        best = gap;
        found = i;
      }
    });
    return found;
  };

  const zoomBy = (factor: number) =>
    setView((v) => {
      const zoom = Math.min(MAX_ZOOM, Math.max(1, v.zoom * factor));
      // Toward the chosen song, when there is one.
      const song = selected === null ? undefined : songs[selected];
      return inside({
        zoom, x: song ? song.x / MAP_SIZE : v.x, y: song ? song.y / MAP_SIZE : v.y,
      });
    });

  const tip = hovered !== null ? points[hovered] : undefined;

  return (
    <div ref={box} className="relative overflow-hidden rounded-lg border bg-card">
      <canvas
        ref={canvas}
        role="img"
        aria-label={label}
        style={{ height, touchAction: view.zoom > 1 ? "none" : "pan-y" }}
        className={`block w-full ${hovered !== null ? "cursor-pointer" : view.zoom > 1 ? "cursor-grab" : ""}`}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, view, moved: false };
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          const from = drag.current;
          if (from && view.zoom > 1) {
            const dx = e.clientX - from.x;
            const dy = e.clientY - from.y;
            if (from.moved || Math.hypot(dx, dy) > 4) {
              from.moved = true;
              setHovered(null);
              setView(inside({
                zoom: view.zoom,
                x: from.view.x - dx / (view.zoom * (width - 2 * PADDING)),
                y: from.view.y - dy / (view.zoom * (height - 2 * PADDING)),
              }));
              return;
            }
          }
          // A finger has no hover: it taps, and the song opens below.
          if (e.pointerType !== "touch") setHovered(nearest(e));
        }}
        onPointerUp={(e) => {
          const moved = drag.current?.moved;
          drag.current = null;
          if (!moved) onSelect(nearest(e));
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onPointerLeave={() => setHovered(null)}
      />
      {hovered !== null && tip && songs[hovered] && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-10 w-72 max-w-[calc(100%-1rem)] rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg"
          style={{
            ...(tip[0] > width / 2 ? { right: Math.max(8, width - tip[0] + 16) } : { left: tip[0] + 16 }),
            ...(tip[1] > height / 2 ? { bottom: 8 } : { top: 8 }),
          }}
        >
          {tooltip(hovered)}
        </div>
      )}
      <div className="absolute right-2 bottom-2 flex gap-1">
        <Button type="button" size="icon" variant="outline" aria-label="Zoom in"
          disabled={view.zoom >= MAX_ZOOM} onClick={() => zoomBy(2)}>
          <Plus aria-hidden="true" />
        </Button>
        <Button type="button" size="icon" variant="outline" aria-label="Zoom out"
          disabled={view.zoom <= 1} onClick={() => zoomBy(0.5)}>
          <Minus aria-hidden="true" />
        </Button>
        <Button type="button" size="icon" variant="outline" aria-label="Show the whole map"
          disabled={view.zoom <= 1} onClick={() => setView(WHOLE)}>
          <Maximize aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
