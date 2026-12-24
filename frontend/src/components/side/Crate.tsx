import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { aimedAt, lengthOf, lineOf, nth, standsAt } from "../../lib/hands";
import { many } from "../../lib/jukebox";
import { useJukebox, type Song } from "../jukebox/session";
import { aimAgain, handNow, holdCrate, pointerNow, watchHand, type Held, type Zone } from "./carry";
import { useSide } from "./context";
import { Picture } from "./kit";
import { discNow, moveOf, watchGuests, type DiscGuest } from "./live";
import { useSleeve, warm } from "./sleeves";
import { cx, isTouch } from "./tools";
import { nameOf } from "./names";

/** How long it takes to roll back in: as in side.css. */
const ROLL_MS = 320;
/** So near to an end of the line, it runs on; after a moment, for a hand that only comes past. */
const EDGE = 64;
const EDGE_WAIT_MS = 320;

/** The record in a hand, whoever's it is. */
interface Disc {
  id: string;
  song: Pick<Song, "title" | "artist" | "url" | "thumbnail">;
  zone: Zone;
  to: number;
  /** Where it was taken from in the queue; -1 for a song from elsewhere. */
  from: (keys: string[]) => number;
  done: boolean;
  filed: boolean;
  /** It can go in the queue. */
  keeps: boolean;
  guest: DiscGuest | null;
}
const discOf = (of: Held | DiscGuest): Disc =>
  "signal" in of
    ? { ...of.signal, id: moveOf(of), from: () => (of.signal.kind === "disc" ? of.signal.from : -1), filed: of.filed, keeps: true, guest: of }
    : {
        id: String(of.id), song: of.what.song, zone: of.zone, to: of.to, done: of.done, filed: of.filed, keeps: of.what.keeps, guest: null,
        from: (keys) => (of.what.key === undefined ? -1 : keys.indexOf(of.what.key)),
      };

/**
 * The queue as records in a crate, seen from the side. It rolls out of the
 * player as soon as a song is held over it, makes room where the hand points,
 * and takes the song in there. It does so for everybody who is here, except
 * for one who is just using what it would cover.
 */
export function Crate({ place }: { place: "panel" | "bar" | "slot" }) {
  const { held } = useSyncExternalStore(watchHand, handNow);
  const guest = useSyncExternalStore(watchGuests, discNow);
  const { state, songOf } = useJukebox();
  const [away, setAway] = useState("");

  // The colours are read once a song is taken up, a moment before they are needed.
  const about = !!held || !!guest;
  const ahead = useRef({ queue: state.queue, songOf });
  useEffect(() => {
    ahead.current = { queue: state.queue, songOf };
  });
  useEffect(() => {
    if (about) warm((ahead.current.queue ?? []).slice(0, 40).map((t) => ahead.current.songOf(t)));
  }, [about]);

  const own = held && held.zone !== "out" && (place === "slot") === held.slot ? held : null;
  // Folded into a bar, the player stays small for what others do.
  const lent = !own && place === "panel" && guest && !guest.gone && away !== moveOf(guest) ? guest : null;
  const of = own ?? lent;
  const on = of && !(discOf(of).done && discOf(of).zone === "record") ? of : null;
  // What it shows while it rolls back in.
  const [last, setLast] = useState(on);
  if (on && on !== last) setLast(on);
  const open = !!on;
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setLast(null), ROLL_MS);
    return () => clearTimeout(timer);
  }, [open]);
  return last && <Records disc={discOf(last)} open={open} place={place} giveWay={() => lent && setAway(moveOf(lent))} />;
}

