import { useState } from "react";
import {
  ArrowUpToLine, Mic, Pencil, Plus, Replace, Sparkles, ThumbsDown, ThumbsUp, Trash2, X,
} from "lucide-react";
import { useRating } from "../../hooks/useRating";
import { many, queueKeys } from "../../lib/jukebox";
import { ratePlaylist } from "../../lib/memberAccess";
import type { AiPlaylist } from "../../types";
import {
  askedFor, deletePlaylist, isShort, savePlaylist, sizeOf, useMyRatings, type Listed,
} from "../jukebox/playlistData";
import { useJukebox } from "../jukebox/session";
import { useSide, type Side } from "./context";
import { Button, IconButton, Nothing, Picture } from "./kit";
import { RatingSignIn } from "./Members";
import { openMenu, type Choice, type Menu } from "./menus";
import { SongList, type Row } from "./SongList";
import { whose } from "./tools";
import { useVoice } from "./voice";
import { Who } from "./Who";

/** The AI's own name on what it made, and whoever asked it. */
const makerOf = (list: Listed) => (list.ai ?? list.saved).createdBy;

const GONE = "That playlist is gone";
const liveOf = (side: Side, id: string) => side.liveLists().find((l) => l.id === id);

/** Everything one can do with a playlist. */
function choicesOf(side: Side, list: Listed, gone: () => void): Record<"add" | "next" | "replace" | "edit" | "how" | "remove", Choice> {
  const { name, ai } = list;
  const none = !list.tracks.length;
  const jb = side.live;
  /** With its songs as they are now: a menu may have been open for a while. */
  const using = (run: (tracks: Listed["tracks"]) => void) => () => {
    const now = liveOf(side, list.id);
    if (now) run(now.tracks);
    else jb().say(GONE);
  };
  return {
    add: { icon: Plus, text: "Add all to the queue", off: none, run: using((tracks) => jb().addTracks(tracks, "end", name)) },
    next: { icon: ArrowUpToLine, text: "Play all next", off: none, run: using((tracks) => jb().addTracks(tracks, "next", name)) },
    replace: { icon: Replace, text: "Replace the queue with it", off: none, run: using((tracks) => jb().replace(tracks, name)) },
    edit: {
      icon: Pencil, text: ai ? "Edit as your own copy" : "Edit",
      run: using((tracks) =>
        jb().edit({ name: ai ? undefined : name, title: name, tracks: tracks.map((t) => ({ requestedBy: jb().me, ...t })) })),
    },
    how: { icon: Sparkles, text: "How it was made", run: () => side.how(list.id) },
    remove: { icon: Trash2, kind: "danger", text: "Delete the playlist", run: gone },
  };
}

function remove(side: Side, { id }: Listed) {
  const { serverId, say } = side.live();
  // Its Undo brings back what it held at the end.
  const list = liveOf(side, id);
  if (!list) return say(GONE);
  deletePlaylist(serverId, list).then(
    (undo) => say(`Deleted ${list.name}`, undo),
    () => say("The playlist could not be deleted. Check your connection and try again."),
  );
}

/** All playlists: those that people made, and those that the AI made. */
export function Playlists() {
  const jb = useJukebox();
  const { lists, listsLoaded, listsFailed } = useSide();
  const voice = useVoice();
  const shelf = (which: Listed[]) => (
    <ul className="cards">{which.map((l) => <Card key={l.id} list={l} />)}</ul>
  );
  const ours = lists.filter((l) => l.saved);
  const made = lists.filter((l) => l.ai);
  return (
    <>
      {listsFailed && (
        <div className="tell" role="alert"><p>The playlists could not be loaded. Check your connection and reload the page.</p></div>
      )}
      <section className="shelf-of">
        <header>
          <h2>Our playlists</h2>
          <Button icon={Plus} onClick={() => jb.edit({ title: "", tracks: [] })}>New playlist</Button>
        </header>
        {ours.length ? shelf(ours)
          : <p className="hint">{listsLoaded ? "None yet. Start one, or save the queue as a playlist." : !listsFailed && "Loading the playlists…"}</p>}
      </section>
      <section className="shelf-of made">
        <header>
          <h2><Sparkles aria-hidden="true" size={28} />Made by AI</h2>
          {voice && <Button icon={Mic} disabled={voice.off || voice.phase !== "idle"} onClick={voice.talk}>Ask for a playlist</Button>}
        </header>
        {made.length ? shelf(made) : listsLoaded && (
          <p className="hint">
            {voice ? "None yet. Press AI Listen and say “create a playlist of upbeat songs for cooking”."
              : "None yet. Ask the bot in Discord to make one."}
          </p>
        )}
      </section>
    </>
  );
}

function Card({ list }: { list: Listed }) {
  const jb = useJukebox();
  const side = useSide();
  const { name, tracks, ai } = list;
  const asked = ai && askedFor(ai);
  const menu = (): Menu => {
    // An AI playlist cannot be brought back: its page asks before it goes.
    const { add, next, replace, edit, how, remove: del } = choicesOf(side, list, () =>
      ai ? side.go(`list:${list.id}`) : remove(side, list));
    return {
      label: `Choices for ${name}`,
      head: { song: tracks[0], title: name, note: many(tracks.length, "song") },
      items: [add, next, replace, "-", edit, ai && how, !ai && del],
    };
  };
  return (
    <li className="card" onContextMenu={(e) => openMenu(e, menu())}>
      <button type="button" className="open" onClick={() => side.go(`list:${list.id}`)}>
        <span className="four">
          {(tracks.length < 4 ? [tracks[0] ?? { url: "" }] : tracks.slice(0, 4)).map((t, i) => <Picture key={i} song={t} />)}
        </span>
        <b>{name}</b>
        <span>{asked || `${many(tracks.length, "song")}, by ${whose(makerOf(list), jb.me)}`}</span>
      </button>
      <IconButton icon={Plus} size={30} tip="Add all to the queue" aria-label={`Add all of ${name} to the queue`}
        disabled={!tracks.length} onClick={() => jb.addTracks(tracks, "end", name)} />
    </li>
  );
}

