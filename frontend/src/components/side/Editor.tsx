import { useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Check, Plus, Search, X } from "lucide-react";
import { long, many, moved } from "../../lib/jukebox";
import { PLAYLIST_NAME_MAX, PLAYLIST_TRACKS_MAX, SEARCH_QUERY_MAX } from "../../lib/limits";
import { searchSongs } from "../../lib/songMap";
import { savePlaylist } from "../jukebox/playlistData";
import { useJukebox, type Draft, type Song } from "../jukebox/session";
import { useOnline } from "../jukebox/useOnline";
import { useSide } from "./context";
import { Button, IconButton, Picture, Seek } from "./kit";
import { Ours } from "./SongList";
import { trackOf } from "./songMenus";
import { isTouch, leave } from "./tools";
import { useRows } from "./useRows";

/** The shell asks this before it closes the box: true to stay, because there
 *  are changes. `shut` says that Escape has closed the box already. */
export type Guard = RefObject<(() => boolean) | null>;

interface Entry {
  /** Stays with the song, however it is moved. */
  id: number;
  track: Draft["tracks"][number];
}

/** Enough to choose from; more words find the rest. */
const SHOWN = 60;

/** A playlist made or changed by hand: its songs on one side, songs to add on the other. */
export function Editor({ draft, guard, close }: { draft: Draft; guard: Guard; close: () => void }) {
  const jb = useJukebox();
  const side = useSide();
  const [name, setName] = useState(draft.title);
  const [rows, setRows] = useState<Entry[]>(() => draft.tracks.map((track, id) => ({ id, track })));
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [said, setSaid] = useState("");
  const nameField = useRef<HTMLInputElement>(null);

  // Work is never thrown away by a stray press: leaving with changes asks first.
  const changed = name.trim() !== draft.title.trim() || rows.length !== draft.tracks.length ||
    rows.some((r, i) => r.track !== draft.tracks[i]);
  const ask = () => {
    if (!changed || saving) return false;
    setAsking(true);
    return true;
  };
  useImperativeHandle(guard, () => ask);
  const quit = () => void (ask() || close());
  // A new playlist starts with its name, once the box around it is open.
  const fresh = !draft.name;
  useEffect(() => {
    if (!fresh || isTouch()) return;
    const timer = setTimeout(() => nameField.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [fresh]);

  const inside = new Set(rows.map((r) => r.track.url));
  const move = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= rows.length || from === to) return;
    setRows(moved(rows, from, to));
    setSaid(`${rows[from].track.title} is now number ${to + 1} of ${rows.length}`);
  };
  const { list, down } = useRows({ move: (key, to) => move(rows.findIndex((r) => String(r.id) === key), to) });
  const add = (songs: Song[]) => {
    const known = new Set(inside);
    const more = songs.filter((s) => s.url && !known.has(s.url) && known.add(s.url));
    if (!more.length) return;
    if (rows.length + more.length > PLAYLIST_TRACKS_MAX) {
      return setProblem(`A playlist can hold at most ${many(PLAYLIST_TRACKS_MAX, "song")}.`);
    }
    setProblem("");
    const next = rows.reduce((most, r) => Math.max(most, r.id), -1) + 1;
    setRows([...rows, ...more.map((s, i) => ({ id: next + i, track: trackOf(s, jb.me) }))]);
    setSaid(more.length === 1 ? `Added ${more[0].title}` : `Added ${many(more.length, "song")}`);
    // They go to the end of the list: show it.
    requestAnimationFrame(() => list.current?.scrollTo?.({ top: list.current.scrollHeight, behavior: "smooth" }));
  };
  const takeOut = (gone: (row: Entry) => boolean) => {
    setProblem("");
    setRows((now) => now.filter((r) => !gone(r)));
  };
  const focusRow = (i: number) =>
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>("[data-key]")[i]?.focus());
  const keys = (e: KeyboardEvent<HTMLLIElement>, row: Entry, i: number) => {
    if (e.target !== e.currentTarget) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const last = rows.length - 1;
    if (step) {
      if (e.altKey) move(i, i + step);
      focusRow(Math.max(0, Math.min(last, i + step)));
    } else if (e.key === "Delete") {
      takeOut((r) => r === row);
      focusRow(Math.min(i, last - 1));
    } else return;
    e.preventDefault();
  };

  const to = name.trim();
  const save = async () => {
    setSaving(true);
    setProblem("");
    const wrong = await savePlaylist(jb.serverId, { was: draft.name, name: to, tracks: rows.map((r) => r.track), by: jb.me });
    if (wrong) {
      setSaving(false);
      return setProblem(wrong);
    }
    close();
    jb.say(`Saved ${to}`);
    // Its page went by the old name.
    if (draft.name && draft.name !== to) side.go(`list:saved:${to}`);
  };
  const seconds = rows.reduce((sum, r) => sum + (r.track.duration || 0), 0);
  return (
    <>
      <header>
        <h2>{draft.name ? "Edit playlist" : "New playlist"}</h2>
        <Button icon={X} onClick={quit}>Close</Button>
      </header>
      {asking && (
        <div className="tell" role="alert">
          <p><b>Discard your changes?</b></p>
          <Button kind="danger" onClick={close}>Discard</Button>
          <Button autoFocus onClick={() => setAsking(false)}>Keep editing</Button>
        </div>
      )}
      <div className="halves editing">
        <section aria-label="Songs in the playlist">
          <label className="field">
            <input ref={nameField} value={name} maxLength={PLAYLIST_NAME_MAX} autoComplete="off"
              placeholder="Name of the playlist" aria-label="Name of the playlist"
              onChange={(e) => {
                setName(e.target.value);
                setProblem("");
              }} />
          </label>
          <h3>
            {many(rows.length, "song")}
            {rows.length > 0 && <small>{seconds > 0 && `, ${long(seconds)}`}. {isTouch() ? "Hold a song to move it." : "Drag to change the order."}</small>}
          </h3>
          {rows.length ? (
            <ol className="songs small queue" ref={list} data-scroll aria-label="Songs in the playlist">
              {rows.map((row, i) => {
                const song = jb.songOf(row.track);
                return (
                  <li key={row.id} data-key={row.id} className="song" tabIndex={0} aria-label={`${song.title}, ${song.artist}`}
                    onPointerDown={down} onKeyDown={(e) => keys(e, row, i)}>
                    <Picture song={song} />
                    <div className="name"><b>{song.title}</b><span>{song.artist}</span></div>
                    <div className="acts">
                      <IconButton icon={X} tip="Remove" aria-label={`Remove ${song.title}`}
                        onClick={(e) => void leave(e.currentTarget.closest("li"), () => takeOut((r) => r.id === row.id))} />
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : <p className="hint">Add songs from the other list.</p>}
        </section>
        <Finder text={text} setText={setText} draft={draft} inside={inside} add={add}
          takeOut={(url) => takeOut((r) => r.track.url === url)} />
      </div>
      <p className="sr" role="status">{said}</p>
      <footer>
        <Button kind="strong" icon={Check} disabled={saving || !to || !rows.length} onClick={() => void save()}>
          {saving ? "Saving" : "Save the playlist"}
        </Button>
        {problem ? <p role="alert" className="wrong">{problem}</p>
          : !(to && rows.length) && <p className="hint">{rows.length ? "Give it a name first." : "Add at least one song."}</p>}
      </footer>
    </>
  );
}

interface Group {
  label: string;
  songs: Song[];
}

/** Songs to add: found online, or without a search those at hand. */
function Finder({ text, setText, draft, inside, add, takeOut }: {
  text: string;
  setText: (text: string) => void;
  draft: Draft;
  /** The links of the songs in the playlist. */
  inside: Set<string>;
  add: (songs: Song[]) => void;
  takeOut: (url: string) => void;
}) {
  const { state, songs, songAt, songOf, recent, likely } = useJukebox();
  const { known } = useSide();
  const online = useOnline(text);
  const q = text.trim();
  const link = /^https?:/i.test(q);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0;
  }, [q]);
  const hits = useMemo(() => searchSongs(songs, link ? "" : q), [songs, q, link]);

  const queue = [...(state.currentTrack ? [state.currentTrack] : []), ...(state.queue ?? [])];
  const found = online.results.map(songOf);
  const said: Group[] = q
    ? [
        { label: online.playlistName ? `From ${online.playlistName}` : link ? "From your link" : "Found online", songs: found },
        { label: "Songs we have", songs: hits.matches.map(songAt) },
        { label: "Similar songs", songs: hits.related.slice(0, 10).map(({ index }) => songAt(index)) },
      ]
    : [
        { label: "Taken out", songs: draft.tracks.filter((t) => !inside.has(t.url)).map(songOf) },
        { label: "In the queue", songs: queue.map(songOf) },
        { label: "Played lately", songs: recent.slice(0, 12).map(songOf) },
        { label: "You might like", songs: likely.slice(0, 20).map(({ index }) => songAt(index)) },
      ];
  // A song is shown once, in the first group that has it.
  const seen = new Set<string>();
  const once = (list: Song[]) => list.filter((s) => s.url && !seen.has(s.url) && seen.add(s.url)).slice(0, SHOWN);
  const groups = said.map((g) => ({ ...g, songs: once(g.songs) })).filter((g) => g.songs.length);
  const more = link ? found.filter((s) => s.url && !inside.has(s.url)) : [];
  const note = !q ? ""
    : online.status === "searching" || online.status === "idle" ? (link ? "Reading the link…" : "Looking online…")
    : online.status === "timeout" ? "The search took too long. Make sure the bot is in a voice channel, then try again."
    : online.status === "failed" ? "The search could not be sent. Check your connection and try again."
    : online.status === "none" ? (link ? "Nothing was found at this link." : "No song was found online.")
    : "";
  return (
    <section aria-label="Songs to add">
      <Seek words={q}>
        <label className="field">
          <Search aria-hidden="true" size={26} />
          <input type="search" enterKeyHint="search" autoComplete="off" value={text} maxLength={SEARCH_QUERY_MAX}
            placeholder="Find songs to add" aria-label="Find songs to add, or paste a link" onChange={(e) => setText(e.target.value)} />
        </label>
      </Seek>
      <div className="songs groups" ref={box} data-scroll>
        <p className="hint" role="status">{note}</p>
        {more.length > 1 && <Button icon={Plus} onClick={() => add(more)}>Add all {more.length}</Button>}
        {groups.map(({ label, songs: list }) => (
          <div key={label}>
            <h3>{label}</h3>
            <ol className="songs small">
              {list.map((song) => {
                const on = inside.has(song.url);
                return (
                  <li key={song.url} className="song">
                    <Picture song={song} />
                    <div className="name">
                      <b>{song.title}</b>
                      <span className="sub"><span>{song.artist}</span>{label === "Found online" && known(song) && <Ours />}</span>
                    </div>
                    <div className="acts">
                      <IconButton icon={on ? Check : Plus} size={on ? 28 : 30} kind={on ? "in-list" : undefined} aria-pressed={on}
                        tip={on ? "In the playlist. Press to take it out" : "Add"}
                        aria-label={on ? `Take ${song.title} out of the playlist` : `Add ${song.title} to the playlist`}
                        onClick={() => (on ? takeOut(song.url) : add([song]))} />
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
        {!note && !groups.length && <p className="hint">Type a name, or paste a YouTube or SoundCloud link.</p>}
      </div>
    </section>
  );
}
