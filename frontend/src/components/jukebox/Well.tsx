import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Ban, Check, Repeat, Repeat1, SkipForward, ThumbsDown, ThumbsUp, VideoOff, Volume2, VolumeX } from "lucide-react";
import { useRating } from "../../hooks/useRating";
import {
  ARM_REST, DIAL_KEYS, TAIL, angleAt, armAt, armHeld, dialTurned, isLong, recordSeconds,
  many, recordTurn, shortTurn, time,
} from "../../lib/jukebox";
import { NO_OPINION, fetchRatings, rateTrack } from "../../lib/memberAccess";
import type { TrackFeedback, TrackOpinion, TrackVerdict } from "../../types";
import { Disc } from "./Disc";
import { Menu, Range } from "./kit";
import { RatingNote } from "./Members";
import { toneClass } from "./parts";
import { useElapsed, useJukebox, whoOf, type Song } from "./session";

/** What is held on the record player lives here until it is let go: the
 *  room hears one jump, not fifty. */
interface Hold {
  /** The arm's angle, when it is the arm that is held. */
  arm?: number;
  /** Lifted off the record: letting go pauses. */
  off?: boolean;
  /** The share of the song that letting go leads to. */
  done: number;
}
type Drop = "press" | "arm" | "record" | "cancel";

const centreOf = (el: Element) => {
  const b = el.getBoundingClientRect();
  return [b.left + b.width / 2, b.top + b.height / 2] as const;
};

