import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowUpToLine, Check, GripVertical, History, ListPlus, Map as MapIcon, Play, Plus, Shuffle, Trash2, X,
} from "lucide-react";
import { clock, isLong, long, many, startsIn } from "../../lib/jukebox";
import type { Track } from "../../types";
import { drop, still } from "./feel";
import { Menu } from "./kit";
import { colourOf, toneClass } from "./parts";
import { millisOf, useJukebox, useNow, whoOf } from "./session";

/** It has its own place in the layout, so it never lies over a control. */
export function Toast() {
  const { toast, hideToast } = useJukebox();
  return (
    <div role="status" aria-live="polite" style={{ flex: "none" }}>
      {toast && (
        <div className="toast" key={toast.key}>
          <span>{toast.text}</span>
          {toast.undo && <button type="button" className="btn" onClick={toast.undo}>Undo</button>}
          <button type="button" className="ico" aria-label="Dismiss" title="Dismiss" onClick={hideToast}>
            <X aria-hidden="true" size={20} />
          </button>
        </div>
      )}
    </div>
  );
}

/** The last song, on one line above the queue. Press it to hear it again. */
export function Before() {
  const jb = useJukebox();
  const playing = jb.state.currentTrack?.url;
  const last = jb.recent.filter((h) => h.url && h.url !== playing).slice(0, 2).reverse();
  if (!last.length) return null;
  return (
    <section className="before" aria-label="Just played">
      <ul>
        {last.map((h) => {
          const at = millisOf(h.addedAt);
          return (
            <li key={h.id}>
              <button type="button" aria-label={`Add ${h.title} by ${h.artist} again`} title="Add it again"
                onClick={(e) => {
                  const song = jb.songOf(h);
                  drop(e.currentTarget, colourOf(song));
                  jb.add(song);
                }}>
                <span className="when">Played{at ? ` ${clock(at).replace(/ ?[AP]M/i, "")}` : ""}</span>
                <span className="cut"><b>{h.title}</b> {h.artist}</span>
                <Plus aria-hidden="true" size={18} />
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="ico" aria-label="See everything that happened"
        title="See everything that happened" onClick={() => jb.go("room", { tab: "happened" })}>
        <History aria-hidden="true" size={19} />
      </button>
    </section>
  );
}

interface RowProps {
  id: string;
  i: number;
  track: Track;
  start: string;
  tabbable: boolean;
  fresh: boolean;
  picking: boolean;
  picked: boolean;
  onFlip: () => void;
  onFocus: () => void;
  onKeys: (e: KeyboardEvent<HTMLLIElement>) => void;
  onRemoved: (byKeyboard: boolean) => void;
}

function Row({ id, i, track, start, tabbable, fresh, picking, picked, onFlip, onFocus, onKeys, onRemoved }: RowProps) {
  const jb = useJukebox();
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } = useSortable({ id });
  const song = jb.songOf(track);
  const by = whoOf(track.requestedBy, jb.me);
  return (
    <li ref={setNodeRef}
      className={"row cell" + (fresh ? " fresh" : "") + (picked ? " picked" : "") + (picking ? " picking" : "") + (isDragging ? " dragging" : "")}
      style={{ transform: CSS.Transform.toString(transform && { ...transform, x: 0 }), transition }}
      data-row role="row" tabIndex={tabbable ? 0 : -1} aria-selected={picking ? picked : undefined}
      aria-label={`${track.title}, ${track.artist}, added by ${by}${start ? `, starts ${start}` : ""}`}
      onFocus={onFocus} onKeyDown={onKeys} onClick={picking ? onFlip : undefined}>
      <div className={`strip ${toneClass(song)}`} role="gridcell">
        <span className="when" title={start ? `Starts at ${start}` : `Number ${i + 1} in the queue`}>
          {picking ? (
            <input type="checkbox" className="checkbox" tabIndex={-1} checked={picked}
              aria-label={`Choose ${track.title}`} onClick={(e) => e.stopPropagation()} onChange={onFlip} />
          ) : start || i + 1}
        </span>
        <span className="words">
          <span className={"song cut" + (isLong(track.title) ? " long" : "")} title={track.title}>{track.title}</span>
          <span className="artist"><span className="cut">{track.artist}</span></span>
        </span>
        <span className="by">{by}</span>
      </div>
      {!picking && (
        <>
          <button type="button" className="grip" ref={setActivatorNodeRef} tabIndex={-1}
            aria-label={`Move ${track.title}. Drag, or hold Alt and press the up or down arrow key.`}
            title="Drag to move" style={{ touchAction: "none", cursor: "grab" }} {...listeners}>
            <GripVertical aria-hidden="true" size={20} />
          </button>
          <span className="tools paper" role="gridcell" style={{ color: "var(--on)" }}>
            <button type="button" className="ico" tabIndex={-1} aria-label={`Remove ${track.title}`} title="Remove"
              onClick={(e) => {
                jb.remove([id]);
                onRemoved(!e.detail);
              }}>
              <X aria-hidden="true" size={20} />
            </button>
            <Menu label={`More for ${track.title}`} tabIndex={-1} items={[
              { icon: Play, text: "Play now", run: () => jb.playNow(id), off: !jb.connected },
              { icon: ArrowUpToLine, text: "Play next", run: () => jb.playNext(id), off: i === 0 },
              song.index >= 0 && { icon: MapIcon, text: "Show on the map", run: () => jb.go("map", { song }) },
            ]} />
          </span>
        </>
      )}
    </li>
  );
}

export function Queue() {
  const jb = useJukebox();
  const { state, keys } = jb;
  const queue = state.queue ?? [];
  const track = state.currentTrack;
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [at, setAt] = useState(0);
  const box = useRef<HTMLOListElement>(null);
  const now = useNow(30_000);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  // A song that has just arrived is lit for a moment, and scrolled into sight.
  const [seen, setSeen] = useState(keys);
  const [lit, setLit] = useState<string[]>([]);
  if (seen !== keys) {
    setSeen(keys);
    const fresh = keys.filter((k) => !seen.includes(k));
    if (fresh.length) setLit(fresh);
  }
  useEffect(() => {
    if (!lit.length) return;
    const list = box.current;
    const row = list?.querySelectorAll<HTMLElement>("[data-row]")[keys.indexOf(lit[0])];
    if (list && row && typeof list.scrollTo === "function") {
      const top = Math.max(0, Math.min(list.scrollHeight - list.clientHeight, row.offsetTop - 60));
      list.scrollTo({ top, behavior: still() ? "auto" : "smooth" });
    }
    const timer = setTimeout(() => setLit([]), 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lit]);

  const chosen = picked ? keys.filter((k) => picked.has(k)) : [];
  const picking = !!picked && queue.length > 0;
  const flip = (key: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  // When each song starts: the playing one ends at a fixed moment, so these
  // hold still while it plays instead of being worked out every second.
  const timed = jb.connected && !!track;
  const began = track ? new Date(track.startedAt).getTime() : NaN;
  const base = Math.max(now, Number.isFinite(began) ? began + (track?.duration ?? 0) * 1000 : now);
  const waits = startsIn(queue, 0);
  const startOf = (i: number) => (timed ? clock(base + waits[i] * 1000) : "");

  /* One tab stop: up and down go through the songs, left and right through a song's buttons. */
  const here = Math.min(at, queue.length - 1);
  const focusRow = (i: number, button = -1) => {
    const rows = box.current?.querySelectorAll<HTMLElement>("[data-row]");
    const row = rows?.[Math.max(0, Math.min(i, (rows?.length ?? 1) - 1))];
    (button >= 0 ? row?.querySelectorAll<HTMLElement>("button")[button] : row)?.focus();
  };
  // After a change, once the rows are drawn again.
  const toRow = (i: number) => requestAnimationFrame(() => focusRow(i));
  const onKeys = (e: KeyboardEvent<HTMLLIElement>, i: number, key: string) => {
    if (e.defaultPrevented || (e.target as Element).closest(".pop")) return;
    const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
    const b = buttons.indexOf(e.target as HTMLElement);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step && e.altKey) {
      jb.move(i, i + step);
      toRow(i + step);
    } else if (step) focusRow(i + step, b);
    else if (e.key === "Home") focusRow(0, b);
    else if (e.key === "End") focusRow(queue.length - 1, b);
    else if (e.key === "ArrowRight" && buttons.length) buttons[Math.min(b + 1, buttons.length - 1)].focus();
    else if (e.key === "ArrowLeft") (b > 0 ? buttons[b - 1] : e.currentTarget).focus();
    else if (b < 0 && (e.key === "Enter" || e.key === " ")) {
      if (picking) flip(key);
      else buttons[buttons.length - 1]?.click();
    } else if (e.key === "Delete" && !picking) {
      jb.remove([key]);
      toRow(i);
    } else return;
    e.preventDefault();
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    jb.move(keys.indexOf(String(active.id)), keys.indexOf(String(over.id)));
  };
  const suggest = jb.likely.map(({ index }) => jb.songAt(index))
    .filter((s) => s.url !== state.currentTrack?.url).slice(0, 6);
  const total = queue.reduce((sum, t) => sum + (t.duration || 0), 0);

  return (
    <section className="queue" aria-label="Queue" data-drop>
      {picking ? (
        <header>
          <h2>{chosen.length} chosen</h2>
          <p />
          <button type="button" className="btn" disabled={!chosen.length}
            onClick={() => {
              jb.remove(chosen);
              setPicked(null);
            }}>
            Remove
          </button>
          <button type="button" className="btn plain" onClick={() => setPicked(null)}>Done</button>
        </header>
      ) : (
        <header>
          <h2>Queue</h2>
          <p className="cut">
            {queue.length ? `${many(queue.length, "song")}, ${timed ? `ends ${startOf(queue.length)}` : long(total)}` : ""}
          </p>
          {queue.length > 0 && (
            <>
              <button type="button" className="ico" aria-label="Shuffle the queue once" title="Shuffle the queue once"
                disabled={queue.length < 2} onClick={jb.shuffle}>
                <Shuffle aria-hidden="true" size={20} />
              </button>
              <Menu label="More for the queue" items={[
                { icon: Check, text: "Choose several", run: () => setPicked(new Set()) },
                {
                  icon: ListPlus, text: "Save as a playlist",
                  run: () => jb.edit({ title: "", tracks: queue }),
                },
                "-",
                { icon: Trash2, text: `Clear all ${many(queue.length, "song")}`, run: jb.clear, apart: true },
              ]} />
            </>
          )}
        </header>
      )}
      {queue.length ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={keys} strategy={verticalListSortingStrategy}>
            <ol data-scroll tabIndex={-1} role="grid" ref={box}
              aria-label="Songs in the queue. Up and down arrows go from song to song, left and right through the buttons, Alt with up or down moves a song.">
              {queue.map((t, i) => (
                <Row key={keys[i]} id={keys[i]} i={i} track={t} start={startOf(i)} tabbable={i === here}
                  fresh={lit.includes(keys[i])} picking={picking} picked={!!picked?.has(keys[i])}
                  onFlip={() => flip(keys[i])} onFocus={() => setAt(i)} onKeys={(e) => onKeys(e, i, keys[i])}
                  onRemoved={(byKeyboard) => byKeyboard && toRow(i)} />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      ) : (
        <div className="empty blank">
          <h3>The queue is empty</h3>
          <p>Press a song to add it. It drops in here and everyone in the room sees it.</p>
          {suggest.length > 0 && (
            <button type="button" className="btn"
              onClick={() => jb.add(suggest, "end", `${many(suggest.length, "song")} you might like`)}>
              Add {many(suggest.length, "song")} you might like
            </button>
          )}
        </div>
      )}
    </section>
  );
}
