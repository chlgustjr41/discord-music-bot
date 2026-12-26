import { useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { cap, many } from "../../lib/jukebox";
import { playsText } from "../../lib/songMap";
import { useSeen } from "../../hooks/useSuggestions";
import { Disc } from "./Disc";
import { drop } from "./feel";
import { Members } from "./Members";
import { colourOf } from "./parts";
import { useJukebox, useNow, type Song } from "./session";
import { saying, useTaste, whyLikely } from "./taste";

const MOST = 5;

interface Bar {
  key: string;
  name: string;
  count: number;
  /** What stands at the end of the bar. */
  unit: string;
  song?: Song;
}

/** The first few, each with a bar as long as its share of the first one. */
function Bars({ rows, none }: { rows: Bar[]; none?: string }) {
  if (!rows.length) return <p className="soft">{none}</p>;
  return (
    <ol>
      {rows.slice(0, MOST).map(({ key, name, count, unit, song }) => (
        <li key={key}>
          {song && <Disc song={song} size={36} />}
          <div>
            <p className="song cut">{name}</p>
            <div className="measure" style={{ width: `${(count / rows[0].count) * 100}%` }} />
          </div>
          <span className="n">{unit}</span>
          {song && <Add song={song} />}
        </li>
      ))}
    </ol>
  );
}

function Add({ song }: { song: Song }) {
  const jb = useJukebox();
  return (
    <button type="button" className="ico" aria-label={`Add ${song.title} to the queue`} title="Add to queue"
      disabled={!song.url}
      onClick={(e) => {
        drop(e.currentTarget, colourOf(song));
        jb.add(song);
      }}>
      <Plus aria-hidden="true" size={20} />
    </button>
  );
}

/** What this server plays, from its play counts and what the catalog knows of the songs. */
export function RoomTaste() {
  const jb = useJukebox();
  const { top } = jb;
  const { artists, genres, moods, people, drags, members } = useTaste(MOST);
  const [who, setWho] = useState<"played" | "active">("played");

  if (!jb.playsReady) return <p className="soft" role="status">Loading what we play…</p>;
  if (!top.length) {
    return (
      <div className="empty" style={{ padding: "16px 0" }}>
        <h3>No plays yet</h3>
        <p>Play a few songs and the room's taste shows up here.</p>
      </div>
    );
  }
  const bars = (rows: [string, number][]): Bar[] =>
    rows.map(([name, count]) => ({ key: name, name: cap(name), count, unit: playsText(count) }));
  const tags = genres.length > 0 || moods.length > 0;
  const block = (title: string, body: ReactNode) => <section><h2>{title}</h2>{body}</section>;

  return (
    <>
      <p className="saying">{saying(genres[0]?.[0], moods[0]?.[0], artists[0]?.[0])}</p>
      <p className="soft" style={{ marginBottom: 24 }}>
        {top[0].title} is the most played song, {many(top[0].playCount || 1, "time")} so far. This changes live as
        music plays.
      </p>
      <div className="tops">
        {block("Songs", (
          <Bars rows={top.slice(0, MOST).map((row) => {
            const count = row.playCount || 1;
            return { key: row.id, name: row.title, count, unit: String(count), song: jb.songOf(row) };
          })} />
        ))}
        {block("Artists", <Bars rows={bars(artists)} none="These songs came without an artist." />)}
        {tags && block("Genres", <Bars rows={bars(genres)} none="Not known for these songs yet." />)}
        {tags && block("Moods", <Bars rows={bars(moods)} none="Not known for these songs yet." />)}
        {block("People", (
          <>
            <div className="racks" style={{ margin: "0 0 4px" }}>
              <button type="button" className="rack" aria-pressed={who === "played"} onClick={() => setWho("played")}>
                Songs played
              </button>
              <button type="button" className="rack" aria-pressed={who === "active"} onClick={() => setWho("active")}>
                Most active
              </button>
            </div>
            {who === "played" ? (
              <Bars rows={people.map(([name, count]) => ({ key: name, name, count, unit: playsText(count) }))} />
            ) : members.length ? (
              <ol>
                {members.map((m) => (
                  <li key={m.id}>
                    <div>
                      <p className="song cut">{m.name}</p>
                      <p className="n" style={{ whiteSpace: "normal" }}>
                        Added {m.queueAdds ?? 0}, moved {m.drags ?? 0}, searched {m.searches ?? 0}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="soft">Nobody yet. Adding, moving and searching count here.</p>
            )}
          </>
        ))}
        {block("Moved the most", (
          <Bars none="Nobody has fought over the queue order yet."
            rows={drags.map((d) => ({
              key: d.id, name: d.title, count: d.count, unit: many(d.count, "time"), song: jb.songOf(d),
            }))} />
        ))}
        <section className="whole">
          <h2>Songs we might like</h2>
          <Members what={`${tags ? "" : "its favourite genres and moods, and "}songs it might like`}>
            {() => <Likely />}
          </Members>
        </section>
      </div>
    </>
  );
}

/** Songs this server might like, each with the played one it is like and why. */
function Likely() {
  const jb = useJukebox();
  const now = useNow();
  const likely = jb.likely.slice(0, 9);
  const seen = useSeen(likely.map((s) => s.index), jb.saw);
  if (!likely.length) return <p className="soft" role="status">{jb.noLikely.title}. {jb.noLikely.text}</p>;
  return (
    <ol className="likely" ref={seen}>
      {likely.map((one) => {
        const song = jb.songAt(one.index);
        return (
          <li key={song.url || one.index}>
            <Disc song={song} size={36} />
            <div>
              <p className="song cut">{song.title}</p>
              <p className="why">{whyLikely(jb, one, now)}</p>
            </div>
            <Add song={song} />
          </li>
        );
      })}
    </ol>
  );
}
