import { useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowDownToLine, ArrowUpToLine, Check, FolderPlus, Library, Play, Plus, SquareCheck, X,
} from "lucide-react";
import { many, moved, time } from "../../lib/jukebox";
import { useJukebox, type Song } from "../jukebox/session";
import { launch, type Taken } from "./carry";
import { useSide } from "./context";
import { Flag } from "./Flag";
import { Button, IconButton, Mark, Picture } from "./kit";
import { rowNow, share, unshare, watchGuests } from "./live";
import { openMenu, type Line, type Menu } from "./menus";
import { hue } from "./names";
import { refuse } from "./pointers";
import { aboutSong, playlistChoice, songMenu } from "./songMenus";
import { cx, leave, whose } from "./tools";
import { GAP, useRows } from "./useRows";
import { Who } from "./Who";

export interface Row {
  key: string;
  song: Song;
  /** Said under the title in place of the artist. */
  note?: string;
  /** Who added it, in the queue. */
  by?: string;
  /** What stands for it where it came from (a history row's id). */
  ref?: string;
}

export const Ours = () => (
  <span className="ours" data-tip="This server already has this song">
    <Library aria-hidden="true" size={18} /><em>Already here</em>
  </span>
);

const rowsIn = (list: HTMLOListElement | null) => [...(list?.querySelectorAll<HTMLElement>(":scope > [data-key]") ?? [])];

const nobody = () => null;

/**
 * Songs in a list. Every list in the dashboard is made of these rows: two
 * buttons at the end, and a right-click (or a held finger) for the rest.
 * The rows of the queue can be dragged to another place; any row can be
 * dragged onto the record player.
 */
