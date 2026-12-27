import { useState, type ReactNode } from "react";
import { Ellipsis, FolderPlus, Plus, SquareCheck, Trash2 } from "lucide-react";
import { long, many } from "../../lib/jukebox";
import { useJukebox } from "../jukebox/session";
import { useSide } from "./context";
import { Button, IconButton, Nothing } from "./kit";
import { openMenu } from "./menus";
import { SongList } from "./SongList";
import { isTouch } from "./tools";

const FEW = 6;

/** Up next: the songs that wait, in the order they play. `brief` for the one in
 *  the player; there, a song that somebody holds over it has a `gap` in it. */
export function Queue({ brief, gap }: {
  brief?: boolean;
  gap?: { at: number; out: number; show: ReactNode } | null;
}) {
  const jb = useJukebox();
  const { live, go } = useSide();
  const queue = jb.state.queue ?? [];
  const pick = useState<Set<string> | null>(null);
  const count = many(queue.length, "song");

  if (!queue.length && !gap) {
    const some = jb.likely.map(({ index }) => jb.songAt(index))
      .filter((s) => s.url !== jb.state.currentTrack?.url).slice(0, FEW);
    return (
      <Nothing title="No songs are waiting">
        <p>Everyone here can add songs.</p>
        <div className="line-up">
          <Button icon={Plus} kind="strong" onClick={() => go("add")}>Add songs</Button>
          {some.length > 0 && (
            <Button onClick={() => jb.add(some, "end", `${many(some.length, "song")} you might like`)}>
              Add {many(some.length, "song")} you might like
            </Button>
          )}
        </div>
      </Nothing>
    );
  }
  const seconds = queue.reduce((sum, t) => sum + (t.duration || 0), 0);
  return (
    <>
      <div className="facts">
        <p><b>{count}</b>{seconds > 0 && `, ${long(seconds)}`}</p>
        {!brief && (
          <p className="hint">
            {isTouch()
              ? "Hold a song to move it, play it or see more."
              : "Drag a song to move it, or onto the record to play it. Right-click it for more."}
          </p>
        )}
        <IconButton icon={Ellipsis} tip="More for the queue"
          onClick={(e) => openMenu(e.currentTarget, {
            label: "More for the queue",
            items: [
              { icon: SquareCheck, text: "Choose several", run: () => pick[1](new Set()) },
              {
                icon: FolderPlus, text: "Save as a playlist",
                run: () => live().edit({ title: "", tracks: live().state.queue ?? [] }),
              },
              "-",
              { icon: Trash2, kind: "danger", text: `Remove all ${count}`, run: () => live().clear() },
            ],
          })} />
      </div>
      <SongList queue pick={pick} label="Songs up next" gap={gap}
        rows={queue.map((t, i) => ({ key: jb.keys[i], song: jb.songOf(t), by: t.requestedBy })).filter((_, i) => i !== gap?.out)} />
    </>
  );
}
