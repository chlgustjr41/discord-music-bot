import type { ReactNode } from "react";
import { cap, many } from "../../lib/jukebox";
import { PROBLEMS } from "../../lib/memberAccess";
import { playsText, reasonsFor } from "../../lib/songMap";
import { useJukebox, type Song } from "../jukebox/session";
import { saying, useTaste } from "../jukebox/taste";
import { useSide } from "./context";
import { Chips, Nothing, Picture } from "./kit";
import { Members } from "./Members";
import { openMenu } from "./menus";
import { AddOne } from "./SongList";
import { songMenu } from "./songMenus";
import { useKept, whose } from "./tools";

const MOST = 8;
const LIKELY = 12;

type Kind = "sound" | "songs" | "artists" | "people" | "moved" | "likely";
const KINDS: { id: Kind; text: string }[] = [
  { id: "sound", text: "Sound" }, { id: "songs", text: "Songs" }, { id: "artists", text: "Artists" },
  { id: "people", text: "People" }, { id: "moved", text: "Moved" }, { id: "likely", text: "You might like" },
];

interface Bar {
  key: string;
  name: string;
  count: number;
  /** What stands at the end of the bar. */
  said: string;
  note?: string;
  song?: Song;
}

/** Each with a bar as long as its share of the first one. */
function Bars({ rows, none }: { rows: Bar[]; none: string }) {
  const jb = useJukebox();
  const side = useSide();
  if (!rows.length) return <p className="hint">{none}</p>;
  const most = Math.max(...rows.map((r) => r.count), 1);
  return (
    <ol className="bars">
      {rows.slice(0, MOST).map(({ key, name, count, said, note, song }) => (
        <li key={key} onContextMenu={song && ((e) => openMenu(e, songMenu(side, jb, song)))}>
          {song && <Picture song={song} />}
          <b>{name}{note && <small>{note}</small>}</b>
          <i aria-hidden="true"><i style={{ width: `${(count / most) * 100}%` }} /></i>
          <span>{said}</span>
          {song && <AddOne song={song} />}
        </li>
      ))}
    </ol>
  );
}

/** What this server plays, from its play counts and what the bot knows of the songs. */
export function Taste() {
  const jb = useJukebox();
  const { me, top, playsReady } = jb;
  const { artists, genres, moods, people, drags, members } = useTaste(MOST);
  const [kind, setKind] = useKept<Kind>("taste", "sound");
  if (!playsReady) return <p className="hint big" role="status">Loading what we play…</p>;
  if (!top.length) {
    return <Nothing title="Nothing was played yet"><p>Play a few songs, and what this server likes shows up here.</p></Nothing>;
  }
  const plays = (rows: [string, number][]): Bar[] =>
    rows.map(([name, count]) => ({ key: name, name: cap(name), count, said: playsText(count) }));
  const views: Record<Kind, () => ReactNode> = {
    sound: () => (
      <>
        <p className="saying">{saying(genres[0]?.[0], moods[0]?.[0], artists[0]?.[0])}</p>
        {genres.length || moods.length ? (
          <>
            <h2>Kinds of music</h2>
            <Bars rows={plays(genres).slice(0, 5)} none="Not known for these songs yet." />
            <h2>Moods</h2>
            <Bars rows={plays(moods).slice(0, 5)} none="Not known for these songs yet." />
          </>
        ) : (
          <Members what="What kind of music is played">
            {() => <p className="hint">{jb.problem ? PROBLEMS[jb.problem] : jb.mapReady ? "Not known for these songs yet." : "Loading the songs…"}</p>}
          </Members>
        )}
      </>
    ),
    songs: () => (
      <Bars none="" rows={top.map((row) => {
        const count = row.playCount || 1;
        return { key: row.id, name: row.title, count, said: playsText(count), song: jb.songOf(row) };
      })} />
    ),
    artists: () => <Bars rows={plays(artists)} none="These songs came without an artist." />,
    people: () => (
      <>
        <h2>Whose songs were played most</h2>
        <Bars none="" rows={people.map(([name, count]) => ({ key: name, name: cap(whose(name, me)), count, said: playsText(count) }))} />
        <h2>Who does the most here</h2>
        <Bars none="Nobody yet. Adding, moving and searching count here."
          rows={members.map((m) => ({
            key: m.id, name: cap(whose(m.name, me)), count: m.total ?? 0, said: many(m.total ?? 0, "time"),
            note: `Added ${m.queueAdds ?? 0}, moved ${m.drags ?? 0}, searched ${m.searches ?? 0}`,
          }))} />
      </>
    ),
    moved: () => (
      <>
        <p className="hint">Songs that were moved around the most in the queue.</p>
        <Bars none="Nobody has moved a song yet."
          rows={drags.map((d) => ({ key: d.id, name: d.title, count: d.count, said: many(d.count, "move"), song: jb.songOf(d) }))} />
      </>
    ),
    likely: () => <Members what="What you might like">{() => <Likely />}</Members>,
  };
  return (
    <>
      <Chips label="What to show" value={kind} set={setKind} options={KINDS} />
      {views[kind]()}
    </>
  );
}

/** Songs not played here yet, each with the played one it is like and why. */
function Likely() {
  const jb = useJukebox();
  const side = useSide();
  const { likely, songs, plays, mapReady, problem } = jb;
  if (!likely.length) {
    return (
      <p className="hint" role="status">
        {problem ? PROBLEMS[problem]
          : mapReady ? "Nothing yet. A few more plays, and songs like them show up here." : "Looking for songs like yours…"}
      </p>
    );
  }
  return (
    <ul className="rows events">
      {likely.slice(0, LIKELY).map(({ index, because }) => {
        const song = jb.songAt(index);
        // The two that weigh most: all of them would fill four lines.
        const why = reasonsFor(songs, because, index).slice(0, 2).join(", ");
        return (
          <li key={song.url || index} onContextMenu={(e) => openMenu(e, songMenu(side, jb, song))}>
            <Picture song={song} />
            <span>
              <b>{song.title}</b>
              <span>Like {jb.songAt(because).title}, {playsText(plays.get(because) ?? 0)} here{why && `. ${cap(why)}`}</span>
            </span>
            <AddOne song={song} />
          </li>
        );
      })}
    </ul>
  );
}
