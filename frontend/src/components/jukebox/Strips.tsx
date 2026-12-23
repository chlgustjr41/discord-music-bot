import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Keyboard } from "lucide-react";
import { LETTERS, cap, code, isLong, many, pagesOf, shapeOf } from "../../lib/jukebox";
import { reasonsFor } from "../../lib/songMap";
import { Disc } from "./Disc";
import { drop, still, typing } from "./feel";
import { Menu, type MenuItem } from "./kit";
import { colourOf, songItems, toneClass, type Rack } from "./parts";
import { useJukebox, type Item, type Song } from "./session";

/** Why a song is suggested, or what it is like. */
export function Why({ item }: { item: Item }) {
  const jb = useJukebox();
  const { song, because, note } = item;
  if (because && because.index >= 0 && song.index >= 0) {
    return (
      <span className="cut">
        <strong>Like {because.title}</strong>, {reasonsFor(jb.songs, because.index, song.index).join(", ")}
      </span>
    );
  }
  const moods = song.catalog?.moods?.slice(0, 2).join(", ");
  const about = song.catalog?.about?.split(/[.;]/)[0];
  if (moods || about) {
    return (
      <span className="cut">
        {moods && <strong>{cap(moods)}</strong>}
        {moods && about ? ". " : ""}
        {about}
      </span>
    );
  }
  return <span className="cut">{note || song.artist}</span>;
}

const PAD_KEY = "jukebox-keypad";
function padWanted(): boolean {
  try {
    return localStorage.getItem(PAD_KEY) === "on";
  } catch {
    return false; // a private window
  }
}

interface StripsProps {
  rack: Rack;
  /** The most columns there is room for. */
  cols: number;
  page: number;
  setPage: (page: number) => void;
  /** [can go back, can go on] past the ends of this list, with onEdge(dir) doing it. */
  edge?: [boolean, boolean];
  onEdge?: (dir: 1 | -1) => void;
  phone: boolean;
  choosing: boolean;
  setChoosing?: (choosing: boolean) => void;
}

