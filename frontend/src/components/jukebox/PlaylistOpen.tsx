import { useState } from "react";
import {
  ArrowUpToLine, Check, ChevronLeft, Pencil, Replace, Sparkles, ThumbsDown, ThumbsUp, Trash2,
} from "lucide-react";
import { useRating } from "../../hooks/useRating";
import { cap, pagesOf } from "../../lib/jukebox";
import { ratePlaylist } from "../../lib/memberAccess";
import type { AiPlaylist } from "../../types";
import { Dialog, Menu } from "./kit";
import { RatingNote } from "./Members";
import type { Rack } from "./parts";
import { askedFor, deletePlaylist, isShort, madeBy, sizeOf, type Listed, type MyRatings } from "./playlistData";
import { PlaylistHow } from "./PlaylistHow";
import { useJukebox } from "./session";
import { Few, Strips } from "./Strips";

/** One playlist: its songs on title strips, and all one can do with it. */
export function PlaylistOpen({ list, ratings, back, phone, cols }: {
  list: Listed;
  ratings: MyRatings;
  back: () => void;
  phone: boolean;
  cols: number;
}) {
  const jb = useJukebox();
  const [page, setPage] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const [how, setHow] = useState(false);
  const [sure, setSure] = useState(false);
  const { name, tracks, ai } = list;
  const rack: Rack = { id: "list", key: list.id, label: name, items: tracks.map((t) => ({ song: jb.songOf(t) })) };
  const pages = pagesOf(rack.id, tracks.length, cols);
  // The wide strips are told apart by their link; a song that is in twice needs places.
  const few = !phone && !choosing && tracks.length <= 6 && new Set(tracks.map((t) => t.url)).size === tracks.length;

  const gone = () => {
    setSure(false);
    back();
    deletePlaylist(jb.serverId, list).then(
      (undo) => jb.say(`Deleted ${name}`, undo),
      () => jb.say("The playlist could not be deleted. Check your connection and try again."),
    );
  };

  return (
    <div className="panel">
      <div className="opened">
        <button type="button" className="ico" aria-label="Back to all playlists" title="Back to all playlists" onClick={back}>
          <ChevronLeft aria-hidden="true" size={20} />
        </button>
        <div>
          <h2 className="cut" title={name}>{name}</h2>
          <p className="who">{cap(madeBy(list, jb.me))}. {sizeOf(list)}{!phone && pages > 1 ? `. Page ${page + 1} of ${pages}` : ""}</p>
        </div>
        <button type="button" className="btn main" disabled={!tracks.length} onClick={() => jb.addTracks(tracks, "end", name)}>
          Add all to queue
        </button>
        {ai && cols > 2 && <button type="button" className="btn" onClick={() => setHow(true)}>How it was made</button>}
        <Menu label={`More for ${name}`} items={[
          { icon: ArrowUpToLine, text: "Play all next", off: !tracks.length, run: () => jb.addTracks(tracks, "next", name) },
          { icon: Check, text: "Choose several songs", off: !tracks.length, run: () => setChoosing(true) },
          {
            icon: Pencil, text: ai ? "Edit as your own copy" : "Edit",
            run: () => jb.edit({
              name: ai ? undefined : name, title: name,
              tracks: tracks.map((t) => ({ requestedBy: jb.me, ...t })),
            }),
          },
          !!ai && (phone || cols < 3) && { icon: Sparkles, text: "How it was made", run: () => setHow(true) },
          "-",
          { icon: Replace, text: "Replace the queue with this", apart: true, off: !tracks.length, run: () => jb.replace(tracks, name) },
          // Only the bot can write an AI playlist, so its delete has no Undo: it asks first.
          { icon: Trash2, text: "Delete playlist", apart: true, run: () => (ai ? setSure(true) : gone()) },
        ]} />
      </div>
      {ai && <Answer ai={ai} ratings={ratings} />}
      {!tracks.length ? (
        <div className="empty" style={{ padding: "20px 4px" }}>
          <h3>No songs in here</h3>
        </div>
      ) : few ? (
        <Few rack={rack} />
      ) : (
        <Strips rack={rack} cols={cols} page={Math.min(page, pages - 1)} setPage={setPage} phone={phone}
          choosing={choosing} setChoosing={setChoosing} />
      )}
      {ai && <PlaylistHow playlist={ai} open={how} close={() => setHow(false)} />}
      <Dialog open={sure} onClose={() => setSure(false)} className="box" label="Delete this playlist?">
        <div className="boxin">
          <h2>Delete {name}?</h2>
          <p>It goes for everyone, and it cannot be brought back. To keep its songs, edit it as your own copy first.</p>
          <footer>
            <button type="button" className="btn" autoFocus onClick={() => setSure(false)}>Keep it</button>
            <button type="button" className="btn end" onClick={gone}>Delete playlist</button>
          </footer>
        </div>
      </Dialog>
    </div>
  );
}

/**
 * What was asked for, and whether this is it. The rating is of the playlist
 * as an answer to its request, not of its songs, which have their own.
 */
function Answer({ ai, ratings }: { ai: AiPlaylist; ratings: MyRatings }) {
  const jb = useJukebox();
  const rating = useRating(jb.membersUrl ?? "", jb.serverId);
  const mine = ratings.of(ai.ratingKey);
  const asked = askedFor(ai);
  const give = (wanted: 1 | -1) =>
    rating.press(async (access) => {
      const said = await ratePlaylist(access, ai.name, mine === wanted ? 0 : wanted);
      if (said.playlist) ratings.keep(access.token, said.playlist.key, said.playlist.value);
      return said.text;
    });
  const button = (wanted: 1 | -1, Icon: typeof ThumbsUp, label: string, count = 0) => (
    <button type="button" className={"btn" + (mine === wanted ? " on" : "")} aria-pressed={mine === wanted}
      aria-label={`${label}${count ? `, ${count} said so` : ""}`} title={label} onClick={() => give(wanted)}>
      <Icon aria-hidden="true" size={18} />{count > 0 && count}
    </button>
  );
  return (
    <div className="pl-answer">
      <div className="pl-asked">
        {asked && <p title={asked}>Asked for {asked}</p>}
        {jb.membersUrl && (
          <div role="group" aria-label={`Does ${ai.name} match what was asked for?`}>
            <span aria-hidden="true">Matches the request?</span>
            {button(1, ThumbsUp, "Matches the request", ai.rating?.up)}
            {button(-1, ThumbsDown, "Misses the request", ai.rating?.down)}
          </div>
        )}
      </div>
      {isShort(ai) && <p>Came out short. {ai.shortfall}</p>}
      {(rating.needsSignIn || rating.message) && <RatingNote rating={rating} />}
    </div>
  );
}
