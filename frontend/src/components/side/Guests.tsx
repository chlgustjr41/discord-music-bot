import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useJukebox } from "../jukebox/session";
import { FILED_MS, HAND, at, crateNow, fileIn, panelOf, platter, putOn } from "./carry";
import { useSide } from "./context";
import { fileGuest, finishGuest, guestsNow, isDisc, moveOf, watchGuests, type DiscGuest } from "./live";
import { hue, nameOf, signs } from "./names";
import { cx, isPhone } from "./tools";
import { Face } from "./Turntable";

/** More of them at once would be a crowd. */
const MOST = 3;

/** The records that others hold over the player, over the player here. */
export function Guests() {
  const guests = useSyncExternalStore(watchGuests, guestsNow);
  return guests.filter(isDisc).slice(0, MOST).map((guest) => <GuestDisc key={moveOf(guest)} guest={guest} />);
}

/** Where it is on this page; null when the player is out of sight. */
function spotOf({ signal }: DiscGuest): { x: number; y: number; d: number } | null {
  const p = platter();
  const r = p && panelOf(p);
  if (!p || !r) return null;
  const small = p.el.matches(".small");
  const d = small ? 64 : isPhone() ? 92 : HAND;
  const crate = signal.zone === "crate" ? crateNow() : null;
  if (crate) {
    const open = crate.open();
    // On the records it stands, on a row it lies.
    return { x: open.x + open.width / 2, y: open.y + (open.height > d ? 4 : open.height / 2), d: d * 0.75 };
  }
  const [cx0, cy0] = [p.r.left + p.r.width / 2, p.r.top + p.r.height / 2];
  // Folded, there is no line of records to hold it over: it waits beside the small one.
  const [x, y] = signal.zone === "crate" ? [small ? 0.06 : 0.7, 0.4] : [signal.x, signal.y];
  const keep = (v: number, low: number, high: number) => Math.max(low, Math.min(Math.max(low, high), v));
  return {
    x: keep(cx0 + x * (x < 0 ? cx0 - r.left : r.right - cx0), r.left + d / 2, r.right - d / 2),
    y: keep(cy0 + y * (y < 0 ? cy0 - r.top : r.bottom - cy0), r.top + d / 2, r.bottom - d / 2),
    d,
  };
}

/** Where on this page it comes from: its row in the queue, or whoever has it. */
function comesFrom(id: string): DOMRect | null {
  for (const what of [".song.theirs", ".people .face"]) {
    const of = [...document.querySelectorAll<HTMLElement>(`.sd ${what}`)].find((el) => el.dataset.by === id);
    const r = (of?.querySelector(".pic") ?? of)?.getBoundingClientRect();
    if (r?.height && r.bottom > 0 && r.top < window.innerHeight) return r;
  }
  return null;
}

function GuestDisc({ guest }: { guest: DiscGuest }) {
  const { choices, people, expect } = useSide();
  const jb = useJukebox();
  const { signal, gone } = guest;
  const { song, done, zone } = signal;
  const el = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLDivElement>(null);
  const [size] = useState(() => Math.max(HAND, platter()?.r.width ?? 0));

  // It is seen to come from somewhere: from there it glides over the player.
  const { id } = guest;
  useLayoutEffect(() => {
    const [disc, r] = [el.current, comesFrom(id)];
    if (!disc) return;
    const p = r ? null : platter()?.r;
    disc.style.transition = "none";
    if (r) disc.style.transform = at(r.left + r.width / 2, r.top + r.height / 2, r.height / size);
    else if (p) disc.style.transform = at(p.left + p.width / 2, p.top, HAND / size);
    // Laid out here once, or the browser would know of no movement.
    void disc.offsetWidth;
    disc.style.transition = "";
  }, [id, size]);
  useLayoutEffect(() => {
    if (done) return;
    const to = spotOf(guest);
    for (const part of [el.current, tag.current]) {
      if (part) part.style.visibility = to ? "visible" : "hidden";
    }
    if (!to) return;
    if (el.current) el.current.style.transform = at(to.x, to.y, to.d / size);
    if (tag.current) tag.current.style.transform = `translate(${to.x}px, ${to.y + to.d / 2 + 8}px) translateX(-50%)`;
  }, [guest, done, size]);

  const latest = useRef({ guest, jb, people, expect });
  useEffect(() => {
    latest.current = { guest, jb, people, expect };
  });
  const landing = useRef(false);
  useEffect(() => {
    if (!done || landing.current) return;
    landing.current = true;
    const mine = latest.current.guest;
    const end = () => finishGuest(mine);
    const disc = el.current;
    if (!disc || !platter()) return end();
    if (zone === "record") {
      void putOn(disc, size, song.url, () => {
        const l = latest.current;
        l.expect(l.jb.songOf(song), signs(mine.id, l.people));
      }, end);
      return;
    }
    void fileIn(disc, size).then(() => {
      fileGuest(mine);
      setTimeout(end, FILED_MS);
    });
  }, [done, zone, size, song]);

  const half = -size / 2;
  return (
    <>
      <div className={cx("carried guest", gone && "gone", zone === "crate" && "low")} ref={el} aria-hidden="true"
        style={{ width: size, height: size, left: half, top: half }}>
        <div className="carried-disc"><Face song={song} face={choices.disc} calm /></div>
      </div>
      {!done && !gone && zone === "record" && <div className="carry-word guest hued" style={hue(id)} ref={tag} aria-hidden="true">{nameOf(guest.id, people, jb.me)}</div>}
    </>
  );
}
