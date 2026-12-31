import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useJukebox } from "../jukebox/session";
import { useSide } from "./context";
import { hue, nameOf } from "./names";
import { forgetRefusal, pointersNow, refusalNow, watchPointers, watchRefusal } from "./pointers";
import { findSpot } from "./spots";
import { cx, isPhone } from "./tools";

/** The page is looked at this often for what moved on its own. */
const LOOK_MS = 400;

interface Shown {
  /** The thing it is at, as long as it is on the page. */
  el?: Element;
  exact?: boolean;
  spot?: string;
}

/** Where on this page a pointer stands, and whether what it is at is out of sight. */
function standOf(shown: Shown, x: number, y: number): { x: number; y: number; far: boolean } | null {
  const { el, exact } = shown;
  const r = el?.getBoundingClientRect();
  if (!el || !r?.width) return null;
  // In a list that scrolls it stays at the edge where one has to scroll to.
  const phone = isPhone();
  const box = phone ? undefined : el.closest("[data-scroll], .stack-roll")?.getBoundingClientRect();
  // On a phone nothing but the menu itself is seen where that is.
  const free = phone && !el.closest(".tabs");
  const [top, low] = box ? [box.top, box.bottom]
    : free ? [0, document.querySelector(".sd .tabs")?.getBoundingClientRect().top ?? window.innerHeight] : [0, window.innerHeight];
  // The middle of a whole part of the page says nothing: its corner does.
  const [px, py] = exact ? [r.left + r.width * x, r.top + r.height * y] : [r.left + 24, r.top + 24];
  const keep = (v: number, least: number, most: number) => Math.max(least, Math.min(Math.max(least, most), v));
  return { x: keep(px, 4, window.innerWidth - 40), y: keep(py, top + 4, low - 34), far: py < top || py > low };
}

/** A pointer for each of the others, beside what they pressed last. It floats
 *  while their mouse moves, and stands still when it rests. */
export function Pointers() {
  const { people, selfId } = useSide();
  const { me } = useJukebox();
  const all = useSyncExternalStore(watchPointers, pointersNow);
  const marks = useRef(new Map<string, HTMLDivElement>());
  const shown = useRef(new Map<string, Shown>());
  const list = [...all].filter(([id]) => id !== selfId && people.some((p) => p.uid === id));

  const place = useRef<(glide: boolean) => void>(() => {});
  useLayoutEffect(() => {
    place.current = (glide) => {
      for (const [id, pointer] of list) {
        const mark = marks.current.get(id);
        if (!mark) continue;
        const was = shown.current.get(id) ?? {};
        // It is looked for again when it is gone, or another one stands in for it.
        if (was.spot !== pointer.spot || !was.el?.isConnected || !was.exact || !was.el.getClientRects().length) {
          shown.current.set(id, { ...findSpot(pointer.spot), spot: pointer.spot });
        }
        const at = standOf(shown.current.get(id)!, pointer.x, pointer.y);
        const news = mark.dataset.on !== "yes";
        mark.dataset.on = at ? "yes" : "no";
        if (!at) continue;
        mark.classList.toggle("far", at.far);
        // It rides with the page when that scrolls, and glides to another thing.
        mark.classList.toggle("glides", glide && !news);
        mark.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
      }
    };
    place.current(true);
  });
  const some = list.length > 0;
  useEffect(() => {
    if (!some) return;
    const ride = () => place.current(false);
    const look = setInterval(() => {
      if (!document.hidden) place.current(true);
    }, LOOK_MS);
    window.addEventListener("scroll", ride, { capture: true, passive: true });
    window.addEventListener("resize", ride);
    return () => {
      clearInterval(look);
      window.removeEventListener("scroll", ride, true);
      window.removeEventListener("resize", ride);
    };
  }, [some]);

  return (
    <div className="pointers" aria-hidden="true">
      {list.map(([id, pointer]) => (
        <div key={id} className={cx("pointer hued", pointer.moves && "moves", pointer.holds && "holds")} style={hue(id)}
          ref={(el) => {
            if (el) marks.current.set(id, el);
            else {
              marks.current.delete(id);
              shown.current.delete(id);
            }
          }}>
          <span className="floats">
            {/* Pressed anew, it dips once, as a finger does. */}
            <svg key={`${pointer.spot} ${pointer.x} ${pointer.y}`} viewBox="0 0 24 24"><path d="M3 2.5 20.5 11l-7.4 2.3L9.6 20.5Z" /></svg>
            <b>{nameOf(id, people, me)}</b>
          </span>
        </div>
      ))}
    </div>
  );
}

/** How long it stays, unless something else is pressed. */
const SAY_MS = 6000;

/** Why something does not answer: somebody else is using it. A second word
 *  stands at the switch that lets one go on alone. */
export function Refused() {
  const refusal = useSyncExternalStore(watchRefusal, refusalNow);
  return refusal && <Why key={refusal.key} el={refusal.el} by={refusal.by} />;
}

function Why({ el, by }: { el: Element; by: string }) {
  const { people } = useSide();
  const { me } = useJukebox();
  // Whoever it was may have left the page since.
  const [name] = useState(() => nameOf(by, people, me));
  const why = useRef<HTMLDivElement>(null);
  const how = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const button = document.querySelector(".sd .find-all .share");
    const [a, b] = [why.current, how.current];
    if (!a || !b) return;
    // Both at the edge of what they speak of; the second under the first where they would meet.
    for (const [box, of] of [[a, el], [b, button]] as const) {
      const r = of?.getBoundingClientRect();
      if (!r || !r.width || r.bottom < 0 || r.top > window.innerHeight) {
        if (box === b) box.hidden = true;
        continue;
      }
      try {
        box.showPopover?.();
      } catch {
        // Shown already.
      }
      const [w, h] = [box.offsetWidth, box.offsetHeight];
      const x = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
      let y = r.bottom + h + 14 < window.innerHeight ? r.bottom + 10 : r.top - h - 10;
      const first = box === b ? a.getBoundingClientRect() : null;
      if (first && x < first.right + 6 && x + w > first.left - 6 && y < first.bottom + 6 && y + h > first.top - 6) y = first.bottom + 8;
      box.style.left = `${x}px`;
      box.style.top = `${y}px`;
    }
  }, [el]);
  useEffect(() => {
    const timer = setTimeout(forgetRefusal, SAY_MS);
    const press = () => forgetRefusal();
    const listen = setTimeout(() => window.addEventListener("pointerdown", press, true));
    return () => {
      clearTimeout(timer);
      clearTimeout(listen);
      window.removeEventListener("pointerdown", press, true);
    };
  }, []);
  return (
    <>
      <div className="tip why hued" style={hue(by)} popover="manual" role="status" ref={why}><b>{name}</b> is using this right now. It is free again as soon as they stop.</div>
      <div className="tip" popover="manual" role="status" ref={how}>Or turn “Shared view” off here, to look around on your own.</div>
    </>
  );
}