/** One playlist: what can be done with it, and its songs. */
export function Playlist({ id }: { id: string }) {
  const jb = useJukebox();
  const side = useSide();
  const list = side.lists.find((l) => l.id === id);
  const [sure, setSure] = useState(false);
  if (!list) {
    if (!side.listsLoaded) return <p className="hint big" role="status">Loading the playlist…</p>;
    return <Nothing title="This playlist is gone"><p>Someone deleted it, or it has another name now.</p></Nothing>;
  }
  const { name, tracks, ai } = list;
  const gone = () => {
    side.go("playlists");
    remove(side, list);
  };
  const { add, next, replace, edit, how } = choicesOf(side, list, gone);
  const by = makerOf(list);
  const asked = ai && askedFor(ai);

  /** Takes one row out; its Undo puts it back where it was. Both change the
   *  list as it is then, so that what others did to it stays. */
  const takeOut = async (row: Row) => {
    const say = (text: string, undo?: () => Promise<void>) => side.live().say(text, undo);
    const save = (songs: Listed["tracks"]) => savePlaylist(jb.serverId, { was: name, name, tracks: songs, by: jb.me });
    const before = liveOf(side, id)?.tracks;
    if (!before) return say(GONE);
    const i = queueKeys(before).indexOf(row.key);
    if (i < 0) return say(`${row.song.title} is not in ${name} any more`);
    const wrong = await save(before.filter((_, at) => at !== i));
    say(wrong || `Removed ${row.song.title} from ${name}`, wrong ? undefined : async () => {
      const now = liveOf(side, id)?.tracks;
      const failed = now ? await save([...now.slice(0, i), before[i], ...now.slice(i)]) : GONE;
      if (failed) say(failed);
    });
  };
  const keys = queueKeys(tracks);
  const rows = tracks.map((t, i): Row => ({ key: keys[i], song: jb.songOf(t) }));
  return (
    <>
      <p className="facts-line">
        {sizeOf(list)}
        {ai ? <>. Made by AI{asked && ` from ${asked}`}{by && by !== "AI" && <>, asked by <Who name={by} /></>}</>
          : <>, made by <Who name={by} /></>}
      </p>
      {ai && isShort(ai) && <p className="facts-line">It came out short. {ai.shortfall}</p>}
      <div className="line-up">
        <Button kind="strong" icon={Plus} disabled={add.off} onClick={add.run}>Add all to the queue</Button>
        <Button icon={ArrowUpToLine} disabled={next.off} onClick={next.run}>Play next</Button>
        <span className="gap" />
        <IconButton icon={Replace} tip={replace.text} disabled={replace.off} onClick={replace.run} />
        <IconButton icon={Pencil} tip={edit.text} onClick={edit.run} />
        {ai && <IconButton icon={Sparkles} tip={how.text} onClick={how.run} />}
        <IconButton icon={Trash2} kind="danger" tip="Delete the playlist" onClick={() => (ai ? setSure(true) : gone())} />
      </div>
      {sure && (
        <div className="tell" role="alert">
          <p><b>Delete it for everyone?</b> It cannot be brought back. To keep its songs, edit it as your own copy first.</p>
          <Button kind="danger" onClick={gone}>Delete</Button>
          <Button autoFocus onClick={() => setSure(false)}>Keep it</Button>
        </div>
      )}
      {ai && jb.membersUrl && <Fits ai={ai} url={jb.membersUrl} />}
      {rows.length ? (
        <SongList rows={rows} label={name}
          extra={ai ? undefined : (row) => [{ icon: X, kind: "danger", text: "Remove from this playlist", run: () => void takeOut(row) }]} />
      ) : <Nothing title="No songs in here" />}
    </>
  );
}

/** Whether the playlist is what was asked for. It is not about its songs,
 *  which have their own answers. */
function Fits({ ai, url }: { ai: AiPlaylist; url: string }) {
  const { serverId, access } = useJukebox();
  const ratings = useMyRatings(access);
  const rating = useRating(url, serverId);
  const mine = ratings.of(ai.ratingKey);
  const give = (wanted: 1 | -1) =>
    rating.press(async (who) => {
      const said = await ratePlaylist(who, ai.name, mine === wanted ? 0 : wanted);
      if (said.playlist) ratings.keep(who.token, said.playlist.key, said.playlist.value);
      return said.text;
    });
  const answer = (wanted: 1 | -1, icon: typeof ThumbsUp, tip: string, count = 0) => (
    <>
      <IconButton icon={icon} tip={tip} on={mine === wanted} aria-pressed={mine === wanted} onClick={() => give(wanted)} />
      {count > 0 && <small>{count}</small>}
    </>
  );
  return (
    <div className="ask-fit" role="group" aria-label="Does it match what was asked for?">
      <span>Does it match what was asked for?</span>
      {answer(1, ThumbsUp, "Yes, it matches", ai.rating?.up)}
      {answer(-1, ThumbsDown, "No, it does not", ai.rating?.down)}
      <em role="status">{rating.message}</em>
      <RatingSignIn rating={rating} />
    </div>
  );
}
