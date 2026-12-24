import { useEffect, useRef, type ReactNode } from "react";
import { Check, Ellipsis, Play, Plus, X } from "lucide-react";
import { durationText, stateText } from "../../lib/catalogTracks";
import { cap, many } from "../../lib/jukebox";
import { reasonsFor } from "../../lib/songMap";
import type { CatalogTrack } from "../../types";
import { useJukebox } from "../jukebox/session";
import { useSide } from "./context";
import { Button, IconButton, Picture } from "./kit";
import { menuNow } from "./menus";
import { animate, cx } from "./tools";

/** "November 18, 2019", or only the year where no more is known. */
function releasedText({ released, year }: CatalogTrack): string {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(released ?? "") ? new Date(`${released}T00:00:00Z`) : null;
  return day && !Number.isNaN(day.getTime())
    ? day.toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" })
    : released || (year ? String(year) : "");
}

const CAME_FROM: Record<CatalogTrack["origin"], string> = {
  growth: "The bot found it by itself",
  playlist: "A request for an AI playlist",
  play: "Someone played it by its name",
};

/**
 * Everything that is known of a song on the map, on a panel that floats over
 * the page. It does not shut the page off: a press on another dot shows that
 * song here, and the menus and messages stay in use.
 */
export function SongFull({ index, pick, more, close }: {
  index: number;
  pick: (index: number) => void;
  more: (el: Element) => void;
  close: () => void;
}) {
  const jb = useJukebox();
  const { playSong, queued } = useSide();
  const panel = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const song = jb.songAt(index);
  const { track, closest, region } = jb.songs[index];
  const plays = jb.plays.get(index);
  const waits = queued(song);
  const state = stateText(track);

  const closing = useRef(close);
  useEffect(() => {
    closing.current = close;
  });
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      // An open menu, or a dialog above, is what Escape is for first.
      if (e.key !== "Escape" || menuNow() || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      e.stopPropagation();
      closing.current();
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, []);

  // A reader starts at the top of each song. Chosen on the map, though, the
  // keys stay with the map.
  const last = useRef<number | null>(null);
  useEffect(() => {
    const first = last.current === null;
    if (last.current === track.id) return;
    last.current = track.id;
    if (first || document.activeElement === document.body) panel.current?.focus({ preventScroll: true });
    if (!first) animate(body.current, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "ease-out" });
  }, [track.id]);

  const facts: [string, ReactNode][] = [
    ["Kind of music", region >= 0 ? jb.areas[region] : "Not on the map yet"],
    ["Genres", cap((track.genres ?? []).join(", "))],
    ["Mood", cap((track.moods ?? []).join(", "))],
    ["Language", track.language],
    ["Released", releasedText(track)],
    ["Length", track.duration ? durationText(track.duration) : ""],
    ["Played here", plays ? many(plays, "time") : ""],
    ["Came from", CAME_FROM[track.origin]],
  ];
  return (
    <section className={cx("song-full", typeof document.startViewTransition !== "function" && "comes")} role="dialog"
      aria-label={`All about ${song.title}`} ref={panel} tabIndex={-1}>
      <header>
        <div><h2>{song.title}</h2><p>{song.artist}</p></div>
        <IconButton icon={Ellipsis} tip="More for this song" onClick={(e) => more(e.currentTarget)} />
        <IconButton icon={X} tip="Close" size={28} onClick={close} />
      </header>
      <div className="body" key={track.id} ref={body} data-scroll>
        <Picture song={song} big />
        <div className="line-up">
          <Button kind="strong" icon={Play} disabled={!jb.connected || !song.url} onClick={() => playSong(song)}>Play now</Button>
          <Button icon={waits ? Check : Plus} disabled={waits || !song.url} onClick={() => jb.add(song)}>
            {waits ? "In the queue" : "Add to the queue"}
          </Button>
        </div>
        {track.about?.trim() && <p>{track.about.trim()}</p>}
        {state && <p className="hint">{state}.</p>}
        <dl className="pairs">
          {facts.filter(([, value]) => value).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
        </dl>
        {closest.length > 0 && (
          <>
            <h3>Sounds like</h3>
            <ul>
              {closest.map((c) => {
                const other = jb.songAt(c.index);
                const why = cap(reasonsFor(jb.songs, index, c.index).join(", "));
                return (
                  <li key={c.index}>
                    <button type="button" onClick={() => pick(c.index)}>
                      <Picture song={other} />
                      <span><b>{other.title}</b><span>{other.artist}</span>{why && <small>{why}</small>}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
