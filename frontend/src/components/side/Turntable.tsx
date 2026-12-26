import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { DIAL_KEYS, angleAt, dialTurned, shortTurn } from "../../lib/jukebox";
import type { Song } from "../jukebox/session";
import type { DiscFace } from "./context";
import { cx, pictureOf } from "./tools";
import { ARM_OFF, ARM_REST, armAt, heldArm, turnedTo, type Hand } from "./usePlayer";

const GROOVES = [143, 136, 130, 123, 117, 110, 103, 97, 90, 84];
const INNER = [77, 70, 64, 57, 50, 44, 37];

/** One record. The song's picture is on its label, or on the `whole` of it. */
export function Face({ song, face, calm }: {
  song?: Pick<Song, "url" | "thumbnail">;
  face: DiscFace;
  /** The picture was in sight already: it does not come in again. */
  calm?: boolean;
}) {
  const cut = useId();
  const src = song ? pictureOf(song, true) : null;
  const [broken, setBroken] = useState<string | null>(null);
  const whole = face === "whole";
  const [x, y, width, height] = whole ? [-117, 0, 534, 300] : [26, 80, 248, 140];
  // As styles rather than attributes: these can glide from one to the other.
  const box = { x: `${x}px`, y: `${y}px`, width: `${width}px`, height: `${height}px` } as CSSProperties;
  return (
    <svg className={cx("face-of", whole && "whole")} viewBox="0 0 300 300" aria-hidden="true">
      <defs>
        <clipPath id={cut}>
          <circle cx="150" cy="150" className="cut" style={{ r: whole ? "147px" : "70px" } as CSSProperties} />
        </clipPath>
      </defs>
      <circle cx="150" cy="150" r="150" fill="#0a0a0d" />
      {src && src !== broken ? (
        <g clipPath={`url(#${cut})`}>
          <image key={src} className={cx("art", !calm && "new")} href={src} preserveAspectRatio="xMidYMid slice"
            style={box} onError={() => setBroken(src)} />
        </g>
      ) : <circle cx="150" cy="150" r="70" fill="#5b52f0" />}
      {GROOVES.map((r, i) => (
        <circle key={r} cx="150" cy="150" r={r} fill="none" stroke="#fff" strokeOpacity={i % 3 ? 0.09 : 0.17} />
      ))}
      <g className="deep">
        {[...GROOVES, ...INNER].map((r) => (
          <circle key={r} cx="150" cy="150" r={r + 1.2} fill="none" stroke="#000" strokeOpacity=".34" strokeWidth="1.4" />
        ))}
        <circle cx="150" cy="150" r="20" fill="#0a0a0d" />
      </g>
      <circle cx="150" cy="150" r="9" fill="#f4f3fb" />
      <circle cx="150" cy="150" r="3.5" fill="#0a0a0d" />
    </svg>
  );
}

const middleOf = (el: Element | null) => {
  const b = el?.getBoundingClientRect();
  return b ? [b.left + b.width / 2, b.top + b.height / 2] as const : [0, 0] as const;
};

/**
 * A record with the song's own picture on it, and an arm that follows the
 * song. Both can be taken hold of. It is the browser that shrinks it into
 * the bar: see `morph` in tools.ts, and side.css.
 */