export function SongList({ rows, queue, extra, pick, label, mark, gap }: {
  rows: Row[];
  queue?: boolean;
  /** More at the end of a row's menu. */
  extra?: (row: Row) => Line[];
  /** The chosen rows, when something outside of the list can begin choosing. */
  pick?: [Set<string> | null, (chosen: Set<string> | null) => void];
  label: string;
  /** Shows which songs this server already has. */
  mark?: boolean;
  /** A place held open for a song that somebody holds over the list. */
  gap?: { at: number; show: ReactNode } | null;
}) {
  const jb = useJukebox();
  const side = useSide();
  const { live, now, playSong, playKey } = side;
  const { me } = jb;
  const can = jb.connected && !jb.resetting;
  const [at, setAt] = useState(0);
  const own = useState<Set<string> | null>(null);
  const [chosen, setChosen] = pick ?? own;
  const picking = !!chosen;
  const last = rows.length - 1;
  const byKey = (key: string) => rows.find((r) => r.key === key);
  const isNow = (song: Song) => !queue && !!song.url && now?.song.url === song.url;
  const takenOf = (row: Row): Taken => {
    const playing = isNow(row.song);
    const { key, song } = row;
    return {
      song, can: can && !playing && !!song.url, play: () => (queue ? playKey(key) : playSong(song)),
      key: queue ? key : undefined, place: queue ? rows.indexOf(row) : -1, keeps: !!song.url,
      store: (to, before) => (queue ? moveTo(key, to, before) : live().add(song, { to, before })),
      why: playing ? "It is playing already" : !song.url ? "There is no link to this song yet" : "The bot is away",
    };
  };
  const start = (row: Row) => launch(takenOf(row), elementOf(row.key)?.querySelector(".pic"));

  // A row that somebody else holds is seen where they have it.
  const guest = useSyncExternalStore(watchGuests, queue ? rowNow : nobody);
  const theirs = guest && {
    id: guest.id, sorts: guest.signal.zone === "list", to: guest.signal.to,
    // The queue may have changed since, or have it in its new place already.
    row: rows[guest.signal.from]?.song.url === guest.signal.song.url ? rows[guest.signal.from] : rows.find((r) => r.song.url === guest.signal.song.url),
  };
  const shown = theirs?.row && theirs.sorts ? moved(rows, rows.indexOf(theirs.row), theirs.to) : rows;

  const moveTo = (key: string, to: number, before: string | undefined) => {
    const session = live();
    const others = session.keys.filter((k) => k !== key);
    const place = before === undefined ? others.length : others.indexOf(before);
    // Its neighbour left the queue as well: then the place it had will do.
    session.move(session.keys.indexOf(key), place < 0 ? Math.min(to, others.length) : place);
  };
  const { list, down } = useRows({
    move: queue && !picking ? moveTo : undefined,
    onHold: (key, spot) => {
      const row = byKey(key);
      if (row) openMenu(spot, menuOf(row));
    },
    disc: (key) => {
      const row = byKey(key);
      return row && takenOf(row);
    },
    taken: (row) => {
      const theirs = rowNow();
      if (!theirs || theirs.signal.done) return false;
      refuse(row, theirs.id);
      return true;
    },
    tell: (key, to, done) => {
      const row = byKey(key);
      if (!queue || !row || to === null) return unshare();
      const { title, artist, url, thumbnail } = row.song;
      share({ kind: "disc", zone: "list", to, from: rows.indexOf(row), x: 0, y: 0, song: { title, artist, url, thumbnail } }, done);
    },
  });

  const walk = (i: number) => {
    const all = rowsIn(list.current);
    all[Math.max(0, Math.min(all.length - 1, i))]?.focus();
  };
  /** Once the list has been drawn anew. */
  const walkSoon = (i: number) => setTimeout(() => walk(i), 60);
  const elementOf = (key: string) => rowsIn(list.current).find((el) => el.dataset.key === key);
  const remove = (key: string) => void leave(elementOf(key), () => live().remove([key]));
  const flip = (key: string) => {
    const next = new Set(chosen);
    if (!next.delete(key)) next.add(key);
    setChosen(next);
  };

  const menuOf = (row: Row): Menu => {
    const { song, key } = row;
    const i = rows.indexOf(row);
    const several: Line = { icon: SquareCheck, text: "Choose several", run: () => setChosen(new Set([key])) };
    if (!queue) return songMenu(side, jb, song, [several, ...(extra?.(row) ?? [])]);
    return {
      label: `Choices for ${song.title}`,
      head: { song, title: song.title, note: `Added by ${whose(row.by, me)}` },
      items: [
        { icon: Play, text: "Play now", off: !can, run: () => start(row) },
        { icon: ArrowUpToLine, text: "Play next", off: i === 0, run: () => live().playNext(key) },
        { icon: ArrowDownToLine, text: "Move to the end", off: i === last, run: () => live().playLast(key) },
        "-", ...aboutSong(side, song), "-", several,
        { icon: X, text: "Remove", kind: "danger", run: () => remove(key) },
      ],
    };
  };

  const keys = (e: KeyboardEvent<HTMLLIElement>, row: Row, i: number) => {
    if (e.target !== e.currentTarget) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && e.altKey && queue && !picking) {
      const from = rows.indexOf(row);
      jb.move(from, from + step);
      walkSoon(Math.max(0, Math.min(last, i + step)));
    } else if (step) walk(i + step);
    else if (e.key === "Home") walk(0);
    else if (e.key === "End") walk(last);
    else if (e.key === "Enter" || e.key === " ") {
      if (picking) flip(row.key);
      else if (queue) {
        if (can) start(row);
      } else if (!side.queued(row.song)) jb.add(row.song);
    } else if (e.key === "Delete" && queue && !picking) {
      jb.remove([row.key]);
      walkSoon(i);
    } else if (e.key === "Escape" && picking) setChosen(null);
    else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) openMenu(e.currentTarget, menuOf(row));
    else return;
    e.preventDefault();
  };

  // What left the list meanwhile is not chosen any more.
  const those = picking ? rows.filter((r) => chosen.has(r.key)) : [];
  const none = !those.length;
  const done = (run: () => void) => () => {
    run();
    setChosen(null);
  };
  const songs = those.map((r) => r.song);
  const open = gap && <li key={GAP} data-key={GAP} className="song gap-row" aria-hidden="true">{gap.show}</li>;
  return (
    <>
      {picking && (
        <div className="picking" role="group" aria-label="Chosen songs">
          <b role="status">{many(those.length, "song")} chosen</b>
          {those.length < rows.length && (
            <Button kind="quiet" onClick={() => setChosen(new Set(rows.map((r) => r.key)))}>Choose all</Button>
          )}
          <span className="gap" />
          {queue ? (
            <Button icon={ArrowUpToLine} disabled={none} onClick={done(() => jb.playNext(those.map((r) => r.key)))}>Play next</Button>
          ) : (
            <>
              <Button icon={Plus} disabled={none} onClick={done(() => jb.add(songs))}>Add to queue</Button>
              <IconButton icon={ArrowUpToLine} tip="Play these next" disabled={none} onClick={done(() => jb.add(songs, "next"))} />
            </>
          )}
          <IconButton icon={FolderPlus} tip="Add these to a playlist" disabled={none}
            onClick={(e) => {
              const { text, items } = playlistChoice(side, songs);
              openMenu(e.currentTarget, {
                label: text,
                items: items?.map((x): Line => (x && x !== "-" ? { ...x, run: done(() => x.run?.()) } : x)),
              });
            }} />
          {queue && (
            <IconButton icon={X} kind="danger" tip="Remove these" disabled={none}
              onClick={done(() => jb.remove(those.map((r) => r.key)))} />
          )}
          <Button kind="strong" onClick={() => setChosen(null)}>Done</Button>
        </div>
      )}
      <ol className={cx("songs", queue && "queue", picking && "choosing")} ref={list} aria-label={label}>
        {shown.map((row, i) => {
          const { key, song, note, by } = row;
          const held = theirs?.row === row ? theirs : null;
          const waits = !queue && side.queued(song);
          const have = !!mark && side.known(song);
          const on = picking && chosen.has(key);
          const tab = i === Math.min(at, last) ? 0 : -1;
          const more = queue ? `, added by ${whose(by, me)}` : waits ? ", in the queue" : have ? ", already here" : "";
          const line = (
            <li key={key} data-key={key} className={cx("song", on && "picked", held && "theirs hued", held && !held.sorts && "away")}
              data-by={held?.id} style={held ? hue(held.id) : undefined} tabIndex={tab}
              aria-label={`${picking ? (on ? "Chosen: " : "Not chosen: ") : ""}${song.title}${song.artist && `, ${song.artist}`}${more}`}
              onFocus={() => setAt(i)} onKeyDown={(e) => keys(e, row, i)} onPointerDown={picking ? undefined : down}
              onClick={picking ? () => flip(key) : undefined}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                // A finger's long press opens it by itself, when it lets go.
                if ((e.nativeEvent as PointerEvent).pointerType !== "touch" && !picking) openMenu(e, menuOf(row));
              }}>
              {picking && (
                <span className={cx("tick", on && "on")} aria-hidden="true">{on && <Check size={24} />}</span>
              )}
              <Picture song={song} />
              <div className="name">
                <b>{song.title}</b>
                <span className="sub"><span>{note ?? song.artist}</span>{have && <Ours />}</span>
              </div>
              {queue && <span className="by">Added by <Who name={by} /></span>}
              <span className="time">{song.duration ? time(song.duration) : ""}</span>
              {!picking && (
                <div className="acts">
                  <IconButton icon={Play} tip="Play now" tabIndex={tab} aria-label={`Play ${song.title} now`}
                    disabled={!can || !song.url || isNow(song)} onClick={() => start(row)} />
                  {queue ? (
                    <IconButton icon={X} tip="Remove" tabIndex={tab} aria-label={`Remove ${song.title}`} onClick={() => remove(key)} />
                  ) : <AddOne song={song} tab={tab} />}
                </div>
              )}
              {held && <Flag id={held.id} />}
            </li>
          );
          // Side by side in one list, so that each stays the same element wherever the gap goes.
          return gap?.at === i ? [open, line] : [line];
        }).concat(gap && gap.at >= rows.length ? [[open]] : []).flat()}
      </ol>
    </>
  );
}

/** The plus of one song, or that it is in the queue already. */
export function AddOne({ song, tab }: { song: Song; tab?: number }): ReactNode {
  const jb = useJukebox();
  const { queued } = useSide();
  if (queued(song)) return <Mark icon={Check} tip="In the queue" />;
  return (
    <IconButton icon={Plus} size={30} tip="Add to the queue" tabIndex={tab} aria-label={`Add ${song.title} to the queue`}
      disabled={!song.url} onClick={() => jb.add(song)} />
  );
}
