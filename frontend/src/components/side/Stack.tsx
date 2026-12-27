import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { Play } from "lucide-react";
import { useJukebox } from "../jukebox/session";
import { aimAgain, handNow, holdStack, pointerNow, watchHand } from "./carry";
import { useSide } from "./context";
import { discOf, placeIn } from "./disc";
import { Picture } from "./kit";
import { discNow, watchGuests } from "./live";
import { nameOf } from "./names";
import { Queue } from "./Queue";
import { cx } from "./tools";
import { GAP } from "./useRows";

/** So near to an end of the list, it runs on under a song that is held there. */
const EDGE = 56;

/** A dashed line that runs around a place where a song can be put. */
const Ants = () => <svg className="ants" aria-hidden="true"><rect /></svg>;

/**
 * The queue in the player, in place of the record. A song held over it finds
 * an open place between two others, and stays there when it is let go. Put on
 * the controls below, it plays (`PlayHere`).
 */
export function Stack({ plays }: { plays: RefObject<HTMLElement | null> }) {
  const jb = useJukebox();
  const { people } = useSide();
  const { held } = useSyncExternalStore(watchHand, handNow);
  const guest = useSyncExternalStore(watchGuests, discNow);
  const box = useRef<HTMLDivElement>(null);
  const roll = useRef<HTMLDivElement>(null);

  const own = held && !held.slot ? held : null;
  const ready = !!own && !own.done && own.what.keeps;
  const of = own?.zone === "crate" && own.what.keeps ? own : guest && !guest.gone && guest.signal.zone === "crate" ? guest : null;
  const disc = of && discOf(of);

  // Let go, the song keeps its place until the queue has it there.
  const sign = jb.keys.join("\n");
  const [before, setBefore] = useState<{ id: string; sign: string } | null>(null);
  if (disc?.done && before?.id !== disc.id) setBefore({ id: disc.id, sign });
  const real = !!disc?.filed && before?.id === disc.id && before.sign !== sign;
  const out = disc && !real ? disc.from(jb.keys) : -1;
  const others = jb.keys.length - (out < 0 ? 0 : 1);
  const at = disc && !real ? Math.min(disc.to, others) : null;
  const where = placeIn(at ?? 0, others);
  const who = disc?.guest && nameOf(disc.guest.id, people, jb.me);

  const keys = useRef(jb.keys);
  useLayoutEffect(() => {
    keys.current = jb.keys;
  });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    /** The song in the hand is not one of the others, wherever it was taken from. */
    const mine = () => handNow().held?.what.key;
    return holdStack({
      el, mine: true, plays: () => plays.current,
      aim: (m) => {
        const list = el.querySelector<HTMLElement>("ol.songs");
        const top = list?.getBoundingClientRect().top ?? 0;
        // Where they come to rest, and not where they are on their way there.
        return [...(list?.children ?? [])].filter((r) =>
          r instanceof HTMLElement && r.dataset.key !== GAP && r.dataset.key !== mine() && top + r.offsetTop + r.offsetHeight / 2 < m.clientY).length;
      },
      before: (n) => keys.current.filter((key) => key !== mine())[n],
      open: () => (el.querySelector(".gap-row > :first-child") ?? el).getBoundingClientRect(),
    });
  }, [plays]);

  const over = own?.zone === "crate" && !own.done;
  useEffect(() => {
    const el = roll.current;
    if (!over || !el) return;
    const tick = setInterval(() => {
      const r = el.getBoundingClientRect();
      const y = pointerNow().clientY;
      const near = y < r.top + EDGE ? y - r.top - EDGE : y > r.bottom - EDGE ? y - r.bottom + EDGE : 0;
      if (near) el.scrollTop += near / 5;
    }, 16);
    // With the wheel as well: the list went on under a hand that did not.
    el.addEventListener("scroll", aimAgain);
    return () => {
      clearInterval(tick);
      el.removeEventListener("scroll", aimAgain);
    };
  }, [over]);

  return (
    <div className={cx("stack", ready && "ready", over && "hot")} id="stack" role="region" aria-label="The queue in the player" ref={box}>
      <div className="stack-roll" ref={roll} data-scroll>
        <Queue brief gap={at === null || !disc ? null : {
          at, out,
          show: disc.filed ? (
            <><Picture song={disc.song} /><div className="name"><b>{disc.song.title}</b><span className="sub"><span>{disc.song.artist}</span></span></div></>
          ) : (
            <><i /><b key={where}>{who ? `${who}: ${where.toLowerCase()}` : where}</b><Ants /></>
          ),
        }} />
      </div>
      <Ants />
    </div>
  );
}

/** Over the controls while a song is in the hand: it plays when it is put here. */
export function PlayHere({ place }: { place: RefObject<HTMLDivElement | null> }) {
  const { held } = useSyncExternalStore(watchHand, handNow);
  const on = !!held && !held.slot && !held.done;
  return (
    <div className={cx("play-here", on && "ready", on && held.zone === "record" && held.what.can && "hot")} ref={place} aria-hidden="true">
      {on && (
        <>
          {held.what.can && <span className="round"><Play size={34} fill="currentColor" /></span>}
          <b>{held.what.can ? "Drop it here to play it now" : held.what.why}</b>
          <Ants />
        </>
      )}
    </div>
  );
}