export function RecordPlayer({ hand }: { hand: Hand }) {
  const { song, seekable, spins, down, done, hold, led, face, landed } = hand;
  const disc = useRef<HTMLDivElement>(null);
  const arm = useRef<SVGSVGElement>(null);
  const turning = useRef<{ last: number; from: number; sum: number } | null>(null);
  const swinging = useRef<{ from: number; turn: number; x: number; y: number; moved: boolean } | null>(null);
  // How far the reader has turned this record, beyond its own turning.
  const [by, setBy] = useState({ url: "", turn: 0 });
  const url = song?.url ?? "";
  const turned = by.url === url ? by.turn : 0;
  const turn = hold?.arm ?? (down ? armAt(done) : ARM_REST);

  const discAngle = (e: PointerEvent) => angleAt(e.clientX, e.clientY, ...middleOf(disc.current));
  const takeDisc = (e: PointerEvent<HTMLDivElement>) => {
    if (!seekable || e.button) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    turning.current = { last: discAngle(e), from: hand.pos, sum: 0 };
  };
  const moveDisc = (e: PointerEvent<HTMLDivElement>) => {
    const g = turning.current;
    if (!g) return;
    const at = discAngle(e);
    const step = shortTurn(at - g.last);
    g.last = at;
    const to = turnedTo(g.from, g.sum + step, hand.length);
    g.sum = to.sum;
    setBy({ url, turn: turned + step });
    if (Math.abs(g.sum) > 3 || hold) hand.put({ done: to.pos / hand.length });
  };
  const dropDisc = (e: PointerEvent) => {
    if (!turning.current) return;
    turning.current = null;
    hand.drop(e.type === "pointerup" ? "record" : "cancel");
  };

  // The pointer's angle seen from the arm's pivot, in the drawing's own units.
  const armAngle = (e: PointerEvent) => {
    const matrix = arm.current?.getScreenCTM()?.inverse();
    if (!matrix) return 0;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix);
    return angleAt(p.x, p.y, 362, 52);
  };
  const takeArm = (e: PointerEvent<SVGGElement>) => {
    if (!hand.can || !song || e.button) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    swinging.current = { from: armAngle(e), turn, x: e.clientX, y: e.clientY, moved: false };
  };
  const moveArm = (e: PointerEvent<SVGGElement>) => {
    const g = swinging.current;
    if (!g) return;
    if (Math.hypot(e.clientX - g.x, e.clientY - g.y) > 4) g.moved = true;
    if (g.moved) hand.put(heldArm(g.turn + shortTurn(armAngle(e) - g.from)));
  };
  const dropArm = (e: PointerEvent) => {
    const g = swinging.current;
    if (!g) return;
    swinging.current = null;
    hand.drop(e.type !== "pointerup" ? "cancel" : g.moved ? "arm" : "press");
  };

  return (
    <div className={cx("player", !song && "empty")}>
      <div className="disc" ref={disc} title={seekable ? "Turn the record to go forward or back" : undefined}
        onPointerDown={takeDisc} onPointerMove={moveDisc} onPointerUp={dropDisc} onPointerCancel={dropDisc}>
        <div style={{ rotate: `${turned}deg` }}>
          <div className={cx("spin", !spins && "still")} key={url}>
            <Face song={song} face={face} calm={landed} />
          </div>
        </div>
        <svg className="sheen" viewBox="0 0 300 300" aria-hidden="true">
          <path d="M150 150L44 45A149 149 0 0 1 90 14ZM150 150L256 255A149 149 0 0 1 210 286Z" fill="#fff" opacity=".075" />
        </svg>
      </div>
      <svg className={cx("arm", led ? "led" : hold && "held")} ref={arm} viewBox="0 0 420 340" aria-hidden="true">
        <g className="lever" style={{ transform: `rotate(${turn}deg)`, transformOrigin: "362px 52px" }}
          onPointerDown={takeArm} onPointerMove={moveArm} onPointerUp={dropArm} onPointerCancel={dropArm}>
          <title>{turn <= ARM_OFF ? "Press to play" : "Drag to another moment, or press to pause"}</title>
          <path d="M362 70V250" stroke="transparent" strokeWidth="46" strokeLinecap="round" />
          <path className="weight" d="M362 26V40" strokeWidth="20" strokeLinecap="round" />
          <path className="rod" d="M362 34V226" strokeWidth="6" strokeLinecap="round" />
          <path className="head" d="M362 222V242" strokeWidth="15" strokeLinecap="round" />
        </g>
        <circle className="pivot" cx="362" cy="52" r="15" />
        <circle className="pin" cx="362" cy="52" r="5" />
      </svg>
      <Dial value={hand.volume} set={hand.setVolume} />
    </div>
  );
}

const dot = (degrees: number, r: number) => [
  40 + r * Math.sin((degrees * Math.PI) / 180),
  40 - r * Math.cos((degrees * Math.PI) / 180),
];

/** A volume knob: turn it, press one of its dots, scroll over it, or use the
 *  arrow keys. */
function Dial({ value, set }: { value: number; set: (value: number) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const grab = useRef<{ last: number; v: number; x: number; y: number; moved: boolean } | null>(null);
  const live = useRef({ value, set });
  useEffect(() => {
    live.current = { value, set };
  });
  useEffect(() => {
    const dial = el.current;
    if (!dial) return;
    // Not a React handler: the wheel must be stopped from scrolling the page.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      live.current.set(live.current.value + (e.deltaY < 0 ? 4 : -4));
    };
    dial.addEventListener("wheel", wheel, { passive: false });
    return () => dial.removeEventListener("wheel", wheel);
  }, []);
  const angle = (e: PointerEvent) => angleAt(e.clientX, e.clientY, ...middleOf(el.current));
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    grab.current = { last: angle(e), v: value, x: e.clientX, y: e.clientY, moved: false };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const g = grab.current;
    if (!g) return;
    if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 4) return;
    g.moved = true;
    const at = angle(e);
    g.v = dialTurned(g.v, shortTurn(at - g.last));
    g.last = at;
    set(g.v);
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const g = grab.current;
    grab.current = null;
    if (!g || g.moved || e.type !== "pointerup") return;
    // A press on a dot: the eleven of them are ten apart.
    const at = Math.max(-135, Math.min(135, shortTurn(angle(e) + 90)));
    set(Math.round((at + 135) / 27) * 10);
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = DIAL_KEYS[e.key];
    if (!step) return;
    e.preventDefault();
    set(value + step);
  };
  const a = -135 + value * 2.7;
  return (
    <div className="dial" ref={el} role="slider" tabIndex={0} aria-label="Volume" aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={value} title="Turn it, or press one of the dots"
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={keys}>
      <svg viewBox="0 0 80 80" aria-hidden="true">
        {Array.from({ length: 11 }, (_, i) => {
          const t = -135 + i * 27;
          const [x, y] = dot(t, 36);
          return <circle key={i} cx={x} cy={y} r="2.6" className={value > 0 && t <= a + 0.5 ? "tick on" : "tick"} />;
        })}
        <circle cx="40" cy="40" r="27" className="knob" />
        <path d="M40 21V29" className="mark" strokeWidth="4.5" strokeLinecap="round"
          style={{ transform: `rotate(${a}deg)`, transformOrigin: "40px 40px" }} />
      </svg>
      <span aria-hidden="true">Volume {value}</span>
    </div>
  );
}
