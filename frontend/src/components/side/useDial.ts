import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { DIAL_KEYS, angleAt, dialTurned, shortTurn } from "../../lib/jukebox";
import { refuse } from "./pointers";
import { middleOf } from "./tools";

/** What a hand does with a slider: it is on it (`held`), it lets go (`done`),
 *  or it goes by a step, as with a key, which has no letting go. */
export type How = "held" | "done" | "step";

/** So many pixels up or to the right make it one louder. */
const PULL = 2;
/** The middle of a small dial, as a share of its radius: there it is pulled, not turned. */
const MIDDLE = 0.6;

interface Grab {
  last: number;
  v: number;
  x: number;
  y: number;
  /** Held in its middle. */
  pulled: boolean;
  moved: boolean;
}

/**
 * The hand on a round volume control: turn it, press a place on its rim,
 * scroll over it, or use the arrow keys. One that is `small` is hard to turn
 * from its middle: held there it is pulled, up for louder and down for quieter.
 * `set` hears null when the browser takes the hand away. `by`: who else is
 * turning it; then it does not answer.
 */
export function useDial(value: number, set: (value: number | null, how: How) => void, { small = false, by = "" } = {}) {
  const ref = useRef<HTMLDivElement>(null);
  const grab = useRef<Grab | null>(null);
  const live = useRef({ value, set, by });
  useEffect(() => {
    live.current = { value, set, by };
  });
  useEffect(() => {
    const dial = ref.current;
    if (!dial) return;
    // Not a React handler: the wheel must be stopped from scrolling the page.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const now = live.current;
      if (now.by) refuse(dial, now.by);
      else if (!grab.current) now.set(now.value + (e.deltaY < 0 ? 4 : -4), "step");
    };
    dial.addEventListener("wheel", wheel, { passive: false });
    return () => dial.removeEventListener("wheel", wheel);
  }, []);
  const angle = (e: PointerEvent) => angleAt(e.clientX, e.clientY, ...middleOf(ref.current));
  const inMiddle = (e: PointerEvent) => {
    const [x, y] = middleOf(ref.current);
    return Math.hypot(e.clientX - x, e.clientY - y) < ((ref.current?.offsetWidth ?? 0) / 2) * MIDDLE;
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const g = grab.current;
    grab.current = null;
    if (!g) return;
    const up = e.type === "pointerup";
    if (g.moved) return set(up ? g.v : null, "done");
    if (g.pulled || !up) return;
    // A press on the rim: to the nearest ten.
    const at = Math.max(-135, Math.min(135, shortTurn(angle(e) + 90)));
    set(Math.round((at + 135) / 27) * 10, "done");
  };
  return {
    ref, role: "slider", tabIndex: 0, "aria-label": "Volume", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": value,
    "data-spot": "volume",
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      if (e.button) return;
      if (by) return refuse(e.currentTarget, by);
      e.currentTarget.setPointerCapture?.(e.pointerId);
      grab.current = { last: angle(e), v: value, x: e.clientX, y: e.clientY, pulled: small && inMiddle(e), moved: false };
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      const g = grab.current;
      if (!g) return;
      if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 4) return;
      g.moved = true;
      if (g.pulled) {
        g.v = Math.max(0, Math.min(100, g.v + (e.clientX - g.x + g.y - e.clientY) / PULL));
        [g.x, g.y] = [e.clientX, e.clientY];
      } else {
        const at = angle(e);
        g.v = dialTurned(g.v, shortTurn(at - g.last));
        g.last = at;
      }
      set(g.v, "held");
    },
    onPointerUp: up,
    onPointerCancel: up,
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      const step = DIAL_KEYS[e.key];
      if (!step) return;
      e.preventDefault();
      if (by) refuse(e.currentTarget, by);
      else set(value + step, "step");
    },
  };
}