/** The tonearm. It rests off the record and sweeps inwards as the song goes. */
function Arm({ on, done, can, hold, onHold, onDrop }: {
  on: boolean;
  done: number;
  can: boolean;
  hold: Hold | null;
  onHold: (hold: Hold) => void;
  onDrop: (how: Drop) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const grab = useRef<{ from: number; turn: number; moved: number; x: number; y: number } | null>(null);
  const turn = hold?.arm ?? (on ? armAt(done) : ARM_REST);
  // The angle of the pointer seen from the arm's pivot, in the drawing's own units.
  const at = (e: PointerEvent) => {
    const matrix = svg.current?.getScreenCTM()?.inverse();
    if (!matrix) return 0;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix);
    return angleAt(p.x, p.y, 340, 176);
  };
  const down = (e: PointerEvent<SVGGElement>) => {
    if (!can || e.button) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    grab.current = { from: at(e), turn, moved: 0, x: e.clientX, y: e.clientY };
  };
  const move = (e: PointerEvent<SVGGElement>) => {
    const g = grab.current;
    if (!g) return;
    g.moved = Math.max(g.moved, Math.hypot(e.clientX - g.x, e.clientY - g.y));
    if (g.moved >= 4) onHold(armHeld(g.turn + shortTurn(at(e) - g.from)));
  };
  const up = (e: PointerEvent<SVGGElement>) => {
    const g = grab.current;
    if (!g) return;
    grab.current = null;
    onDrop(e.type !== "pointerup" ? "cancel" : g.moved < 4 ? "press" : "arm");
  };
  return (
    <svg className={"arm" + (hold ? " held" : "") + (can ? " can" : "")} ref={svg} viewBox="0 0 376 222"
      preserveAspectRatio="xMidYMin slice" aria-hidden="true">
      <g className="lever" style={{ transform: `rotate(${turn}deg)`, transformOrigin: "340px 176px" }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <title>{on ? "Drag to another moment, or off the record to pause" : "Put it on the record to play"}</title>
        <path d="M334 160L290 54" stroke="transparent" strokeWidth="44" strokeLinecap="round" />
        <path d="M340 176L298 74" stroke="#e2e0f0" strokeWidth="5" strokeLinecap="round" />
        <path className="head" d="M301 84L293 62" stroke={on ? "#1df5c0" : "#8c8cb0"} strokeWidth="13" strokeLinecap="round" />
      </g>
      <circle cx="340" cy="176" r="13" fill="#3b3d54" />
      <circle cx="340" cy="176" r="5" fill="#e2e0f0" />
    </svg>
  );
}

/** The record itself. Take hold of it and turn: forwards goes on in the
 *  song, backwards goes back. */
function Record({ song, pos, live, can, picture, onHold, onDrop }: {
  song: Song;
  pos: number;
  live: boolean;
  can: boolean;
  picture: boolean;
  onHold: (hold: Hold) => void;
  onDrop: (how: Drop) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const grab = useRef<{ last: number; pos: number; sum: number; on: boolean } | null>(null);
  const [by, setBy] = useState(0);
  const angle = (e: PointerEvent) => {
    const [cx, cy] = box.current ? centreOf(box.current) : [0, 0];
    return angleAt(e.clientX, e.clientY, cx, cy);
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (!can || e.button) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    grab.current = { last: angle(e), pos, sum: 0, on: false };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const g = grab.current;
    if (!g) return;
    const now = angle(e);
    const was = g.sum;
    g.sum = recordTurn(g.sum, shortTurn(now - g.last), g.pos, song.duration);
    g.last = now;
    const more = g.sum - was;
    setBy((n) => n + more);
    if (Math.abs(g.sum) > 3) {
      g.on = true;
      onHold({ done: recordSeconds(g.pos, g.sum) / song.duration });
    }
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const g = grab.current;
    if (!g) return;
    grab.current = null;
    onDrop(g.on && e.type === "pointerup" ? "record" : "cancel");
  };
  return (
    <div className={"big" + (can ? " can" : "")} ref={box}
      title={can ? "Turn the record to go back or forward" : undefined}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <div style={{ rotate: `${by}deg` }}>
        <div className={"spin" + (live ? "" : " still")}>
          <Disc song={song} size="100%" big picture={picture} />
        </div>
      </div>
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <path d="M100 100L30 29A99 99 0 0 1 58 10ZM100 100L170 171A99 99 0 0 1 142 190Z" fill="#fff" opacity=".07" />
      </svg>
    </div>
  );
}

const pt = (degrees: number, r: number): [number, number] => [
  32 + r * Math.sin((degrees * Math.PI) / 180),
  32 - r * Math.cos((degrees * Math.PI) / 180),
];

/** A dial with 270 degrees of travel. Turn it by hand, with the wheel, or
 *  with the arrow keys. */
function Dial({ value, set, name }: { value: number; set: (value: number) => void; name: string }) {
  const el = useRef<HTMLDivElement>(null);
  const grab = useRef<{ last: number; v: number } | null>(null);
  const live = useRef({ value, set });
  const [held, setHeld] = useState(false);
  useEffect(() => {
    live.current = { value, set };
  });
  useEffect(() => {
    const dial = el.current;
    if (!dial) return;
    // Not a React handler: the wheel must be stopped from scrolling the page.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      live.current.set(live.current.value + (e.deltaY < 0 ? 4 : -4));
    };
    dial.addEventListener("wheel", wheel, { passive: false });
    return () => dial.removeEventListener("wheel", wheel);
  }, []);
  const angle = (e: PointerEvent) => {
    const [cx, cy] = el.current ? centreOf(el.current) : [0, 0];
    return [angleAt(e.clientX, e.clientY, cx, cy), Math.hypot(e.clientX - cx, e.clientY - cy)] as const;
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    grab.current = { last: angle(e)[0], v: value };
    setHeld(true);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const g = grab.current;
    if (!g) return;
    const [now, far] = angle(e);
    // Right at the middle the angle jumps about: wait until the hand is clear of it.
    if (far > 6) g.v = dialTurned(g.v, shortTurn(now - g.last));
    g.last = now;
    set(g.v);
  };
  const up = () => {
    grab.current = null;
    setHeld(false);
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = DIAL_KEYS[e.key];
    if (!step) return;
    e.preventDefault();
    set(value + step);
  };
  const a = -135 + value * 2.7;
  return (
    <div className={"dial" + (held ? " held" : "")} ref={el} role="slider" tabIndex={0} aria-label={name}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} title={`${name} ${value}. Turn it, or scroll.`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={keys}>
      <svg viewBox="0 0 64 64" aria-hidden="true">
        {Array.from({ length: 11 }, (_, i) => {
          const t = -135 + i * 27;
          const [x, y] = pt(t, 26.5);
          const [X, Y] = pt(t, 31);
          return <path key={i} d={`M${x} ${y}L${X} ${Y}`} stroke={value > 0 && t <= a + 0.5 ? "#e2e0f0" : "#4a4c66"}
            strokeWidth="2.4" strokeLinecap="round" />;
        })}
        <circle cx="32" cy="33.5" r="21.5" fill="#07080b" />
        <circle cx="32" cy="32" r="21" fill="#4b4f6e" />
        <circle cx="32" cy="32" r="20.25" fill="none" stroke="#8c8cb0" strokeWidth="1.5" />
        <g style={{ transform: `rotate(${a}deg)`, transformOrigin: "32px 32px" }}>
          {Array.from({ length: 24 }, (_, i) => {
            const [x, y] = pt(i * 15, 17.5);
            const [X, Y] = pt(i * 15, 20);
            return <path key={i} d={`M${x} ${y}L${X} ${Y}`} stroke="#13151c" strokeWidth="1.4" />;
          })}
          <circle cx="32" cy="32" r="14.5" fill="#666a8f" />
          <path d="M32 21L32 13.5" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
        </g>
      </svg>
    </div>
  );
}

/**
 * The playing song: whether YOU like it, kept per person, and two corrections
 * of what the bot picked. The same answers as the buttons under "Now Playing"
 * in Discord. Whoever is not signed in to Discord is asked to on the first
 * press. Mount it with the song's link as its key.
 */
function Votes({ url, feedback, membersUrl }: { url: string; feedback: TrackFeedback; membersUrl: string }) {
  const { serverId } = useJukebox();
  const rating = useRating(membersUrl, serverId);
  const { token, press } = rating;
  // Whose answers these are, too: another sign-in starts from nothing.
  const [held, setHeld] = useState<{ token: string; mine: TrackOpinion } | null>(null);
  const mine = held && held.token === token ? held.mine : NO_OPINION;
  const pressed = useRef(false);
  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    pressed.current = false;
    void fetchRatings({ url: membersUrl, serverId, token }, url, abort.signal).then((said) => {
      // Older than a press made meanwhile: that press has its own answer.
      if (abort.signal.aborted || pressed.current || "problem" in said) return;
      setHeld({ token, mine: said.track });
    });
    return () => abort.abort();
  }, [token, membersUrl, serverId, url]);
  const give = (verdict: TrackVerdict, on: boolean) =>
    press(async (access) => {
      pressed.current = true;
      const said = await rateTrack(access, url, verdict, on);
      if (said.track) setHeld({ token: access.token, mine: said.track });
      return said.text;
    });
  const unfit = feedback.label ? `Doesn't fit “${feedback.label}”` : "Doesn't fit the playlist";
  const choices: ([TrackVerdict, typeof ThumbsUp, string, boolean, number] | "-")[] = [
    ["like", ThumbsUp, "I like this song", mine.value === 1, feedback.up],
    ["dislike", ThumbsDown, "Not for me", mine.value === -1, feedback.down],
    "-",
    ["wrong", VideoOff, "Wrong version of the song", mine.wrong, 0],
  ];
  if (feedback.canUnfit) choices.push(["unfit", Ban, unfit, mine.unfit, 0]);
  const said = mine.value !== 0 || mine.wrong || mine.unfit;
  const icon = mine.value === -1 ? ThumbsDown : mine.wrong ? VideoOff : mine.unfit ? Ban : ThumbsUp;
  return (
    <Menu label="Rate this song" icon={icon} cls={"ico" + (said ? " on" : "")} width={300}>
      {() => (
        <>
          <div className="inside">
            <h3>Do you like this song?</h3>
            <p>Your answers are your own. They shape what the bot suggests.</p>
          </div>
          {choices.map((choice, i) => {
            if (choice === "-") return <hr key={i} />;
            const [verdict, Icon, text, given, count] = choice;
            return (
              <button key={verdict} type="button" className={"item" + (given ? " on" : "")} aria-pressed={given}
                aria-label={count ? `${text}, ${many(count, "person", "people")}` : text}
                onClick={() => give(verdict, !given)}>
                <Icon aria-hidden="true" size={20} />
                <span>{text}</span>
                {(given || count > 0) && (
                  <span className="end">{count > 0 ? count : <Check aria-hidden="true" size={18} />}</span>
                )}
              </button>
            );
          })}
          <RatingNote rating={rating} />
          {feedback.rejected && (
            <div className="inside"><p>Marked as the wrong version. This video won't be picked for the song again.</p></div>
          )}
        </>
      )}
    </Menu>
  );
}