/** Pages of title strips, and the selector under them. */
export function Strips({ rack, cols: most, page, setPage, edge = [false, false], onEdge, phone, choosing, setChoosing }: StripsProps) {
  const jb = useJukebox();
  const list = rack.items;
  const { cols, rows } = shapeOf(rack.id, list.length, most);
  const per = cols * rows;
  const pages = phone ? 1 : pagesOf(rack.id, list.length, most);
  const at0 = phone ? 0 : page * per;
  const shown = phone ? list : list.slice(at0, at0 + per);
  const large = rows < 7 && !phone;
  const back = page > 0 || edge[0];
  const onward = page + 1 < pages || edge[1];

  const [letter, setLetter] = useState("");
  const [at, setAt] = useState(0);
  const [point, setPoint] = useState(-1);
  const [lit, setLit] = useState<string | null>(null);
  const [menuAt, setMenuAt] = useState(-1);
  const [say, setSay] = useState("");
  const [turn, setTurn] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const [pad, setPad] = useState(padWanted);
  const box = useRef<HTMLDivElement>(null);
  const queued = new Set((jb.state.queue ?? []).map((t) => t.url));
  const playing = jb.state.currentTrack?.url;

  // Another list, or leaving "choose several": start afresh.
  const sign = rack.key ?? rack.id;
  const [was, setWas] = useState({ sign, choosing });
  if (was.sign !== sign || was.choosing !== choosing) {
    setWas({ sign, choosing });
    if (was.sign !== sign) {
      setAt(0);
      setPoint(-1);
    }
    setPicked([]);
  }
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0;
  }, [sign]);
  useEffect(() => {
    if (!letter && !say) return;
    const timer = setTimeout(() => {
      setLetter("");
      setSay("");
    }, 6000);
    return () => clearTimeout(timer);
  }, [letter, say]);

  const flipPad = () => {
    const next = !pad;
    setPad(next);
    setLetter("");
    setSay("");
    try {
      localStorage.setItem(PAD_KEY, next ? "on" : "off");
    } catch {
      // It lasts until the page closes.
    }
  };
  const cell = (i: number) => box.current?.querySelector(`[data-i="${i}"]`);
  const flipTo = (n: number, dir: 1 | -1) => {
    if (dir > 0 ? !onward : !back) return;
    setPoint(-1);
    setTurn(dir);
    if (n < 0 || n >= pages) return onEdge?.(dir);
    setPage(n);
    setAt(dir < 0 ? per - 1 : 0);
  };
  const toggle = (url: string) => setPicked((p) => (p.includes(url) ? p.filter((x) => x !== url) : [...p, url]));
  /** `i` counts through the whole rack. */
  const press = (i: number, where: "end" | "next" = "end") => {
    const item = list[i];
    if (!item) return;
    setLetter("");
    setSay("");
    setAt(i - at0);
    if (choosing) return toggle(item.song.url);
    const url = item.song.url;
    setLit(url);
    setTimeout(() => setLit((l) => (l === url ? null : l)), 1150);
    drop(cell(i), colourOf(item.song));
    jb.add(item.song, where);
  };
  const pressLetter = (L: string) => {
    const first = LETTERS.indexOf(L) * rows;
    if (first >= list.length) return;
    setSay("");
    setLetter(letter === L ? "" : L);
    const p = Math.floor(first / per);
    if (p !== page) {
      setTurn(p > page ? 1 : -1);
      setPage(p);
    }
  };
  const pressNumber = (n: number) => {
    if (!letter) return setSay("Press a letter first.");
    const i = LETTERS.indexOf(letter) * rows + n - 1;
    if (n > rows || !list[i]) {
      setLetter("");
      return setSay(`There is no song at ${letter}${n}.`);
    }
    press(i);
  };

  // Letters and numbers work from anywhere, unless one is typing or the
  // keypad is put away.
  const live = useRef({ pressLetter, pressNumber, flipTo, page, pad });
  useEffect(() => {
    live.current = { pressLetter, pressNumber, flipTo, page, pad };
  });
  useEffect(() => {
    const keys = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e) || document.querySelector("dialog[open], .pop")) return;
      const key = e.key.toUpperCase();
      const L = live.current;
      if (L.pad && key.length === 1 && LETTERS.includes(key)) {
        e.preventDefault();
        L.pressLetter(key);
      } else if (L.pad && /^[1-8]$/.test(key)) {
        e.preventDefault();
        L.pressNumber(Number(key));
      } else if (e.key === "Escape") {
        setLetter("");
        setSay("");
      } else if (e.key === "PageDown") L.flipTo(L.page + 1, 1);
      else if (e.key === "PageUp") L.flipTo(L.page - 1, -1);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const n = shown.length;
    const step = { ArrowDown: 1, ArrowUp: -1, ArrowRight: phone ? 1 : rows, ArrowLeft: phone ? -1 : -rows }[e.key];
    if (step) {
      e.preventDefault();
      const to = at + step;
      if (to >= n && onward) return flipTo(page + 1, 1);
      if (to < 0 && back) return flipTo(page - 1, -1);
      const v = Math.max(0, Math.min(n - 1, to));
      setAt(v);
      setPoint(v);
      cell(at0 + v)?.scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const v = e.key === "Home" ? 0 : n - 1;
      setAt(v);
      setPoint(v);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      press(at0 + at, e.shiftKey ? "next" : "end");
    }
  };

  const about = shown[point] ?? null;
  const first = Math.floor(at0 / rows);
  const marks = [...LETTERS.slice(first, first + Math.ceil(shown.length / rows))];
  const under = (L: string) => Math.max(0, Math.min(rows, list.length - LETTERS.indexOf(L) * rows));
  const deep = letter ? under(letter) : Math.min(rows, shown.length);
  const sample = code(at0 + Math.min(shown.length - 1, rows + 3), rows);
  const extra: MenuItem[] = [
    setChoosing && !choosing && { icon: Check, text: "Choose several", run: () => setChoosing(true) },
    rack.extra ? "-" : null,
  ];
  const chosen = list.filter((item) => picked.includes(item.song.url)).map((item) => item.song);
  const done = () => setChoosing?.(false);

  return (
    <>
      <div key={sign + page} ref={box} role="listbox" tabIndex={0} aria-multiselectable="true"
        className={"page" + (large ? " large" : " dense") + (pad || phone ? "" : " plain") + (turn && !still() ? ` turn-${turn}` : "")}
        aria-label={`${rack.label}, page ${page + 1} of ${pages}. Enter adds a song, Shift and Enter plays it next.`}
        aria-activedescendant={shown[at] ? `strip-${at0 + at}` : undefined}
        data-scroll={phone ? "" : undefined} style={{ "--cols": cols, "--rows": rows } as CSSProperties}
        onKeyDown={keys} onFocus={(e) => e.target === e.currentTarget && e.target.matches(":focus-visible") && setPoint(at)}
        onBlur={() => setPoint(-1)}
        onContextMenu={(e) => {
          const c = (e.target as Element).closest<HTMLElement>("[data-i]");
          e.preventDefault();
          setMenuAt(c ? Number(c.dataset.i) : at0 + at);
        }}>
        {shown.map((item, k) => {
          const i = at0 + k;
          const { song } = item;
          const now = playing === song.url;
          const inQueue = queued.has(song.url);
          const on = picked.includes(song.url);
          const dim = !!letter && !phone && code(i, rows)[0] !== letter;
          const area = jb.areas[song.region];
          return (
            <div className="cell" role="presentation" key={`${i}-${song.url}`} data-i={i}
              onPointerEnter={(e) => e.pointerType === "mouse" && setPoint(k)} onPointerLeave={() => setPoint(-1)}>
              <div id={`strip-${i}`} role="option" aria-selected={choosing ? on : inQueue}
                className={`strip ${toneClass(song)}` + (now ? " playing" : "") + (inQueue && !choosing ? " queued" : "") +
                  (on ? " picked" : "") + (dim ? " dim" : "") + (k === at ? " at" : "") + (lit === song.url ? " lit" : "")}
                title={`${song.title}, ${song.artist}${area ? `. ${area}` : ""}${inQueue ? ". In the queue" : ""}`}
                onClick={() => press(i)}>
                <span className="code">
                  {phone || !pad ? (
                    <>
                      {phone && <Disc song={song} size={42} />}
                      {(choosing ? on : inQueue) && <span className="tick"><Check aria-hidden="true" size={14} /></span>}
                    </>
                  ) : choosing && on ? <Check aria-hidden="true" size={20} /> : code(i, rows)}
                </span>
                <span className="words">
                  <span className={"song cut" + (isLong(song.title) ? " long" : "")}>{song.title}</span>
                  <span className="artist">
                    <span className="cut">{song.artist}</span>
                    {now ? <span>Playing</span> : item.because ? <span className="because cut">like {item.because.title}</span> : null}
                  </span>
                </span>
              </div>
              <Menu label={`More for ${song.title}`} cls="ico more" tabIndex={-1} back={() => box.current}
                open={menuAt === i} setOpen={(open) => setMenuAt(open ? i : -1)}
                items={songItems(jb, song, [...extra, ...(rack.extra?.(item) ?? [])])} />
            </div>
          );
        })}
        {phone && rack.after}
      </div>
      {choosing ? (
        <div className="selector choosebar" role="group" aria-label="Chosen songs">
          <strong>{many(chosen.length, "song")} chosen</strong>
          <button type="button" className="btn main" disabled={!chosen.length}
            onClick={() => {
              jb.add(chosen);
              done();
            }}>
            Add to queue
          </button>
          <button type="button" className="btn" disabled={!chosen.length}
            onClick={() => {
              jb.add(chosen, "next");
              done();
            }}>
            Play next
          </button>
          <button type="button" className="btn plain" onClick={done}>Done</button>
        </div>
      ) : !phone && (
        <div className={"selector" + (large ? "" : " dense") + (pad ? "" : " bare") + (letter ? " lettered" : "")}
          role="group" aria-label="Pages">
          <div className="readout" aria-live="polite">
            {letter ? (
              <><b>{letter}</b><p><strong>Now a number, 1 to {deep}</strong></p></>
            ) : say ? (
              <><b>?</b><p>{say}</p></>
            ) : about ? (
              <>
                {pad && <b>{code(at0 + point, rows)}</b>}
                <p className="two-lines">
                  <Why item={about} />
                  {jb.areas[about.song.region] && (
                    <span className="area-of cut"><i className={`dot ${toneClass(about.song)}`} />{jb.areas[about.song.region]}</span>
                  )}
                </p>
              </>
            ) : !pad ? (
              <p>Press a song to add it to the queue.</p>
            ) : (
              <>
                <b>{sample}</b>
                <p>
                  Press {sample[0]} then {sample.slice(1)}, or type it.
                  <span className="wide">{rack.id === "might" ? " Point at a song to see why it is here." : large ? " Point at a song to read about it." : ""}</span>
                  {pages > 1 && <span className="slim"> Page {page + 1} of {pages}.</span>}
                </p>
              </>
            )}
          </div>
          <button type="button" className="ico padkey" aria-pressed={pad}
            aria-label={pad ? "Hide the keypad" : "Show the keypad, to pick songs by code"}
            title={pad ? "Hide the keypad" : "Pick songs by code"} onClick={flipPad}>
            <Keyboard aria-hidden="true" size={20} />
          </button>
          {pad && (
            <>
              <div className="keys letters">
                {marks.map((L) => (
                  <button type="button" key={L} className={"key" + (letter === L ? " down" : "")} aria-label={`Letter ${L}`}
                    title={`Letter ${L}`} aria-pressed={letter === L} onClick={() => pressLetter(L)}>
                    {L}
                  </button>
                ))}
              </div>
              <div className="keys numbers">
                {Array.from({ length: rows }, (_, n) => n + 1).map((n) => (
                  <button type="button" key={n} className="key" aria-label={`Number ${n}`} title={`Number ${n}`}
                    disabled={n > deep} onClick={() => pressNumber(n)}>
                    {n}
                  </button>
                ))}
              </div>
            </>
          )}
          {(pages > 1 || onEdge) && (
            <div className="flips">
              <button type="button" className="ico" aria-label="Page back" title="Page back" disabled={!back}
                onClick={() => flipTo(page - 1, -1)}>
                <ChevronLeft aria-hidden="true" size={20} />
              </button>
              <button type="button" className="ico" aria-label="Page forward" title="Page forward" disabled={!onward}
                onClick={() => flipTo(page + 1, 1)}>
                <ChevronRight aria-hidden="true" size={20} />
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** A short answer: wide strips, each with its record, its reason and its buttons. */
export function Few({ rack }: { rack: Rack }) {
  const jb = useJukebox();
  const [lit, setLit] = useState<string | null>(null);
  const one = rack.items.length === 1;
  const queued = new Set((jb.state.queue ?? []).map((t) => t.url));
  const playing = jb.state.currentTrack?.url;
  const add = (song: Song, where: "end" | "next") => (e: MouseEvent<HTMLButtonElement>) => {
    setLit(song.url);
    setTimeout(() => setLit(null), 1150);
    drop(e.currentTarget.closest("li"), colourOf(song));
    jb.add(song, where);
  };
  return (
    <ul className="few" data-scroll aria-label={rack.label}>
      {rack.items.map((item) => {
        const { song } = item;
        const now = playing === song.url;
        const year = song.catalog?.year;
        return (
          <li key={song.url} className={`strip ${toneClass(song)}` + (now ? " playing" : "") + (lit === song.url ? " lit" : "")}>
            <Disc song={song} size={72} />
            <div className="words">
              <p className="song cut">{song.title}</p>
              <p className="artist cut">
                {song.artist}{year ? `, ${year}` : ""}{now ? ". Playing now" : queued.has(song.url) ? ". In the queue" : ""}
              </p>
              <p className="reason cut"><Why item={item} /></p>
            </div>
            <div className="acts paper">
              <button type="button" className={"btn" + (one ? " main" : "")} aria-label={`Add ${song.title} to queue`}
                onClick={add(song, "end")}>
                Add to queue
              </button>
              <button type="button" className="btn" aria-label={`Play ${song.title} next`} onClick={add(song, "next")}>
                Play next
              </button>
              <Menu label={`More for ${song.title}`} items={[...songItems(jb, song).slice(2), ...(rack.extra?.(item) ?? [])]} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
