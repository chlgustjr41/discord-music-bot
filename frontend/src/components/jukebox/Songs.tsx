import { useMemo, useState } from "react";
import { deleteDoc, doc } from "firebase/firestore";
import { ListPlus, Trash2 } from "lucide-react";
import { db } from "../../firebase";
import { many, pagesOf, shapeOf } from "../../lib/jukebox";
import { useSeen } from "../../hooks/useSuggestions";
import { PROBLEMS } from "../../lib/memberAccess";
import { playsText, searchSongs } from "../../lib/songMap";
import type { MusicHistoryEntry } from "../../types";
import { Menu, type MenuItem } from "./kit";
import { Members } from "./Members";
import type { Rack } from "./parts";
import { useJukebox, type Item } from "./session";
import { Few, Strips } from "./Strips";
import { useOnline } from "./useOnline";

interface Spot {
  rack: string;
  page: number;
  area: number;
}

/** Place 1: the songs. What to play next, what was played, and the search. */
export function Songs({ query, setQuery, phone, cols }: {
  query: string;
  setQuery: (query: string) => void;
  phone: boolean;
  cols: number;
}) {
  const jb = useJukebox();
  const q = query.trim();
  const link = /^https?:/i.test(q);
  const online = useOnline(query);
  const [spot, put] = useState<Spot>({ rack: "might", page: 0, area: 0 });
  const setSpot = (next: Partial<Spot>) => put((was) => ({ ...was, ...next }));
  const [choosing, setChoosing] = useState(false);

  // A new search starts at its first answer.
  const [asked, setAsked] = useState(q);
  if (asked !== q) {
    setAsked(q);
    put((was) => ({ ...was, rack: "", page: 0 }));
    setChoosing(false);
  }

  const { songs, likely, songAt, songOf, state } = jb;
  // What is already waiting is left out when the list is made, and then the
  // list holds still: a strip does not jump away while one is reading it.
  const might = useMemo<Item[]>(() => {
    const waiting = new Set([state.currentTrack?.url, ...(state.queue ?? []).map((t) => t.url)]);
    return likely
      .filter(({ index }) => !waiting.has(songs[index].track.url))
      .slice(0, 24)
      .map(({ index, because }) => ({ song: songAt(index), because: songAt(because) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [likely, songs]);

  // The areas of the map one after another, then the songs it has no place for yet.
  const inArea = (region: number) => songs.filter((s) => s.region === region && s.track.url).length;
  const areas = jb.areas.map((name, region) => ({ name, region, count: inArea(region) })).filter((a) => a.count);
  const rest = inArea(-1);
  if (rest) areas.push({ name: areas.length ? "Not on the map yet" : "Every song", region: -1, count: rest });
  const area = Math.min(spot.area, Math.max(0, areas.length - 1));
  const region = areas[area]?.region ?? -1;
  const all = useMemo<Item[]>(
    () =>
      songs
        .flatMap((s, i) => (s.region === region && s.track.url ? [i] : []))
        .sort((a, b) => (songs[a].track.artist ?? "").localeCompare(songs[b].track.artist ?? ""))
        .map((i) => ({ song: songAt(i) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [songs, region],
  );
  const hits = useMemo(() => searchSongs(songs, link ? "" : q), [songs, q, link]);

  const played = (rows: MusicHistoryEntry[], note: (h: MusicHistoryEntry) => string | undefined): Item[] =>
    rows.filter((h) => h.url).map((h) => ({ song: songOf(h), ref: h.id, note: note(h) }));
  const forget = (item: Item): MenuItem[] => [
    !!item.ref && {
      icon: Trash2, text: "Forget that we played it", apart: true,
      run: () => {
        deleteDoc(doc(db, "servers", jb.serverId, "musicHistory", item.ref!)).then(
          () => jb.say(`Forgot ${item.song.title}`),
          () => jb.say("That could not be removed. Check your connection and try again."),
        );
      },
    },
  ];
  const playable = (list: number[]) => list.filter((i) => songs[i].track.url);

  const last = areas.length - 1;
  const racks: Rack[] = q
    ? [
        ...(link ? [] : [{ id: "found", label: "Songs we have", items: playable(hits.matches).map((i) => ({ song: songAt(i) })) }]),
        ...(!link && hits.related.length
          ? [{
              id: "similar", label: "Similar",
              items: hits.related.filter(({ index }) => songs[index].track.url)
                .map(({ index, because }) => ({ song: songAt(index), because: songAt(because) })),
            }]
          : []),
        { id: "online", label: link ? "From your link" : "Online", items: online.results.map((r) => ({ song: songOf(r) })) },
      ]
    : [
        ...(might.length ? [{ id: "might", label: "You might like", items: might }] : []),
        { id: "top", label: "Most played", items: played(jb.top, (h) => playsText(h.playCount || 1)), extra: forget },
        {
          id: "recent", label: phone ? "Recent" : "Recently played", extra: forget,
          items: played(jb.recent, (h) => (h.requestedBy ? `Added by ${h.requestedBy}` : undefined)),
        },
        {
          id: "all", key: `all${region}`, label: "All songs", items: all,
          after: area < last && (
            <button type="button" className="btn nextarea" onClick={() => setSpot({ area: area + 1, page: 0 })}>
              Next, {areas[area + 1].name}
            </button>
          ),
        },
      ];
  // An empty answer of ours steps aside for the one online.
  const first = q && !link && !racks[0].items.length && !hits.related.length ? racks[racks.length - 1] : racks[0];
  const rack = racks.find((r) => r.id === spot.rack) ?? first;
  const count = rack.items.length;
  const pages = pagesOf(rack.id, count, cols);
  const page = Math.min(spot.page, pages - 1);
  const whole = rack.id === "all";
  // Which of the suggestions are in sight: those of this page, all on a phone.
  const shape = shapeOf(rack.id, count, cols);
  const per = phone || pages === 1 ? count : shape.cols * shape.rows;
  const seen = useSeen(
    rack.id === "might" ? rack.items.slice(page * per, (page + 1) * per).map(({ song }) => song.index) : [], jb.saw,
  );
  const few = !phone && !choosing && !whole && count <= 6;
  const toArea = (a: number, atEnd = false) =>
    setSpot({ rack: "all", area: a, page: atEnd ? pagesOf("all", areas[a].count, cols) - 1 : 0 });
  const searching = online.status === "searching";
  const fromList = online.playlistName;

  return (
    <div className="panel" ref={seen}>
      <div className="racks" role="group" aria-label="Which songs">
        {racks.map((r) => (
          <button type="button" className="rack" key={r.id} aria-pressed={r === rack}
            onClick={() => setSpot({ rack: r.id, page: 0 })}>
            {r.label}
            {q && <small>{r.id === "online" && searching ? "…" : r.items.length}</small>}
          </button>
        ))}
        {!whole && !phone && pages > 1 && <span className="push quietly pageno">Page {page + 1} of {pages}</span>}
        {rack.id === "online" && count > 1 && !choosing ? (
          <button type="button" className="btn push"
            onClick={() => jb.add(rack.items.map((x) => x.song), "end", fromList ? `${many(count, "song")} from ${fromList}` : undefined)}>
            <ListPlus aria-hidden="true" size={20} /> Add all {count}
          </button>
        ) : count > 1 && !choosing ? (
          <button type="button" className={"rack several" + (!phone && !whole && pages > 1 ? "" : " push")}
            aria-label="Choose several" title="Choose several" onClick={() => setChoosing(true)}>
            <ListPlus aria-hidden="true" size={phone ? 22 : 18} /> {!phone && <span>Choose several</span>}
          </button>
        ) : null}
      </div>
      {whole && areas.length > 0 && (
        <div className="areabar">
          <Menu label={`Area: ${areas[area].name}. Go to another area`} cls="btn" dot={jb.toneOf(region)} text={areas[area].name}
            items={areas.map((a, i) => ({
              dot: jb.toneOf(a.region), text: a.name, count: a.count, on: i === area, run: () => toArea(i),
            }))} />
          <span className="quietly">
            {many(count, "song")}{!phone && pages > 1 ? `, page ${page + 1} of ${pages}` : ""}
          </span>
        </div>
      )}
      {rack.id === "online" && fromList && count > 0 && (
        <p className="quietly" style={{ margin: "0 4px 8px" }}>From the playlist {fromList}</p>
      )}
      {few && count ? (
        <Few rack={rack} />
      ) : count ? (
        <Strips rack={rack} cols={cols} page={page} phone={phone} setPage={(p) => setSpot({ page: p })}
          edge={whole ? [area > 0, area < last] : undefined}
          onEdge={whole ? (dir) => toArea(area + dir, dir < 0) : undefined}
          choosing={choosing} setChoosing={setChoosing} />
      ) : (
        <div className="empty" style={{ padding: "20px 4px" }}>
          {rack.id === "online" && searching ? (
            <h3>{link ? "Reading the link" : "Looking online"}</h3>
          ) : rack.id === "online" && online.status === "timeout" ? (
            <>
              <h3>The search timed out</h3>
              <p>Make sure the bot is connected, then try again.</p>
            </>
          ) : rack.id === "online" && online.status === "failed" ? (
            <>
              <h3>The search could not be sent</h3>
              <p>Check your connection and try again.</p>
            </>
          ) : q ? (
            <>
              <h3>Nothing matches “{q.slice(0, 40)}”</h3>
              <p>
                {rack.id === "found" && !jb.access
                  ? "Sign in with Discord under All songs to search the songs the bot knows. Online shows what the web has."
                  : "Try fewer words, a mood such as calm, or paste a YouTube or SoundCloud link."}
              </p>
              <button type="button" className="btn" onClick={() => setQuery("")}>Clear the search</button>
            </>
          ) : whole || rack.id === "might" ? (
            <Members what="every song the bot knows">
              {() => (jb.problem ? <p role="status">{PROBLEMS[jb.problem]}</p> : jb.mapReady ? <h3>No songs yet</h3> : <h3>Loading the songs</h3>)}
            </Members>
          ) : !jb.playsReady ? (
            <h3>Loading what was played</h3>
          ) : (
            <>
              <h3>No songs played yet</h3>
              <p>Songs show up here once the room has played them.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
