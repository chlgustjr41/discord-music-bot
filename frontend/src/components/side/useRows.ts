import { useCallback, useEffect, useLayoutEffect, useRef, type PointerEvent as Press, type RefObject } from "react";
import { carryTo, ceiling as pageCeiling, drop, inStack, letGo, take, zoneAt, type Taken } from "./carry";
import { point } from "./pointers";
import { placeOf } from "./spots";
import { EASE, animate, still } from "./tools";

interface Rows {
  /** The row with this key was dragged to this place, before the row `before`
   *  (none at the end). The list may have changed since it was taken: then the
   *  neighbour tells the place. Absent when rows stay in order. */
  move?: (key: string, to: number, before: string | undefined) => void;
  /** A finger was held on a row and did not move: its right-click. */
  onHold?: (key: string, at: { clientX: number; clientY: number }) => void;
  /** For the others to see: the row is held over this place, or let go there
   *  (`done`). Without a place it is back where it was. */
  tell?: (key: string, to: number | null, done?: boolean) => void;
  /** Somebody else is sorting this list: says so, and keeps the row where it is. */
  taken?: (row: HTMLElement) => boolean;
  /** What a row turns into when it is taken out of its list. */
  disc?: (key: string) => Taken | undefined;
}

/** A finger holds a row this long before it can be dragged, so that a list still scrolls. */
const HOLD_MS = 380;
/** A drop is shown until the list has come back in its new order, but not for longer. */
const SETTLE_MS = 1200;

/** The key of the place that is held open for a song, where a list has one. */
export const GAP = " gap";

const rowsOf = (list: HTMLElement) => [...list.children].filter((r): r is HTMLElement => r instanceof HTMLElement && !!r.dataset.key);
const keyOf = (row: HTMLElement) => row.dataset.key ?? "";

/**
 * Lets the rows of a list (its children with a `data-key`) glide to their new
 * places, and be dragged there. A mouse drags a row right away; a finger
 * holds it first. Taken out of its list, a row turns into a record.
 */