const RECORD_KEY = "jukebox-record";
function pictureWanted(): boolean {
  try {
    return localStorage.getItem(RECORD_KEY) === "picture";
  } catch {
    return false; // a private window
  }
}

/** The lit well: what is playing, and the hands-on controls. */
export function Well() {
  const jb = useJukebox();
  const { state, connected, resetting } = jb;
  const track = state.currentTrack;
  const can = connected && !resetting;
  const live = !!track && !state.isPaused && can;
  const song = track ? jb.songOf(track) : null;
  const length = track?.duration ?? 0;
  const gone = useElapsed(track, state.isPaused || !can);

  const [hold, setHold] = useState<Hold | null>(null);
  const held = useRef<Hold | null>(null);
  // Where the reader just sent the song, shown until the bot confirms it.
  const [sent, setSent] = useState<{ at: number; sign: string } | null>(null);
  const [sliding, setSliding] = useState<number | null>(null);
  const [picture, setPicture] = useState(pictureWanted);
  const sign = track ? `${track.url}\u0000${track.startedAt}` : "";
  const pending = sent && sent.sign === sign ? sent.at : null;
  const most = Math.max(0, length - TAIL);
  const pos = hold && !hold.off ? Math.min(most, hold.done * length) : sliding ?? pending ?? gone;

  const seekTo = (seconds: number) => {
    setSent({ at: seconds, sign });
    jb.seek(seconds);
  };
  const onHold = (h: Hold) => {
    held.current = h;
    setHold(h);
  };
  const onDrop = (how: Drop) => {
    const h = held.current;
    held.current = null;
    setHold(null);
    if (how === "press") return jb.toggle();
    if (!h || how === "cancel") return;
    if (h.off) {
      if (live) jb.toggle();
      return;
    }
    if (length > 0) seekTo(Math.min(most, h.done * length));
    if (how === "arm" && !live) jb.toggle();
  };
  const flip = () => {
    const next = !picture;
    setPicture(next);
    try {
      localStorage.setItem(RECORD_KEY, next ? "picture" : "label");
    } catch {
      // It lasts until the page closes.
    }
  };

  // The dial is turned here and sent once the hand rests: the room hears
  // one change of volume, not one for every degree.
  const [volume, setVolume] = useState<number | null>(null);
  const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resting.current), []);
  const shown = volume ?? state.volume ?? 0;
  const turnVolume = (value: number) => {
    const v = Math.max(0, Math.min(100, Math.round(value)));
    setVolume(v);
    clearTimeout(resting.current);
    resting.current = setTimeout(() => {
      jb.setVolume(v);
      // Let the bot's answer arrive before the dial follows the room again.
      resting.current = setTimeout(() => setVolume(null), 1500);
    }, 350);
  };

  const notice = !connected
    ? ["The bot is disconnected", "Use j!play in Discord to bring the bot back."]
    : resetting
      ? ["Restarting the bot's voice", "It leaves and rejoins the channel. The queue stays."]
      : !track
        ? ["Nothing is playing", state.queue?.length ? "Press play to start the queue." : "Add a song and it starts right away."]
        : null;
  const loopText = { off: "Loop is off", queue: "Looping the queue", track: "Looping this song" }[state.loopMode] ?? "Loop is off";
  const LoopIcon = state.loopMode === "track" ? Repeat1 : Repeat;
  const VolumeIcon = shown ? Volume2 : VolumeX;
  const feedback = track && state.trackFeedback?.url === track.url ? state.trackFeedback : null;
  const from = feedback?.canUnfit && feedback.label ? `, from “${feedback.label}”` : "";
  const commit = () => {
    if (sliding === null) return;
    seekTo(sliding);
    setSliding(null);
  };

  return (
    <section className={"lit-well" + (live ? " live" : "")} aria-label="Now playing">
      <div className={"platter" + (notice ? " off" : "")}>
        {song && (
          <Record key={song.url} song={song} pos={pos} live={live && !hold} can={can && length > 0}
            picture={picture} onHold={onHold} onDrop={onDrop} />
        )}
        {!notice && song && (
          <>
            <Arm on={live} done={length > 0 ? pos / length : 0} can={can} hold={hold} onHold={onHold} onDrop={onDrop} />
            <button type="button" className="ico face" aria-pressed={picture}
              aria-label="Show the album picture on the record"
              title={picture ? "Show the record's own label" : "Show the album picture on the record"} onClick={flip}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {picture ? (
                  <><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="3" /></>
                ) : (
                  <><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" /></>
                )}
              </svg>
            </button>
          </>
        )}
        {hold && (
          <div className="peek">
            <b>{hold.off ? "Pause" : time(pos)}</b>
            {hold.off ? "" : ` of ${time(length)}`}
          </div>
        )}
        {notice && (
          <div className="notice" role="status">
            <h2>{notice[0]}</h2>
            <p>{notice[1]}</p>
          </div>
        )}
      </div>
      {song && track && (
        <>
          <div className={`strip now ${toneClass(song)}`}>
            <div className="words">
              <h2 className={"song cut" + (isLong(song.title) ? " long" : "")} title={song.title}>{song.title}</h2>
              <p className="artist">
                <span className="cut">{song.artist}</span>
                {!live && can && <span className="state">Paused</span>}
              </p>
            </div>
          </div>
          <p className="asked cut">{whoOf(track.requestedBy, jb.me)} asked for this{from}</p>
          <div className="seek">
            <span>{time(pos)}</span>
            <Range max={Math.max(1, length)} value={Math.min(pos, Math.max(1, length))} step={5}
              aria-label="Place in the song" title="Place in the song"
              aria-valuetext={`${time(pos)} of ${time(length)}`} disabled={!can || length <= 0}
              onChange={(e) => setSliding(Number(e.target.value))}
              onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
            <span>{time(length)}</span>
          </div>
        </>
      )}
      <div className="controls">
        <button type="button" className="play" aria-label={live ? "Pause" : "Play"} title={live ? "Pause" : "Play"}
          disabled={!can || (!track && !state.queue?.length)} onClick={jb.toggle}>
          <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            {live ? (
              <><rect x="6" y="4" width="4.5" height="16" rx="1" /><rect x="13.5" y="4" width="4.5" height="16" rx="1" /></>
            ) : (
              <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z" />
            )}
          </svg>
        </button>
        <button type="button" className="ico" aria-label="Skip" title="Skip" disabled={!can || !track} onClick={jb.skip}>
          <SkipForward aria-hidden="true" size={22} />
        </button>
        <button type="button" className={"ico" + (state.loopMode !== "off" ? " on" : "")} aria-label={loopText}
          title={`${loopText}. Press to change.`} disabled={!can} onClick={jb.loop}>
          <LoopIcon aria-hidden="true" size={20} />
        </button>
        {track && feedback && jb.membersUrl && (
          <Votes key={track.url} url={track.url} feedback={feedback} membersUrl={jb.membersUrl} />
        )}
        <span className="vol">
          <VolumeIcon aria-hidden="true" size={20} />
          <b>{shown}</b>
          <Dial name="Volume" value={shown} set={turnVolume} />
        </span>
      </div>
    </section>
  );
}
