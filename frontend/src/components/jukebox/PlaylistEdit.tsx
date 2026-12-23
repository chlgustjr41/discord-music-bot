import {
  useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type RefObject,
} from "react";
import {
  DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Check, GripVertical, ListPlus, Plus, Search, X } from "lucide-react";
import { many, moved } from "../../lib/jukebox";
import { PLAYLIST_NAME_MAX, PLAYLIST_TRACKS_MAX, SEARCH_QUERY_MAX } from "../../lib/limits";
import { searchSongs } from "../../lib/songMap";
import { Disc } from "./Disc";
import { savePlaylist, usePlaylists } from "./playlistData";
import { useJukebox, type Draft, type Song } from "./session";
import { useOnline } from "./useOnline";

export interface PlaylistEditProps {
  draft: Draft;
  /**
   * Set this to a function the shell asks before closing: return true to
   * stay open (unsaved changes). `asked` is true when the reader pressed
   * outside, false when Escape already shut the dialog.
   */
  guard: RefObject<((asked: boolean) => boolean) | null>;
  close: () => void;
}

type DraftTrack = Draft["tracks"][number];

/** A song of the draft. The number stays with it, however it is moved. */
interface Row {
  id: number;
  track: DraftTrack;
}

interface Group {
  label: string;
  songs: Song[];
}

/** Enough to choose from; more words find the rest. */
const SHOWN = 60;

