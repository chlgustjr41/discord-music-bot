import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useJukebox } from "../jukebox/session";
import { useSide } from "./context";
import { guestsNow, watchGuests } from "./live";
import { hue, nameOf } from "./names";
import { forgetRefusal, groupOf, pointersNow, refusalNow, watchPointers, watchRefusal } from "./pointers";
import { findAgain, stays } from "./spots";
import { animate, cx } from "./tools";

/** The page is looked at this often for what moved on its own. */
const LOOK_MS = 300;

interface Shown {
  /** The thing it is at, as long as it is on the page. */
  el: Element | null;
  /** The song it belongs to, also when that is gone. */
  group: Element | null;
  spot: string;
  /** The press that was shown last. */
  press: string;
}

/** A row that glides to another place counts as there already. */
function restingAt(el: Element): DOMRect {
  const r = el.getBoundingClientRect();
  const row = el.closest("li");
  const moved = row && typeof DOMMatrixReadOnly === "function" ? getComputedStyle(row).transform : "none";
  if (!moved || moved === "none") return r;
  const { m41, m42 } = new DOMMatrixReadOnly(moved);
  return new DOMRect(r.x - m41, r.y - m42, r.width, r.height);
}

/** The height of a name, with the gap to the next. */
const NAME = 32;

interface Stand {
  box: DOMRect;
  x: number;
  y: number;
  /** The name is under the thing, or over it, and not beside the arrow: what
   *  is next to it stays free to read and to press. */
  under?: boolean;
  over?: boolean;
}

/** What a pointer stands at, and where: a place of its own for each kind of
 *  thing, beside what one reads or presses there. */
function standOf(el: Element, names = 1): Stand {
  const picture = el.matches("li") ? el.querySelector(".pic") : null;
  const box = restingAt(picture ?? el.closest(".field") ?? el);
  const { left, top, right, bottom, width, height } = box;
  // A song: on its picture, and not on its words.
  if (picture) return { box: restingAt(el), x: left + width * 0.2, y: top + height * 0.25 };
  // On the rim of the record.
  if (el.matches(".disc")) return { box, x: right - width * 0.15, y: bottom - height * 0.15 };
  if (height > 200) return { box, x: left + 20, y: top + 20 };
  const inset = Math.min(8, width * 0.15, height * 0.15);
  // At the foot of the window there is no room under it for all the names.
  const over = bottom + NAME * names > window.innerHeight;
  return {
    box, under: !over, over, y: over ? top + inset : bottom - inset,
    x: el.matches("input[type=range]") ? left + width / 2 : right - inset,
  };
}

/** Nothing else is over it there, and it is not scrolled away. */
function inSight(el: Element, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
  if (typeof document.elementFromPoint !== "function") return true;
  const top = document.elementFromPoint(x, y);
  const list = el.closest("ol, ul");
  // The rows of a list pass over each other when they change places.
  return !!top && (top.contains(el) || el.contains(top) || !!el.closest(".field")?.contains(top) || (!!list && list === top.closest("ol, ul")));
}

/** A pointer for each of the others, at what they pressed last. It snaps to
 *  the next thing, which lights up once; it floats while they do something, and
 *  is grey when they rest. Those at the same thing stand in one pile. */
export function Pointers() {
  const { people, selfId } = useSide();
  const { me } = useJukebox();
  const all = useSyncExternalStore(watchPointers, pointersNow);
  // A song that somebody drags takes their pointer along.
  useSyncExternalStore(watchGuests, guestsNow);
  const marks = useRef(new Map<string, HTMLDivElement>());
  const rings = useRef(new Map<string, HTMLElement>());
  const shown = useRef(new Map<string, Shown>());
  // Who did something a moment ago is here, even if their name is still on its way.
  const list = [...all].filter(([id, pointer]) => id !== selfId && (pointer.moves || pointer.fresh || people.some((p) => p.uid === id)));

  const place = useRef<(glide: boolean) => void>(() => {});
  useLayoutEffect(() => {
    place.current = (glide) => {
      for (const id of shown.current.keys()) if (!all.has(id)) shown.current.delete(id);
      const piles = new Map<Element, number>();
      const now = list.map(([id, { spot, n, moves }]) => {
        const was = shown.current.get(id);
        const press = `${spot} ${n}`;
        // Pressed anew, it may be another song at the same place.
        const same = was && (was.press === press || (was.el && was.spot === spot && stays(was.el, spot))) ? was : null;
        const el = findAgain(spot, same?.el ?? null, same?.group ?? null);
        shown.current.set(id, { el: el ?? same?.el ?? null, group: groupOf(el) ?? same?.group ?? null, spot, press });
        if (el) piles.set(el, (piles.get(el) ?? 0) + 1);
        // Of what was pressed before this page was there, nothing lights up.
        return { id, el, news: was ? was.press !== press : moves };
      });
      const rows = new Map<Element, number>();
      for (const { id, el, news } of now) {
        const mark = marks.current.get(id);
        if (!mark) continue;
        const at = el && standOf(el, piles.get(el));
        const on = !!at && inSight(el, at.x, at.y);
        const comes = mark.dataset.on !== "yes";
        mark.dataset.on = on ? "yes" : "no";
        if (!on) continue;
        const row = rows.get(el) ?? 0;
        rows.set(el, row + 1);
        const wide = mark.querySelector("b")?.offsetWidth ?? 0;
        const beside = !at.under && !at.over;
        mark.classList.toggle("under", !!at.under);
        mark.classList.toggle("above", !!at.over);
        mark.classList.toggle("mirrored", at.x + (beside ? wide + 20 : 24) > window.innerWidth - 4);
        // A long name at the left edge is moved in.
        mark.style.setProperty("--in", `${beside ? 0 : Math.max(0, Math.round(wide + 6 - at.x))}px`);
        mark.style.setProperty("--row", String(row));
        // It rides with the page when that scrolls, and snaps to another thing.
        mark.classList.toggle("glides", glide && !comes);
        mark.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
        const ring = rings.current.get(id);
        if (!ring || !news) continue;
        const { box } = at;
        ring.style.cssText += `;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;border-radius:${getComputedStyle(el.closest(".field") ?? el).borderRadius}`;
        animate(ring, [{ opacity: 0, outlineOffset: "14px" }, { opacity: 1, outlineOffset: "2px", offset: 0.35 }, { opacity: 1, offset: 0.6 }, { opacity: 0, outlineOffset: "2px" }], 800);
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
        <Fragment key={id}>
          <i className="ring hued" style={hue(id)} ref={(el) => {
            if (el) rings.current.set(id, el);
            else rings.current.delete(id);
          }} />
          <div className={cx("pointer hued", pointer.moves ? "moves" : "rests")} style={hue(id)}
            ref={(el) => {
              if (el) marks.current.set(id, el);
              else marks.current.delete(id);
            }}>
            <span className="floats">
              {/* Pressed anew, it dips once, as a finger does. */}
              <svg key={`${pointer.spot} ${pointer.n}`} viewBox="0 0 24 24"><path d="M3 2.5 20.5 11l-7.4 2.3L9.6 20.5Z" /></svg>
              <b>{nameOf(id, people, me)}</b>
            </span>
          </div>
        </Fragment>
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