export function useRows(rows: Rows): { list: RefObject<HTMLOListElement | null>; down: (e: Press<HTMLElement>) => void } {
  const list = useRef<HTMLOListElement>(null);
  const seen = useRef<{ w: number; map: Map<string, number> } | null>(null);
  const live = useRef(false);
  /** The rows still stand where a drop left them. */
  const settling = useRef<{ order: string; clear: () => void } | null>(null);
  const latest = useRef(rows);
  useLayoutEffect(() => {
    latest.current = rows;
  });

  useLayoutEffect(() => {
    const el = list.current;
    if (!el || live.current) return;
    const now = rowsOf(el);
    if (settling.current) {
      if (settling.current.order === now.map(keyOf).join("\n")) return;
      settling.current.clear();
    }
    const w = el.clientWidth;
    const was = seen.current;
    const map = new Map(now.map((r) => [keyOf(r), r.offsetTop]));
    if (was && was.w === w && !still()) {
      const high = now[0]?.offsetHeight ?? 0;
      // One that went further than its neighbours made room for is what was
      // moved, by somebody else as well: it goes over the others.
      // A song that came into the place held open for it is in sight already.
      const placed = was.map.has(GAP) && !map.has(GAP);
      const far = now.filter((r) => Math.abs((was.map.get(keyOf(r)) ?? map.get(keyOf(r)) ?? 0) - (map.get(keyOf(r)) ?? 0)) > high * 1.5);
      for (const r of now) {
        const a = was.map.get(keyOf(r));
        const b = map.get(keyOf(r)) ?? 0;
        if (a === undefined) {
          if (was.map.size && !placed) animate(r, [{ opacity: 0 }, { opacity: 1 }], 260);
        } else if (Math.abs(a - b) > 1) {
          const over = far.length === 1 && far[0] === r;
          const going = animate(r, [{ transform: `translateY(${a - b}px)` }, { transform: "none" }], { duration: over ? 520 : 380, easing: EASE });
          if (!over || !going) continue;
          r.classList.add("passing");
          going.finished.catch(() => {}).finally(() => r.classList.remove("passing"));
        }
      }
    }
    seen.current = { w, map };
  });

  // Once a row is held, the finger moves the row and not the page.
  useEffect(() => {
    const stop = (e: TouchEvent) => {
      if (live.current) e.preventDefault();
    };
    window.addEventListener("touchmove", stop, { passive: false });
    return () => window.removeEventListener("touchmove", stop);
  }, []);

  const letGoNow = useRef<(() => void) | null>(null);
  useEffect(() => () => letGoNow.current?.(), []);

  const down = useCallback((e: Press<HTMLElement>) => {
    const el = list.current;
    if (!el || e.button || (e.target as Element).closest("button, input, a")) return;
    const row = e.currentTarget;
    const key = keyOf(row);
    const touch = e.pointerType !== "mouse";
    const sorts = !!latest.current.move;
    if (!sorts && !touch && !latest.current.disc) return;
    settling.current?.clear();

    const all = rowsOf(el).filter((r) => keyOf(r) !== GAP);
    const i = all.indexOf(row);
    const what = latest.current.disc?.(key);
    const root = document.documentElement;
    const page = document.scrollingElement as HTMLElement;
    const [x0, y0] = [e.clientX, e.clientY];
    let last: { clientX: number; clientY: number } = { clientX: x0, clientY: y0 };
    let moved = false;
    let out = false;
    let hold: ReturnType<typeof setTimeout> | undefined;
    let edge: ReturnType<typeof setInterval> | undefined;
    let boxes: { top: number; h: number }[] = [];
    let scroller = page;
    let s0 = 0;
    let to = i;
    let d = 0;

    const top = () => (scroller === page ? pageCeiling() : scroller.getBoundingClientRect().top);
    /** How far each other row stands aside for the one in the hand. */
    const aside = (k: number) => (k > i && k <= to ? -boxes[i].h : k < i && k >= to ? boxes[i].h : 0);
    const clear = () => {
      el.classList.remove("sorting");
      all.forEach((r) => (r.style.transform = ""));
    };
    const paint = () => {
      d = last.clientY - y0 + scroller.scrollTop - s0;
      if (!sorts) {
        row.style.transform = `translate(${last.clientX - x0}px, ${d}px)`;
        return;
      }
      const [me, end] = [boxes[i], boxes[boxes.length - 1]];
      d = Math.max(boxes[0].top - me.top - 12, Math.min(end.top - me.top + 12, d));
      const middle = me.top + me.h / 2 + d;
      to = boxes.filter((b, k) => k !== i && b.top + b.h / 2 < middle).length;
      latest.current.tell?.(key, to);
      all.forEach((r, k) => (r.style.transform = k === i ? `translateY(${d}px)` : aside(k) ? `translateY(${aside(k)}px)` : ""));
    };
    const lift = () => {
      live.current = true;
      // For the others, one is at this row from now on: it takes their pointer along.
      const spot = placeOf(row);
      if (spot) point(spot, row);
      row.classList.add("lifted");
      root.classList.add("sd-grabbing");
      if (touch) navigator.vibrate?.(12);
      const near = el.closest<HTMLElement>("[data-scroll]");
      if (near && near.scrollHeight > near.clientHeight + 1 && getComputedStyle(near).overflowY !== "visible") scroller = near;
      s0 = scroller.scrollTop;
      if (!sorts) return;
      boxes = all.map((r) => ({ top: r.offsetTop, h: r.offsetHeight }));
      el.classList.add("sorting");
      // Near an end of the list, it scrolls along.
      edge = setInterval(() => {
        if (!moved || out) return;
        const low = scroller === page ? window.innerHeight : scroller.getBoundingClientRect().bottom;
        const by = last.clientY < top() + 50 ? -10 : last.clientY > low - 50 ? 10 : 0;
        if (!by) return;
        scroller.scrollTop += by;
        paint();
      }, 16);
    };
    const outside = (m: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const zone = zoneAt(m);
      // Over the queue in the player, its own rows are only put in order.
      if (zone === "crate" && inStack(el)) return false;
      return zone !== "out" || m.clientX < r.left - 24 || m.clientX > r.right + 24 || m.clientY < Math.max(top() - 8, r.top - 44);
    };
    const go = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      last = m;
      const far = Math.hypot(m.clientX - x0, m.clientY - y0);
      if (!live.current) {
        if (touch) {
          if (far > 9) end(m); // the finger scrolls
          return;
        }
        if (far < 5) return;
        if (latest.current.taken?.(row)) return end(null);
        lift();
      }
      if (far > 7) moved = true;
      if (!moved) return;
      const gone = !!what && outside(m);
      if (gone !== out) {
        out = gone;
        row.classList.toggle("taken", out);
        row.classList.toggle("lifted", !out);
        if (what && out) {
          all.forEach((r) => (r.style.transform = ""));
          to = i;
          d = 0;
          const from = (row.querySelector(".pic") ?? row).getBoundingClientRect();
          take(what, m, from, touch);
        } else {
          letGo(sorts);
        }
      }
      if (out) carryTo(m);
      else paint();
    };
    const end = (u: PointerEvent | null) => {
      if (u && u.pointerId !== e.pointerId) return;
      clearTimeout(hold);
      clearInterval(edge);
      window.removeEventListener("pointermove", go);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      letGoNow.current = null;
      root.classList.remove("sd-grabbing");
      if (!live.current) return;
      live.current = false;
      row.classList.remove("lifted");
      const up = u?.type === "pointerup";
      if (up && touch && !moved) latest.current.onHold?.(key, u);
      if (out) {
        el.classList.remove("sorting");
        void drop(up, () => row.classList.remove("taken"));
        return;
      }
      if (!sorts) {
        const was = row.style.transform;
        row.style.transform = "";
        if (was) animate(row, [{ transform: was }, { transform: "none" }], { duration: 240, easing: EASE });
        return;
      }
      if (!up || to === i) {
        if (moved) latest.current.tell?.(key, null);
        clear();
        if (d) animate(row, [{ transform: `translateY(${d}px)` }, { transform: "none" }], { duration: 240, easing: EASE });
        return;
      }
      // The rows stay as the hand left them until the list itself comes back
      // in its new order; then nothing is seen to move.
      const rest = boxes.reduce((sum, b, k) => sum + (k !== i && aside(k) ? (k > i ? b.h : -b.h) : 0), 0);
      row.style.transform = `translateY(${rest}px)`;
      animate(row, [{ transform: `translateY(${d}px)` }, { transform: `translateY(${rest}px)` }], { duration: 200, easing: EASE });
      seen.current = {
        w: el.clientWidth,
        map: new Map(all.map((r, k) => [keyOf(r), boxes[k].top + (k === i ? rest : aside(k))])),
      };
      const timer = setTimeout(() => settling.current?.clear(), SETTLE_MS);
      settling.current = {
        order: all.map(keyOf).join("\n"),
        clear: () => {
          clearTimeout(timer);
          settling.current = null;
          clear();
        },
      };
      const next = all.filter((_, k) => k !== i)[to];
      latest.current.tell?.(key, to, true);
      latest.current.move?.(key, to, next && keyOf(next));
    };
    letGoNow.current = () => {
      end(null);
      letGo();
    };
    window.addEventListener("pointermove", go);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    if (touch) {
      hold = setTimeout(() => {
        if (latest.current.taken?.(row)) end(null);
        else lift();
      }, HOLD_MS);
    }
  }, []);

  return { list, down };
}
