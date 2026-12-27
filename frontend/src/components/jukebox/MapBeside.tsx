import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronLeft, ExternalLink, Plus } from "lucide-react";
import { factsText, safeTrackUrl, stateText } from "../../lib/catalogTracks";
import { cap, many } from "../../lib/jukebox";
import { reasonsFor, topArtists } from "../../lib/songMap";
import { useSeen } from "../../hooks/useSuggestions";
import { Disc } from "./Disc";
import { drop } from "./feel";
import { Menu } from "./kit";
import { AREA_COLOURS, NO_AREA, colourOf, songItems } from "./parts";
import { useJukebox, useNow } from "./session";
import { whyLikely } from "./taste";

/** Rows shown at first, and more with each press: an area can hold hundreds. */
const ROWS = 60;

export interface Answer {
  kind: "search" | "played" | "area";
  key: string;
  title: string;
  /** Said when it holds no songs. */
  none: string;
  matches: number[];
  similar: { index: number; because: number; heard?: number }[];
}

function Row({ index, note, onPick }: { index: number; note?: string; onPick: (index: number) => void }) {
  const jb = useJukebox();
  const song = jb.songAt(index);
  return (
    <li className="line">
      <Disc song={song} />
      <button type="button" className="cut" title={`${song.title}, ${song.artist}`} onClick={() => onPick(index)}>
        <span className="song cut">{song.title}</span>
        <span className="artist cut">{note || song.artist}</span>
      </button>
      <span className="acts">
        <button type="button" className="ico" aria-label={`Add ${song.title} to the queue`} disabled={!song.url}
          title={song.url ? "Add to queue" : stateText(jb.songs[index].track)}
          onClick={(e) => {
            drop(e.currentTarget, colourOf(song));
            jb.add(song);
          }}>
          <Plus aria-hidden="true" size={20} />
        </button>
      </span>
    </li>
  );
}

/** Rows of songs, the first of them at once and the rest on request. */
function Rows({ rows, onPick, suggested }: {
  rows: { index: number; note?: string }[];
  onPick: (index: number) => void;
  /** They are songs to like, which rest once somebody looked at them. */
  suggested?: boolean;
}) {
  const jb = useJukebox();
  const [shown, setShown] = useState(ROWS);
  const seen = useSeen(suggested ? rows.slice(0, shown).map((row) => row.index) : [], jb.saw);
  const more = Math.min(ROWS, rows.length - shown);
  return (
    <>
      <ul ref={seen}>
        {rows.slice(0, shown).map((row) => <Row key={row.index} {...row} onPick={onPick} />)}
      </ul>
      {more > 0 && (
        <button type="button" className="btn" style={{ flex: "none" }} onClick={() => setShown(shown + ROWS)}>
          Show {more} more of {rows.length.toLocaleString("en-US")}
        </button>
      )}
    </>
  );
}

/** One song: what it is like, how it is played here, and what is close to it. */
function Chosen({ index, onPick, back }: { index: number; onPick: (index: number) => void; back: () => void }) {
  const jb = useJukebox();
  const song = jb.songAt(index);
  const { track, closest, region } = jb.songs[index];
  const plays = jb.plays.get(index);
  const rank = useMemo(() => {
    const name = (track.artist ?? "").trim().toLowerCase();
    return name ? topArtists(jb.top).findIndex(([artist]) => artist.toLowerCase() === name) + 1 : 0;
  }, [jb.top, track.artist]);
  const link = safeTrackUrl(track.url);
  const about = track.about?.trim().replace(/\.$/, "");
  // The year stands above, and the catalog's own counts are of every server.
  const facts = factsText({ ...track, released: undefined, year: undefined, plays: undefined, up: undefined, down: undefined })
    .split(" · ").filter(Boolean).join(", ");
  const tags = [track.genres, track.moods].map((t) => cap((t ?? []).join(", "))).filter(Boolean).join(". ");
  const state = stateText(track);
  return (
    <>
      <button type="button" className="btn plain" data-back style={{ alignSelf: "flex-start", margin: "-6px 0 6px -14px", flex: "none" }}
        onClick={back}>
        <ChevronLeft aria-hidden="true" size={18} />Back to the list
      </button>
      <div className="chosen">
        <Disc song={song} size={76} />
        <div style={{ minWidth: 0 }}>
          <h2 style={{ overflowWrap: "anywhere" }}>{song.title}</h2>
          <p>{song.artist}{track.year ? `${song.artist ? ", " : ""}${track.year}` : ""}</p>
        </div>
      </div>
      <div style={{ display: "flex", gap: 8, margin: "12px 0 4px" }}>
        <button type="button" className="btn main" style={{ flex: 1 }} disabled={!song.url}
          onClick={(e) => {
            drop(e.currentTarget, colourOf(song));
            jb.add(song);
          }}>
          Add to queue
        </button>
        {song.url && <Menu label={`More for ${song.title}`} items={songItems(jb, song).slice(1, 3)} />}
        {link && (
          <a className="ico" href={link} target="_blank" rel="noopener noreferrer"
            aria-label={`Open ${song.title} on its own page, in a new tab`} title="Open its page in a new tab">
            <ExternalLink aria-hidden="true" size={20} />
          </a>
        )}
      </div>
      {about && <p style={{ marginTop: 10, overflowWrap: "anywhere" }}>{about}.</p>}
      <p>
        {tags && `${tags}. `}
        {plays ? `Played ${many(plays, "time")} here.` : "Not among the songs most played here."}
        {rank > 0 && rank <= 10 && ` ${song.artist} is number ${rank} of the artists played here.`}
      </p>
      <p>
        {region >= 0 ? `In the area ${jb.areas[region]}.` : "Not on the map yet."}
        {facts && ` ${facts}.`}{state && ` ${state}.`}
      </p>
      {closest.length > 0 && (
        <>
          <h3>Closest songs</h3>
          <Rows onPick={onPick}
            rows={closest.map((c) => ({ index: c.index, note: reasonsFor(jb.songs, index, c.index).join(", ") }))} />
        </>
      )}
    </>
  );
}

