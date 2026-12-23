import { useLayoutEffect, useRef } from "react";
import { cap, many } from "../../lib/jukebox";
import { reasonsFor } from "../../lib/songMap";
import { Disc } from "./Disc";
import { toneClass } from "./parts";
import { useJukebox } from "./session";

const WIDE = 330;
const GAP = 24;

/** Read over the map while a song is pointed at: large, and only what helps
 *  to decide. Pressing the song opens the rest beside the map. */
export function MapCard({ index, x, y }: { index: number; x: number; y: number }) {
  const jb = useJukebox();
  const card = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const song = jb.songAt(index);
  const { track, closest } = jb.songs[index];
  const plays = jb.plays.get(index);
  const kinds = [...(track.genres ?? []).slice(0, 2), ...(track.moods ?? []).slice(0, 2)];

  // Beside the song, never over it, and never out of the map's frame. Where
  // neither side has room it goes below or above, without the list: the songs
  // of the list are lit and named on the map itself.
  useLayoutEffect(() => {
    const el = card.current;
    const frame = el?.parentElement;
    if (!el || !frame) return;
    const [W, H] = [frame.clientWidth, frame.clientHeight];
    const right = x + GAP + WIDE <= W;
    const tight = !right && x - GAP - WIDE < 8;
    if (list.current) list.current.hidden = tight;
    const tall = el.offsetHeight;
    const left = right ? x + GAP : tight ? Math.min(W - WIDE - 8, x - WIDE / 2) : x - GAP - WIDE;
    const top = !tight ? Math.min(H - tall - 8, y - 70) : y + GAP + tall + 8 <= H ? y + GAP : y - GAP - tall;
    el.style.left = `${Math.max(8, left)}px`;
    el.style.top = `${Math.max(8, top)}px`;
  }, [index, x, y]);

  return (
    <div className={`tip ${toneClass(song)}`} ref={card} aria-hidden="true">
      <header>
        <Disc song={song} size={58} />
        <div>
          <b>{song.title}</b>
          <i>{song.artist}{track.year ? `${song.artist ? ", " : ""}${track.year}` : ""}</i>
        </div>
      </header>
      {kinds.length > 0 && <p className="kinds">{kinds.map((k) => <span key={k}>{cap(k)}</span>)}</p>}
      <p className="heard">{plays ? `Played ${many(plays, "time")} here` : "Not among the songs most played here"}</p>
      {closest.length > 0 && (
        <div ref={list}>
          <h3>Sounds like</h3>
          <ul>
            {closest.slice(0, 3).map((c) => (
              <li key={c.index}>
                <strong className="cut">{jb.songs[c.index].track.title}</strong>
                <span className="cut">{cap(reasonsFor(jb.songs, index, c.index).slice(0, 2).join(", "))}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