/** A playlist being made or changed, inside the wide dialog. */
export function PlaylistEdit({ draft, guard, close }: PlaylistEditProps) {
  const jb = useJukebox();
  const [name, setName] = useState(draft.title);
  const [rows, setRows] = useState<Row[]>(() => draft.tracks.map((track, id) => ({ id, track })));
  const [query, setQuery] = useState("");
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [said, setSaid] = useState("");
  const keepOn = useRef<HTMLButtonElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  // Work is never thrown away by a stray press: leaving with changes asks first.
  const changed = name.trim() !== draft.title.trim() || rows.length !== draft.tracks.length ||
    rows.some((r, i) => r.track !== draft.tracks[i]);
  const leave = () => (changed && !saving ? setAsking(true) : close());
  useImperativeHandle(guard, () => (asked: boolean) => {
    if (!changed) return false;
    // Escape has its own way to the question (below); this one is for a press outside.
    if (asked) setAsking(true);
    return true;
  }, [changed]);
  useEffect(() => {
    if (!changed) return;
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setAsking((was) => !was);
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [changed]);
  useEffect(() => {
    if (asking) keepOn.current?.focus();
  }, [asking]);
  // A new playlist starts with its name, once the dialog around it is open.
  const fresh = !draft.name;
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => nameField.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [fresh]);

  const inside = new Set(rows.map((r) => r.track.url));
  const add = (songs: Song[]) => {
    const known = new Set(inside);
    const more = songs.filter((s) => s.url && !known.has(s.url) && known.add(s.url));
    if (!more.length) return;
    if (rows.length + more.length > PLAYLIST_TRACKS_MAX) {
      return setProblem(`A playlist can hold at most ${many(PLAYLIST_TRACKS_MAX, "song")}.`);
    }
    setProblem("");
    const next = rows.reduce((most, r) => Math.max(most, r.id), -1) + 1;
    setRows([
      ...rows,
      ...more.map((s, i) => ({
        id: next + i,
        track: { title: s.title, artist: s.artist, url: s.url, thumbnail: s.thumbnail, duration: s.duration, requestedBy: jb.me },
      })),
    ]);
    setSaid(more.length === 1 ? `Added ${more[0].title}` : `Added ${many(more.length, "song")}`);
    // They go to the end of the list: show it.
    requestAnimationFrame(() => list.current?.scrollTo?.({ top: list.current.scrollHeight }));
  };
  const takeOut = (url: string) => {
    setProblem("");
    setRows(rows.filter((r) => r.track.url !== url));
  };
  const focusRow = (i: number, what: string) =>
    requestAnimationFrame(() =>
      list.current?.querySelectorAll<HTMLElement>("[data-row]")[i]?.querySelector<HTMLElement>(what)?.focus());
  const move = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= rows.length || from === to) return;
    setRows(moved(rows, from, to));
    setSaid(`${rows[from].track.title} is now number ${to + 1} of ${rows.length}`);
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over) move(rows.findIndex((r) => r.id === active.id), rows.findIndex((r) => r.id === over.id));
  };

  const save = async () => {
    setSaving(true);
    setProblem("");
    const to = name.trim();
    const wrong = await savePlaylist(jb.serverId, { was: draft.name, name: to, tracks: rows.map((r) => r.track), by: jb.me });
    if (wrong) {
      setSaving(false);
      setProblem(wrong);
      return;
    }
    close();
    jb.say(`Saved ${to}`);
    // Its page went by the old name.
    if (draft.name && draft.name !== to) jb.go("playlists", { list: `saved:${to}` });
  };

  return (
    <div className="boxin">
      <header>
        <h2 tabIndex={-1} style={{ outline: 0 }}>{draft.name ? "Edit playlist" : "New playlist"}</h2>
        <button type="button" className="ico" aria-label="Close" title="Close" onClick={leave}>
          <X aria-hidden="true" size={20} />
        </button>
      </header>
      <label>
        <strong>Name</strong>
        <div className="field" style={{ marginTop: 6 }}>
          <input ref={nameField} value={name} maxLength={PLAYLIST_NAME_MAX} placeholder="Saturday kitchen" autoComplete="off"
            onChange={(e) => {
              setName(e.target.value);
              setProblem("");
            }} />
        </div>
      </label>
      <div className="edit">
        <section aria-label="Songs in the playlist">
          <h3>{many(rows.length, "song")}</h3>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={rows.map((r) => r.id)} strategy={verticalListSortingStrategy}>
              <ul data-scroll ref={list}>
                {rows.map((row, i) => (
                  <Entry key={row.id} row={row} song={jb.songOf(row.track)}
                    onKeys={(e) => {
                      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
                      if (!step) return;
                      e.preventDefault();
                      move(i, i + step);
                      focusRow(Math.max(0, Math.min(rows.length - 1, i + step)), ".hold");
                    }}
                    onRemove={(byKeyboard) => {
                      setProblem("");
                      setRows(rows.filter((r) => r !== row));
                      setSaid(`Removed ${row.track.title}`);
                      if (byKeyboard) focusRow(Math.min(i, rows.length - 2), ".ico");
                    }} />
                ))}
                {!rows.length && <li className="soft pl-none">No songs yet. Find some and add them.</li>}
              </ul>
            </SortableContext>
          </DndContext>
        </section>
        <Finder query={query} setQuery={setQuery} draft={draft} inside={inside} add={add} takeOut={takeOut} />
      </div>
      <p className="sr-only" role="status">{said}</p>
      {asking ? (
        <footer role="alertdialog" aria-label="Discard your changes?">
          <p><strong>Discard your changes?</strong></p>
          <button type="button" className="btn end" onClick={close}>Discard</button>
          <button type="button" className="btn" ref={keepOn} onClick={() => setAsking(false)}>Keep editing</button>
        </footer>
      ) : (
        <footer>
          {problem && <p role="alert" className="pl-problem">{problem}</p>}
          <button type="button" className="btn" onClick={leave}>Cancel</button>
          <button type="button" className="btn main" disabled={saving || !name.trim() || !rows.length} onClick={() => void save()}>
            {saving ? "Saving" : "Save playlist"}
          </button>
        </footer>
      )}
    </div>
  );
}

function Entry({ row, song, onKeys, onRemove }: {
  row: Row;
  song: Song;
  onKeys: (e: KeyboardEvent<HTMLButtonElement>) => void;
  onRemove: (byKeyboard: boolean) => void;
}) {
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: row.id });
  return (
    <li ref={setNodeRef} data-row className={"line wgrip" + (isDragging ? " dragging" : "")}
      style={{ transform: CSS.Transform.toString(transform && { ...transform, x: 0 }), transition }}>
      <button type="button" className="hold" ref={setActivatorNodeRef} title="Drag to move"
        aria-label={`Move ${song.title}. Drag, or use the up and down arrow keys.`}
        style={{ touchAction: "none", cursor: "grab" }} {...listeners} onKeyDown={onKeys}>
        <GripVertical aria-hidden="true" size={20} />
      </button>
      <Disc song={song} />
      <Words song={song} />
      <button type="button" className="ico" aria-label={`Remove ${song.title}`} title="Remove" onClick={(e) => onRemove(!e.detail)}>
        <X aria-hidden="true" size={20} />
      </button>
    </li>
  );
}