function Records({ disc, open, place, giveWay }: {
  disc: Disc;
  open: boolean;
  place: "panel" | "bar" | "slot";
  giveWay: () => void;
}) {
  const jb = useJukebox();
  const { now, people } = useSide();
  const { guest, zone, done, filed, song } = disc;
  const mine = !guest;

  // While a record is on its way in, the line stays as the hand left it. The
  // queue itself may have it by then, or only a moment later.
  const { keys } = jb;
  const queue = useMemo(() => jb.state.queue ?? [], [jb.state.queue]);
  const [kept, setKept] = useState({ keys, queue });
  const frozen = done && !filed;
  if (!frozen && kept.keys !== keys) setKept({ keys, queue });
  const line = frozen ? kept : { keys, queue };
  const sign = line.keys.join("\n");
  const [before, setBefore] = useState<{ id: string; sign: string } | null>(null);
  if (done && before?.id !== disc.id) setBefore({ id: disc.id, sign });
  /** The queue has it now: what stood in its place is not needed any more. */
  const real = filed && before?.id === disc.id && before.sign !== sign;

  const out = real ? -1 : disc.from(line.keys);
  const order = useMemo(() => line.keys.map((_, i) => i).filter((i) => i !== out), [line.keys, out]);
  /** How many others there are, and its place among them. */
  const others = real ? order.length - 1 : order.length;
  const at = zone !== "crate" || !disc.keeps ? null : Math.min(disc.to, others);
  /** The place that is held open for it. */
  const to = real ? null : at;

  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(420);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => el.clientWidth && setRoom(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const wide = lineOf(order.length, room, isTouch() ? 24 : 18, to);
  const stand = filed ? { ...wide, gap: wide.w } : wide;
  const { w, gap } = stand;
  const most = Math.max(0, lengthOf(stand) - room);
  const [run, setRun] = useState(0);
  // Its own hand moves the line; for somebody else's, the open place is brought into sight.
  const shift = Math.max(0, Math.min(most, mine ? run : to === null ? 0 : to * w + gap / 2 - room / 2));

  const latest = useRef({ line: stand, shift, most, order, keys: line.keys });
  useLayoutEffect(() => {
    latest.current = { line: stand, shift, most, order, keys: line.keys };
  });
  useLayoutEffect(() => {
    const [el, records] = [box.current, row.current];
    if (!open || !el || !records) return;
    return holdCrate({
      el, mine,
      aim: (m) => aimedAt(latest.current.line, m.clientX - records.getBoundingClientRect().left + latest.current.shift),
      before: (n) => latest.current.keys[latest.current.order[n]],
      open: () => {
        const r = records.getBoundingClientRect();
        const { line: l, shift: s } = latest.current;
        const x = Math.max(0, Math.min(r.width, (l.to ?? 0) * l.w - s + (l.gap - l.w) / 2));
        return { x: r.left + x, y: r.top, width: l.w, height: r.height };
      },
    });
  }, [open, mine]);

  // A line longer than the player runs on under a hand near its end, or with the wheel.
  const runs = open && mine && zone === "crate" && !done;
  useEffect(() => {
    if (!runs) return;
    const go = (by: number) => {
      const l = latest.current;
      const s = Math.max(0, Math.min(l.most, l.shift + by));
      if (s === l.shift) return;
      latest.current = { ...l, shift: s };
      setRun(s);
      aimAgain();
    };
    let since = 0;
    const tick = setInterval(() => {
      const r = row.current?.getBoundingClientRect();
      if (!r) return;
      const x = pointerNow().clientX;
      const near = x < r.left + EDGE ? x - r.left - EDGE : x > r.right - EDGE ? x - r.right + EDGE : 0;
      if (!near) since = 0;
      else if ((since += 16) > EDGE_WAIT_MS) go(near / 6);
    }, 16);
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      go(e.deltaY + e.deltaX);
    };
    window.addEventListener("wheel", wheel, { passive: false });
    return () => {
      clearInterval(tick);
      window.removeEventListener("wheel", wheel);
    };
  }, [runs]);

  const first = Math.max(0, Math.floor((shift - gap) / w) - 3);
  const shown = order.slice(first, first + Math.ceil(room / w) + 8);
  const songAt = (i: number) => (line.queue[i] ? jb.songOf(line.queue[i]) : undefined);
  const inHand = jb.songOf(song);
  const next = at === null ? undefined : songAt(order[real ? at + 1 : at]);
  const previous = at ? songAt(order[at - 1]) : now?.song;
  const where = at === 0 ? "Plays next" : at === others ? "Last in line" : `${nth((at ?? 0) + 1)} in line`;
  const who = guest && nameOf(guest.id, people, jb.me);
  return (
    <div className={cx("crate", `from-${place}`, guest && "guest", open ? "in" : "out")} aria-hidden="true" ref={box}
      onPointerDown={giveWay}>
      <div className="sheet">
        <div className="records" ref={row}>
          <div className={cx("belt", guest && "led")} style={{ "--w": `${w}px`, transform: `translateX(${-shift}px)` } as CSSProperties}>
            {shown.map((i, n) => {
              const spot = first + n;
              const beside = to !== null && !filed && (spot === to || spot === to - 1);
              return <Sleeve key={line.keys[i]} song={jb.songOf(line.queue[i])} x={standsAt(stand, spot)} up={beside} />;
            })}
            {to !== null && (
              filed ? <Sleeve song={inHand} x={to * w} fresh />
                : <i className="gap-here" style={{ transform: `translateX(${to * w + (gap - w) / 2}px)` }} />
            )}
          </div>
          {!order.length && to === null && <p className="bare">No songs are waiting</p>}
        </div>
        <div className="crate-says">
          {at === null ? (
            <>
              <b>{order.length ? `${many(order.length, "song")} up next` : "The queue"}</b>
              <p className="hint">
                {who ? `${who} has a record in hand.`
                  : disc.keeps ? "Drop it in here to store it for later, or on the record to play it now."
                    : "This song cannot be stored: there is no link to it yet."}
              </p>
            </>
          ) : (
            <>
              <b>{who ? `${who}: ${where.toLowerCase()}` : where}</b>
              <Beside word="After" song={previous} />
              <Beside word="Before" song={next} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** One of the two songs that it would stand between. */
const Beside = ({ word, song }: { word: string; song: Song | undefined }) =>
  song ? (
    <p className="beside" key={song.url}><span>{word}</span><Picture song={song} /><b>{song.title}</b><i>{song.artist}</i></p>
  ) : null;

/** A stored record, seen from its side: the colours are those of the song's picture. */
const Sleeve = memo(function Sleeve({ song, x, up, fresh }: { song: Song; x: number; up?: boolean; fresh?: boolean }) {
  const colours = useSleeve(song);
  const [a, b, c] = colours ?? [];
  return (
    <i className={cx("sleeve", `t${song.tone}`, up && "up", fresh && "fresh")}
      style={{ transform: `translateX(${x}px)`, "--a": a, "--b": b, "--c": c } as CSSProperties}><s /></i>
  );
});