/** Beside the map (below it on a phone): the same songs as a list, or one of them. */
export function MapBeside({ answer, chosen, now, counts, phone, onPick, onArea }: {
  answer: Answer | null;
  chosen: number;
  now: number;
  /** Songs in each area. */
  counts: number[];
  phone: boolean;
  onPick: (index: number) => void;
  onArea: (region: number | null) => void;
}) {
  const jb = useJukebox();
  const time = useNow();
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef(chosen);
  useEffect(() => {
    if (shown.current === chosen) return;
    shown.current = chosen;
    const el = box.current;
    if (!el) return;
    if (chosen >= 0) el.scrollTop = 0;
    // The row that was pressed is gone: the keyboard goes on from the top.
    if (!document.activeElement || document.activeElement === document.body) {
      el.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    }
  }, [chosen]);

  return (
    <div className="beside" data-scroll ref={box} role="region"
      aria-label={chosen >= 0 ? "The chosen song" : "Songs on the map"}>
      {chosen >= 0 ? (
        <Chosen key={chosen} index={chosen} onPick={onPick} back={() => onPick(-1)} />
      ) : answer ? (
        <>
          <h2>{answer.title}</h2>
          {!answer.matches.length && <p>{answer.none}</p>}
          {answer.kind === "area" && (
            <button type="button" className="btn plain" style={{ alignSelf: "flex-start", marginLeft: -14, flex: "none" }}
              onClick={() => onArea(null)}>
              <ChevronLeft aria-hidden="true" size={18} />All areas
            </button>
          )}
          <Rows key={answer.key} onPick={onPick}
            rows={answer.matches.map((index) => ({
              index,
              note: answer.kind === "played" ? `Played ${many(jb.plays.get(index) ?? 0, "time")}`
                : jb.songs[index].region < 0 ? "Not on the map yet" : undefined,
            }))} />
          {answer.similar.length > 0 && (
            <>
              <h3>{answer.kind === "search" ? "Similar to those" : "You might like"}</h3>
              <Rows key={`${answer.key} similar`} onPick={onPick} suggested={answer.kind === "played"}
                rows={answer.similar.map(({ index, because, heard }) => ({
                  index,
                  note: heard ? whyLikely(jb, { index, because, heard }, time)
                    : `Like ${jb.songs[because].track.title}: ${reasonsFor(jb.songs, because, index).join(", ")}`,
                }))} />
            </>
          )}
        </>
      ) : (
        <>
          <h2>Songs that sound alike sit together</h2>
          <p>
            {phone ? "Press" : "Point at"} a song to see what it is like. Bigger ones are played more here. Search to
            light some up.
          </p>
          <h3>Areas</h3>
          {jb.areas.map((name, i) => (
            <button type="button" className="area" key={i} onClick={() => onArea(i)}
              style={{ "--dot": AREA_COLOURS[jb.toneOf(i)] ?? NO_AREA, flex: "none", textAlign: "left" } as CSSProperties}>
              <span className="dot" />{name}<span className="n">{counts[i]}</span>
            </button>
          ))}
          {now >= 0 && (
            <>
              <h3>Playing now</h3>
              <ul><Row index={now} onPick={onPick} /></ul>
            </>
          )}
        </>
      )}
      <p className="sr" role="status">
        {answer && `${answer.title}. ${answer.similar.length ? `${many(answer.similar.length, "similar song")} nearby.` : ""}`}
      </p>
    </div>
  );
}