const Words = ({ song }: { song: Song }) => (
  <span className="cut">
    <span className="song cut" title={song.title}>{song.title}</span>
    <span className="artist cut">{song.artist}</span>
  </span>
);

/** The right side: songs to add. From the queue and what was played here, what
 *  the bot knows, the other playlists, and online. */
function Finder({ query, setQuery, draft, inside, add, takeOut }: {
  query: string;
  setQuery: (query: string) => void;
  draft: Draft;
  /** The links of the songs in the playlist. */
  inside: Set<string>;
  add: (songs: Song[]) => void;
  takeOut: (url: string) => void;
}) {
  const jb = useJukebox();
  const { state, songs, songAt, songOf, recent, top, likely } = jb;
  const { lists } = usePlaylists(jb.serverId);
  const online = useOnline(query);
  const q = query.trim();
  const link = /^https?:/i.test(q);
  const box = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0;
  }, [q]);
  const hits = useMemo(() => searchSongs(songs, link ? "" : q), [songs, q, link]);

  const queue = [...(state.currentTrack ? [state.currentTrack] : []), ...(state.queue ?? [])];
  const played = [...recent, ...top];
  const has = (t: { title: string; artist?: string }) => `${t.title} ${t.artist ?? ""}`.toLowerCase().includes(q.toLowerCase());
  const said: Group[] = link
    ? []
    : q
      ? [
          {
            label: "Songs we have",
            songs: [
              ...[...queue, ...played, ...lists.flatMap((l) => l.tracks)].filter(has).map(songOf),
              ...hits.matches.slice(0, SHOWN).map(songAt),
            ],
          },
          { label: "Similar", songs: hits.related.slice(0, 10).map(({ index }) => songAt(index)) },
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
  const found = online.results.map(songOf).filter((s) => s.url);
  const more = found.filter((s) => !inside.has(s.url));
  const note = !q ? ""
    : online.status === "searching" ? (link ? "Reading the link" : "Looking online")
    : online.status === "timeout" ? "The search timed out. Make sure the bot is connected, then try again."
    : online.status === "failed" ? "The search could not be sent. Check your connection and try again."
    : online.status === "none" ? (link ? "Nothing was found at this link." : "Nothing was found online.")
    : "";

  const line = (song: Song, key: string) => {
    const on = inside.has(song.url);
    return (
      <li className="line" key={key}>
        <Disc song={song} />
        <Words song={song} />
        <button type="button" className={"ico" + (on ? " on" : "")} aria-pressed={on}
          aria-label={on ? `Take ${song.title} out of the playlist` : `Add ${song.title} to the playlist`}
          title={on ? "In the playlist. Press to take it out." : "Add to the playlist"}
          onClick={() => (on ? takeOut(song.url) : add([song]))}>
          {on ? <Check aria-hidden="true" size={20} /> : <Plus aria-hidden="true" size={20} />}
        </button>
      </li>
    );
  };
  return (
    <section aria-label="Songs to add">
      <div className="field">
        <Search aria-hidden="true" size={18} />
        <input type="search" enterKeyHint="search" aria-label="Find songs to add" placeholder="Find songs or paste a link" autoComplete="off"
          maxLength={SEARCH_QUERY_MAX} value={query} onChange={(e) => setQuery(e.target.value)} />
        {query && (
          <button type="button" className="ico" aria-label="Clear the search" title="Clear the search" onClick={() => setQuery("")}>
            <X aria-hidden="true" size={18} />
          </button>
        )}
      </div>
      <ul data-scroll ref={box}>
        {groups.map((g) => [
          <li key={g.label} className="pl-group">{g.label}</li>,
          ...g.songs.map((s) => line(s, `${g.label} ${s.url}`)),
        ])}
        {found.length > 0 && (
          <li className="pl-group">
            <span className="cut">{online.playlistName ? `From ${online.playlistName}` : link ? "From your link" : "Online"}</span>
            {more.length > 1 && (
              <button type="button" className="btn" onClick={() => add(more)}>
                <ListPlus aria-hidden="true" size={18} />Add all {more.length}
              </button>
            )}
          </li>
        )}
        {found.map((s, i) => line(s, `online ${i} ${s.url}`))}
        <li className="soft pl-none" role="status" hidden={!note && (groups.length > 0 || found.length > 0)}>
          {note || (groups.length || found.length ? "" : q ? "No songs match. Try other words." : "Type a name, or paste a YouTube or SoundCloud link.")}
        </li>
      </ul>
    </section>
  );
}
