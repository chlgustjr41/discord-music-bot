import { useEffect, useMemo, useRef, useState } from "react";
import { deleteDoc, doc } from "firebase/firestore";
import { ChevronDown, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { db } from "../../firebase";
import { inFilter } from "../../lib/catalogTracks";
import { ago, cap, many } from "../../lib/jukebox";
import { PROBLEMS } from "../../lib/memberAccess";
import { noteSearch, useSearched } from "../../hooks/useSearched";
import { useSeen } from "../../hooks/useSuggestions";
import { closestTo, searchSongs } from "../../lib/songMap";
import type { Way } from "../../lib/together";
import type { MusicHistoryEntry } from "../../types";
import { millisOf, useJukebox, useNow, type Song } from "../jukebox/session";
import { useOnline, type Online } from "../jukebox/useOnline";
import { useSide } from "./context";
import { Button, Chips, IconButton, Nothing } from "./kit";
import { Members } from "./Members";
import { openMenu, type Line } from "./menus";
import { Ours, SongList, type Row } from "./SongList";
import { useShared } from "./together";
import { isTouch, useKept } from "./tools";
import { Who } from "./Who";

/** Results of a search at a time, and songs of the long list of all. */
const PAGE = 8;
const LONG = 60;
const SIMILAR = 24;
const MIGHT = 14;

/** Add songs: what the search above the tabs finds, and without one some songs
 *  to pick from. */
export function Add() {
  const { find, led } = useSide();
  const q = find.text.trim();
  const { focus } = find;
  const start = useRef(led ? null : focus);
  useEffect(() => {
    // On a phone that would bring up the keyboard over the songs. And who was
    // taken here by somebody else did not come to type.
    if (!isTouch()) start.current?.();
  }, []);
  if (!q) return <Shelves />;
  return (
    <>
      <Chips label="Where to look" value={find.way} set={find.look} options={WAYS} />
      {find.way === "similar" ? <Similar key={q} q={q} />
        : find.way === "recent" ? <Searched />
          : <Found q={q} clear={() => {
            find.set("");
            focus();
          }} />}
    </>
  );
}

const WAYS: { id: Way; text: string }[] = [
  { id: "online", text: "Online" },
  { id: "similar", text: "Similar songs" },
  { id: "recent", text: "Recently searched" },
];
const isLink = (q: string) => /^https?:/i.test(q);

const TROUBLE: Partial<Record<Online["status"], [string, string]>> = {
  timeout: ["The search took too long", "Make sure the bot is in a voice channel, then try again."],
  failed: ["The search could not be sent", "Check your connection and try again."],
};

const NONE: Online["results"] = [];
interface Answer { q: string; online: Online }
/** Words that stood for this long were meant so: they are kept for the others. */
const MEANT_MS = 3000;

/** One list: what the internet has, with a mark on what is already here. */
function Found({ q, clear }: { q: string; clear: () => void }) {
  const jb = useJukebox();
  const { find, together, selfId } = useSide();
  // Back from another tab, the answer is still here: asking again would take
  // the bot from whoever else is searching.
  const [had, setHad] = useKept<Answer | null>("found", null);
  const known = had?.q === q ? had.online : null;
  const asked = useOnline(known ? "" : q, !find.by);
  const online = known ?? asked;
  const link = isLink(q);
  // While the bot looks for the next words, the last answer stays in sight.
  const [kept, setKept] = useState<Answer | null>(known && { q, online: known });
  const looking = online.status === "searching" || online.status === "idle";
  if (online.status === "done" && kept?.online !== online) {
    setKept({ q, online });
    setHad({ q, online });
  }
  const shown = looking && kept ? kept.online : online;
  const [more, setMore] = useState({ q, count: PAGE });
  const count = more.q === q ? more.count : PAGE;
  const found = shown.results.map(jb.songOf);

  // The one who looked for it leaves it under "Recently searched".
  const keeps = together.on && !find.by && !link && online.status === "done" && selfId ? selfId : "";
  const latest = useRef({ results: online.results, me: jb.me });
  useEffect(() => {
    latest.current = { results: online.results, me: jb.me };
  });
  const { sessionCode } = jb;
  useEffect(() => {
    if (!keeps) return;
    const timer = setTimeout(() => {
      const { results, me } = latest.current;
      void noteSearch(sessionCode, keeps, { words: q, name: me, songs: results });
    }, MEANT_MS);
    return () => clearTimeout(timer);
  }, [keeps, q, sessionCode]);

  if (looking && !found.length) {
    return <p className="hint big" role="status">{link ? "Reading the link…" : "Looking online…"}</p>;
  }
  if (!found.length) {
    const [title, text] = TROUBLE[online.status] ?? (link
      ? ["Nothing was found at this link", "Links from YouTube and SoundCloud work."]
      : ["No song found", "Try fewer words, a mood such as calm, or a link from YouTube."]);
    return (
      <Nothing title={title}>
        <p role="status">{text}</p>
        <div className="line-up"><Button onClick={clear}>Clear the search</Button></div>
      </Nothing>
    );
  }
  const all = link && found.length > 1;
  const visible = found.slice(0, link ? undefined : count);
  const label = shown.playlistName ?? many(found.length, "song");
  return (
    <>
      <div className="facts found">
        <p role="status">
          {all ? <>From the playlist <b>{shown.playlistName ?? "in your link"}</b></> : link ? "From your link" : "Found online"}
        </p>
        {all
          ? <Button icon={Plus} kind="strong" onClick={() => jb.add(found, "end", label)}>Add all {found.length}</Button>
          : <p className="key"><Ours /><span>means your server has it</span></p>}
      </div>
      <div className={looking ? "stale" : undefined} aria-busy={looking}>
        <SongList mark label="Songs found online" rows={visible.map((song, i) => ({ key: `${i} ${song.url}`, song }))} />
      </div>
      {!looking && !link && found.length > count && (
        <div className="line-up after">
          <Button icon={ChevronDown} onClick={() => setMore({ q, count: count + PAGE })}>Show more results</Button>
        </div>
      )}
    </>
  );
}

/** What this server knows of these words, and what is like it. */
function Similar({ q }: { q: string }) {
  const { songs, songAt, problem, tracks } = useJukebox();
  // A link says nothing itself: the song it led to does.
  const [had] = useKept<Answer | null>("found", null);
  const online = had?.q === q ? had.online.results : NONE;
  const words = !isLink(q) ? q : online[0]?.title ?? "";
  const hits = useMemo(() => {
    const said = searchSongs(songs, words);
    if (said.matches.length) {
      // "IU" is in "Titanium" too: names that begin with the words go first.
      const begins = (i: number) => ` ${songAt(i).title} ${songAt(i).artist}`.toLowerCase().includes(` ${words.trim().toLowerCase()}`);
      return { ...said, matches: [...said.matches.filter(begins), ...said.matches.filter((i) => !begins(i))] };
    }
    // The server has no such words, but maybe songs that the internet found for them.
    const urls = new Set(online.map((s) => s.url));
    return closestTo(songs, songs.flatMap((_, i) => (urls.has(songAt(i).url) ? [i] : [])));
  }, [songs, songAt, words, online]);
  const similar = [...hits.matches, ...hits.related.map((r) => r.index)].map(songAt).filter((s) => s.url).slice(0, SIMILAR);
  return (
    <Members what="The list of similar songs">
      {() => similar.length ? (
        <SongList rows={similar.map((song) => ({ key: song.url, song }))} label="Similar songs" />
      ) : !tracks && !problem ? <p className="hint big" role="status">Loading the songs…</p>
        : problem ? <Nothing title="The songs did not come"><p>{PROBLEMS[problem]}</p></Nothing>
          : <Nothing title="No similar songs"><p>None of the songs your server knows is like this. Look online instead.</p></Nothing>}
    </Members>
  );
}

/** What was looked for in this session, by anyone, with the first songs that were found. */
function Searched() {
  const jb = useJukebox();
  const { find } = useSide();
  const now = useNow();
  const searches = useSearched(jb.sessionCode);
  if (!searches) return <p className="hint big" role="status">Loading…</p>;
  if (!searches.length) {
    return <Nothing title="Nothing yet"><p>What people here look for shows up in this list, with the songs that were found.</p></Nothing>;
  }
  return searches.map(({ id, words, name, at, songs }) => (
    <section className="searched" key={id}>
      <h3>
        <Button icon={Search} kind="quiet" aria-label={`Look for ${words} again`} onClick={() => {
          find.set(words);
          find.look("online");
        }}>{words}</Button>
        <span><Who name={name} /> {ago(at, now)}</span>
      </h3>
      <SongList label={`Found for ${words}`} rows={songs.map((song) => ({ key: song.url, song: jb.songOf(song) }))} />
    </section>
  ));
}

type Shelf = "might" | "top" | "recent" | "all";
const SHELVES: { id: Shelf; text: string }[] = [
  { id: "might", text: "You might like" },
  { id: "recent", text: "Played recently" },
  { id: "top", text: "Most played" },
  { id: "all", text: "All songs" },
];

/** Without a search: songs to pick from. */
function Shelves() {
  const jb = useJukebox();
  const { live } = useSide();
  const now = useNow();
  const [shelf, setShelf] = useShared<Shelf>("shelf", SHELVES.map((s) => s.id));

  // Held still while one reads: only what was added since goes from it.
  const waiting = new Set((jb.state.queue ?? []).map((t) => t.url));
  const might = jb.likely.map((one) => ({ ...one, song: jb.songAt(one.index) }))
    .filter(({ song }) => !waiting.has(song.url)).slice(0, MIGHT);
  const seen = useSeen(might.map((s) => s.index), jb.saw);
  const [renewing, setRenewing] = useState(false);
  const renew = jb.renew && (async () => {
    setRenewing(true);
    const answer = await jb.renew?.();
    setRenewing(false);
    if (answer === "none") live().say("There are no other songs right now. Try again another day.");
    if (answer === "failed") live().say("Other songs could not be fetched. Try again in a moment.");
  });

  const forget = async (row: Row) => {
    if (!row.ref) return;
    try {
      await deleteDoc(doc(db, "servers", jb.serverId, "musicHistory", row.ref));
      live().say(`Forgot that ${row.song.title} was played`);
    } catch (e) {
      console.warn("Add: play not forgotten", e);
      live().say("That could not be forgotten. Check your connection and try again.");
    }
  };
  const played = (rows: MusicHistoryEntry[], note: (row: MusicHistoryEntry) => string): Row[] =>
    rows.slice(0, 40).map((row) => {
      const song = jb.songOf(row);
      return { key: row.id, ref: row.id, song, note: [song.artist, note(row)].filter(Boolean).join(", ") };
    });
  const forgetting = (row: Row): Line[] => [
    { icon: Trash2, kind: "danger", text: "Forget that it was played", run: () => void forget(row) },
  ];

  let view;
  if (shelf === "all") view = <Members what="The list of all songs">{() => <Everything />}</Members>;
  else if (shelf === "might") {
    view = might.length ? (
      <div ref={seen}>
        <SongList key={shelf} label="You might like" rows={might.map(({ song, heard }) => ({
          key: song.url, song,
          note: heard ? [song.artist, `played ${ago(heard, now)}`].filter(Boolean).join(", ") : undefined,
        }))} />
      </div>
    ) : !jb.access ? <Members what="What you might like">{() => null}</Members>
      : <Nothing title={jb.noLikely.title}><p>{jb.noLikely.text}</p></Nothing>;
  } else {
    const rows = shelf === "top"
      ? played(jb.top, (row) => `played ${many(row.playCount || 1, "time")}`)
      : played(jb.recent, (row) => (millisOf(row.addedAt) ? ago(millisOf(row.addedAt), now) : ""));
    const name = SHELVES.find((s) => s.id === shelf)!.text;
    view = rows.length ? <SongList key={shelf} label={name} rows={rows} extra={forgetting} />
      : <Nothing title="Nothing was played yet"><p>Songs show up here once they are played.</p></Nothing>;
  }
  return (
    <>
      <div className="with-more">
        <Chips label="Which songs" value={shelf} set={setShelf} options={SHELVES} />
        {shelf === "might" && renew && (
          <IconButton icon={RefreshCw} kind={renewing ? "turning" : undefined} tip="Show other songs" disabled={renewing}
            onClick={() => void renew()} />
        )}
      </div>
      {view}
    </>
  );
}

/** Every song the bot knows, by kind. */
function Everything() {
  const jb = useJukebox();
  const { songs, areas, regions, problem, tracks } = jb;
  const now = useNow(3600_000) / 1000;
  const [group, setGroup] = useShared("group");
  const [more, setMore] = useState({ group, count: LONG });
  const count = more.group === group ? more.count : LONG;

  const groups = useMemo(() => {
    const made = new Map<string, { name: string; dot?: number; indexes: number[] }>();
    made.set("every", { name: "Every song", indexes: [] });
    regions.forEach((_, i) => made.set(`area ${i}`, { name: cap(areas[i]), dot: i, indexes: [] }));
    made.set("week", { name: "New this week", indexes: [] });
    made.set("people", { name: "Added by people", indexes: [] });
    made.set("bot", { name: "Found by the bot", indexes: [] });
    made.set("nowhere", { name: "Not on the map yet", indexes: [] });
    songs.forEach(({ track, region }, i) => {
      made.get("every")!.indexes.push(i);
      made.get(region >= 0 ? `area ${region}` : "nowhere")?.indexes.push(i);
      if (inFilter(track, "recent", now)) made.get("week")!.indexes.push(i);
      made.get(inFilter(track, "people", now) ? "people" : "bot")!.indexes.push(i);
    });
    for (const g of made.values()) {
      const name = (i: number) => `${songs[i].track.artist ?? ""}\u0000${songs[i].track.title}`;
      g.indexes.sort((a, b) => name(a).localeCompare(name(b)));
    }
    return made;
  }, [songs, regions, areas, now]);

  if (problem) return <Nothing title="The songs did not come"><p>{PROBLEMS[problem]}</p></Nothing>;
  if (!tracks) return <p className="hint big" role="status">Loading the songs…</p>;
  const current = groups.has(group) ? group : "every";
  const { name, indexes } = groups.get(current)!;
  const picked: Song[] = indexes.slice(0, count).map(jb.songAt);
  return (
    <>
      <div className="facts">
        <Button icon={ChevronDown} aria-haspopup="menu"
          onClick={(e) => openMenu(e.currentTarget, {
            label: "Which songs",
            items: [...groups].filter(([id, g]) => id === "every" || g.indexes.length).map(([id, g]): Line => ({
              text: g.name, note: g.indexes.length.toLocaleString("en-US"), on: id === current,
              dot: g.dot === undefined ? undefined : jb.toneOf(g.dot), run: () => setGroup(id),
            })),
          })}>
          {name}
        </Button>
        <p>{many(indexes.length, "song")}</p>
      </div>
      <SongList key={current} label={name}
        rows={picked.map((song) => ({ key: `${song.index}`, song, note: song.catalog && !song.url ? `${song.artist}, no link yet` : undefined }))} />
      {indexes.length > count && (
        <div className="line-up after">
          <Button icon={ChevronDown} onClick={() => setMore({ group, count: count + LONG })}>Show more songs</Button>
          <p className="hint">{(indexes.length - count).toLocaleString("en-US")} more</p>
        </div>
      )}
      {current === "every" && jb.total > songs.length && (
        <p className="hint">Only the newest {songs.length.toLocaleString("en-US")} of {jb.total.toLocaleString("en-US")} songs are listed.</p>
      )}
    </>
  );
}
