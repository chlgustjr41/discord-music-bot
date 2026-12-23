import { useEffect, useRef, useState } from "react";
import { Headphones, Maximize, Minus, Plus } from "lucide-react";
import { MapCard } from "./MapCard";
import { MapEngine } from "./mapEngine";
import type { Scene } from "./mapView";

interface Props {
  /** What to draw; who is pointed at is the chart's own business. */
  scene: Omit<Scene, "point">;
  /** Go to this song, once for every new object. */
  visit: { index: number } | null;
  onPick: (index: number) => void;
  /** "What we play" is lit. */
  played: boolean;
  onPlayed: () => void;
  /** What the map shows now, in words. */
  label: string;
}

interface Pointed {
  index: number;
  x: number;
  y: number;
}

/** The map itself: every song a dot, those that are alike side by side. */
export function MapChart({ scene, visit, onPick, played, onPlayed, label }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<MapEngine | null>(null);
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const [zoom, setZoom] = useState({ k: 1, most: 5 });
  const pick = useRef(onPick);
  // A new map may have renumbered the songs, and hold fewer.
  const point = pointed && pointed.index < scene.songs.length ? pointed.index : -1;

  useEffect(() => {
    pick.current = onPick;
  });
  useEffect(() => {
    if (!canvas.current) return;
    const made = new MapEngine(canvas.current, {
      onPoint: (index, x, y) => setPointed(index < 0 ? null : { index, x, y }),
      onPick: (index) => pick.current(index),
      onZoom: (k, most) => setZoom({ k, most }),
    });
    engine.current = made;
    return () => made.destroy();
  }, []);
  // After every render: drawing is put off to the next frame, so several
  // changes at once are one drawing.
  useEffect(() => {
    engine.current?.show({ ...scene, point });
  });
  useEffect(() => {
    if (visit) engine.current?.visit(visit.index);
  }, [visit]);

  const track = point >= 0 ? scene.songs[point].track : null;
  const area = point >= 0 ? scene.areas[scene.songs[point].region] : "";
  return (
    <div className="chart">
      <canvas ref={canvas} tabIndex={0} role="application"
        aria-label={`${label} Arrow keys move from song to song, Enter opens one, plus and minus zoom. The list beside the map holds the same songs.`} />
      <button type="button" className={"btn what" + (played ? " on" : "")} aria-pressed={played} onClick={onPlayed}>
        <Headphones aria-hidden="true" size={18} />What we play
      </button>
      <div className="zoom">
        <button type="button" className="ico" aria-label="Zoom in" title="Zoom in" disabled={zoom.k >= zoom.most}
          onClick={() => engine.current?.zoom(1.8)}>
          <Plus aria-hidden="true" size={20} />
        </button>
        <button type="button" className="ico" aria-label="Zoom out" title="Zoom out" disabled={zoom.k <= 1}
          onClick={() => engine.current?.zoom(1 / 1.8)}>
          <Minus aria-hidden="true" size={20} />
        </button>
        <button type="button" className="ico" aria-label="Show the whole map" title="Show the whole map"
          disabled={zoom.k <= 1} onClick={() => engine.current?.zoom(0.01)}>
          <Maximize aria-hidden="true" size={20} />
        </button>
      </div>
      <p className="sr" role="status">
        {track && [track.title, track.artist, area].filter(Boolean).join(", ")}
      </p>
      {pointed && point >= 0 && <MapCard index={point} x={pointed.x} y={pointed.y} />}
    </div>
  );
}
