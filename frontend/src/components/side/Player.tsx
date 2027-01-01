import { useEffect, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type FocusEvent, type MouseEvent, type RefObject } from "react";
import {
  Ban, Disc3, Ellipsis, Image, ListMusic, PanelLeftClose, Pause, Play, Repeat, Repeat1, Shuffle, SkipForward, ThumbsDown, ThumbsUp,
  VideoOff, Volume2, VolumeX, type LucideIcon,
} from "lucide-react";
import { useVotes } from "../../hooks/useVotes";
import { many, time } from "../../lib/jukebox";
import type { TrackFeedback, TrackVerdict } from "../../types";
import { useMedia } from "../jukebox/feel";
import { useJukebox } from "../jukebox/session";
import { useSide } from "./context";
import { Crate } from "./Crate";
import { Flag } from "./Flag";
import { IconButton } from "./kit";
import { RatingSignIn } from "./Members";
import { menuNow, openMenu, watchMenu } from "./menus";
import { refuse } from "./pointers";
import { nowMenu } from "./songMenus";
import { PlayHere, Stack } from "./Stack";
import { deck } from "./together";
import { cx, still, useDismiss } from "./tools";
import { Face, RecordPlayer } from "./Turntable";
import { useDial } from "./useDial";
import { usePlayer, type Hand } from "./usePlayer";
import { Who } from "./Who";

/** Folded into a bar or not; and whether the queue is open in it, in place of the record. */
export interface Shape {
  folded: boolean;
  stacked: boolean;
}
interface Shaped extends Shape {
  hand: Hand;
  turn: (to: Shape) => void;
}

/** The player: large with a record beside the lists, or folded into a bar. */
export function Player(shape: Omit<Shaped, "hand">) {
  const hand = usePlayer();
  return shape.folded ? <Bar hand={hand} {...shape} /> : <Panel hand={hand} {...shape} />;
}

/** A button with a name that all pages know: see spots.ts. */
type Spotted = ButtonHTMLAttributes<HTMLButtonElement> & { "data-spot"?: string };

const LOOP: Record<string, [LucideIcon, string, string]> = {
  off: [Repeat, "Repeat", "Repeat is off. Press to repeat this song"],
  track: [Repeat1, "Repeat song", "Repeating this song. Press to repeat all songs"],
  queue: [Repeat, "Repeat all", "Repeating all songs. Press to turn it off"],
};

function useKeys(hand: Hand) {
  const jb = useJukebox();
  const { now } = useSide();
  const waiting = jb.state.queue?.length ?? 0;
  const [LoopIcon, loopWord, loopTip] = LOOP[jb.state.loopMode] ?? LOOP.off;
  return {
    LoopIcon, loopWord, loopTip,
    looping: jb.state.loopMode !== "off",
    cannotPlay: !hand.can || (!now && !waiting),
    cannotSkip: !hand.can || !now || now.waiting,
    cannotShuffle: !hand.can || waiting < 2,
  };
}

/** What is so when no song sounds. */
function useNotice(): [string, string] | null {
  const { connected, resetting, state } = useJukebox();
  const { now } = useSide();
  if (!connected) return ["The bot is away", "Type j!play in Discord to call it back."];
  if (resetting) return ["Restarting the bot's voice", "It leaves and comes back. The queue stays."];
  if (now) return null;
  return ["Nothing is playing", state.queue?.length ? "Press play to start the queue." : "Add a song and it starts right away."];
}

function Names() {
  const { now } = useSide();
  const notice = useNotice();
  if (notice || !now) {
    const [title, text] = notice ?? ["", ""];
    return <><h2>{title}</h2><p>{text}</p></>;
  }
  return <><h2 key={now.song.url}>{now.song.title}</h2><p>{now.song.artist}</p></>;
}

function AddedBy() {
  const { state, connected } = useJukebox();
  const { now } = useSide();
  const feedback = state.trackFeedback;
  const from = now && feedback?.url === now.song.url && feedback.canUnfit && feedback.label;
  if (!now || !connected) return null;
  return (
    <p className="by" data-tip={from ? `From the playlist “${from}”` : undefined}>
      {now.waiting ? "Starting now. " : ""}Added by <Who name={now.by} />
    </p>
  );
}

function Progress({ hand }: { hand: Hand }) {
  const { length, pos, seekable } = hand;
  const at = Math.round(pos);
  return (
    <div className="progress" style={{ "--at": `${hand.done * 100}%` } as React.CSSProperties}>
      <input type="range" min={0} max={Math.max(1, length)} value={Math.min(at, Math.max(1, length))} step={1} disabled={!seekable}
        aria-label="Place in the song" aria-valuetext={`${time(at)} of ${time(length)}`}
        style={{ "--done": `${hand.done * 100}%` } as React.CSSProperties} data-spot="progress"
        onPointerDown={(e) => {
          if (!hand.ledBy) return;
          e.preventDefault();
          refuse(e.currentTarget, hand.ledBy);
        }}
        onChange={(e) => (hand.ledBy ? refuse(e.currentTarget, hand.ledBy) : hand.slide(Number(e.target.value)))}
        onPointerUp={hand.slid} onKeyUp={hand.slid} onBlur={() => hand.slide(null)}
        // The browser took the finger's movement for a scroll.
        onPointerCancel={() => hand.slide(null)} />
      <span>{time(at)}</span>
      <span>{length ? time(length) : ""}</span>
      {hand.ledBy && <Flag id={hand.ledBy} />}
    </div>
  );
}

function Control({ icon: Icon, word, tail = "", main, on, ...rest }: Spotted & {
  icon: LucideIcon;
  word: string;
  /** The end of its label, left out where there is little room. */
  tail?: string;
  main?: boolean;
  on?: boolean;
}) {
  return (
    <button type="button" className={cx("control", main && "main", on && "on")} aria-label={tail && word + tail || undefined} {...rest}>
      <span className="round"><Icon aria-hidden="true" size={main ? 38 : 28} fill={main ? "currentColor" : "none"} /></span>
      <span className="word">{word}{tail && <em>{tail}</em>}</span>
    </button>
  );
}

/**
 * On a phone the page scrolls away with the player: its buttons then stay at
 * the top, with the song's picture, which leads back up. They are others than
 * those in the panel, so that nothing on the page moves when they come.
 */
function Held({ hand, keys, buttons }: { hand: Hand; keys: ReturnType<typeof useKeys>; buttons: RefObject<HTMLDivElement | null> }) {
  const jb = useJukebox();
  const { next } = useSide();
  const phone = useMedia("(max-width: 760px)");
  const [up, setUp] = useState(false);
  useEffect(() => {
    const row = buttons.current;
    if (!phone || !row || typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver(([row]) => setUp(row.intersectionRatio < 1 && row.boundingClientRect.top < 0), { threshold: [0, 0.5, 1] });
    watch.observe(row);
    return () => watch.disconnect();
  }, [phone, buttons]);
  if (!phone) return null;
  const word = hand.live ? "Pause" : "Play";
  return (
    <div className={cx("held", up && "up")} inert={!up} role="group" aria-label="Playing now">
      <button type="button" className="disc small" aria-label="Back to the record player"
        onClick={() => window.scrollTo({ top: 0, behavior: still() ? "auto" : "smooth" })}>
        <div className={cx("spin", !hand.spins && "still")} key={hand.song?.url}><Face song={hand.song} face={hand.face} calm /></div>
      </button>
      <IconButton data-spot="shuffle" icon={Shuffle} tip="Shuffle" disabled={keys.cannotShuffle} onClick={jb.shuffle} />
      <button type="button" className="go" data-spot="play" aria-label={word} disabled={keys.cannotPlay} onClick={hand.toggle}>
        {hand.live ? <Pause aria-hidden="true" size={26} fill="currentColor" /> : <Play aria-hidden="true" size={26} fill="currentColor" />}
      </button>
      <IconButton data-spot="next" icon={SkipForward} tip="Next song" disabled={keys.cannotSkip} onClick={next} />
      <IconButton data-spot="repeat" icon={keys.LoopIcon} tip={keys.loopTip} on={keys.looping} disabled={!hand.can} onClick={jb.loop} />
    </div>
  );
}

/** Opens the menu of the playing song where one right-clicks the player. */
function useNowMenu() {
  const jb = useJukebox();
  const side = useSide();
  return (at: Element | MouseEvent) => {
    const menu = nowMenu(side, jb);
    if (menu) openMenu(at, menu);
  };
}

/** Pulls the queue up in the player, whatever the lists beside it show, and lets it down again. */
function ToQueue({ open, turn }: { open: boolean; turn: (to: Shape) => void }) {
  const { state } = useJukebox();
  const waiting = state.queue?.length ?? 0;
  const { by, live } = useSyncExternalStore(deck.watch, deck.now);
  return (
    <button type="button" data-spot="to-queue" className={cx("btn to-queue", open && "open")} aria-expanded={open} aria-controls={open ? "stack" : undefined}
      aria-label={waiting ? `Up next, ${many(waiting, "song")}` : "Up next"} data-tip={open ? "Back to the record" : "Show the queue here"}
      onClick={() => turn({ folded: false, stacked: !open })}>
      <ListMusic aria-hidden="true" size={24} /><span>Up next</span>{waiting > 0 && <b>{waiting}</b>}
      {by && live && <Flag id={by} />}
    </button>
  );
}

/** The volume in the bar, where there is no room for a knob. */
function Volume({ hand }: { hand: Hand }) {
  const Icon = hand.volume ? Volume2 : VolumeX;
  const { turnedBy: by, setVolume } = hand;
  /** A hand is on it, and what it has moved it to; -1 for nothing yet. */
  const held = useRef<number | null>(null);
  const drop = (keep: boolean) => {
    const to = held.current;
    held.current = null;
    if (to !== null && to >= 0) setVolume(keep ? to : null, "done");
  };
  return (
    <>
      <Icon aria-hidden="true" size={26} />
      <input type="range" min={0} max={100} value={hand.volume} aria-label="Volume"
        style={{ "--done": `${hand.volume}%` } as React.CSSProperties} data-spot="volume"
        onPointerDown={(e) => {
          if (by) {
            e.preventDefault();
            refuse(e.currentTarget, by);
          } else held.current = -1;
        }}
        onChange={(e) => {
          const to = Number(e.target.value);
          if (by) return refuse(e.currentTarget, by);
          setVolume(to, held.current === null ? "step" : "held");
          if (held.current !== null) held.current = to;
        }}
        onPointerUp={() => drop(true)} onPointerCancel={() => drop(false)} onBlur={() => drop(false)} />
      <b>{hand.volume}</b>
      {hand.turnedBy && <Flag id={hand.turnedBy} />}
    </>
  );
}

/** The ring's way round, in its own drawing: 270 degrees, open at the bottom. */
const ROUND = "M15.96 64.04A34 34 0 1 1 64.04 64.04";

/** The volume beside the small record: a ring around its number. */
function VolumeRing({ hand }: { hand: Hand }) {
  const { volume, setVolume, turnedBy } = hand;
  const Icon = volume ? Volume2 : VolumeX;
  const at = `rotate(${-135 + volume * 2.7}deg)`;
  return (
    <div className="vol" data-tip="Volume: scroll, or drag up and down" {...useDial(volume, setVolume, { small: true, by: turnedBy })}>
      <svg viewBox="0 0 80 80" aria-hidden="true">
        <path d={ROUND} />
        <path className="full" d={ROUND} pathLength={100} strokeDasharray={`${volume} 200`} />
        <circle cx="40" cy="6" r="6" style={{ transform: at, transformOrigin: "40px 40px" }} />
      </svg>
      <b aria-hidden="true">{volume}</b>
      <Icon aria-hidden="true" size={18} />
      {turnedBy && <Flag id={turnedBy} />}
    </div>
  );
}

/** The record where there is little room. A press shows it large. */
const SmallDisc = ({ hand, show }: { hand: Hand; show: () => void }) => (
  <button type="button" className="disc small" data-spot="record" aria-label="Show the record player" data-tip="Show the record player" onClick={show}>
    <div className={cx("spin", !hand.spins && "still")} key={hand.song?.url}>
      <Face song={hand.song} face={hand.face} calm={hand.landed} />
    </div>
  </button>
);

/** The panel at the side. */
function Panel({ hand, stacked, turn }: Shaped) {
  const jb = useJukebox();
  const { now, next, choices, choose } = useSide();
  const keys = useKeys(hand);
  const menu = useNowMenu();
  const whole = choices.disc === "whole";
  const plays = useRef<HTMLDivElement>(null);
  const buttons = useRef<HTMLDivElement>(null);
  return (
    <>
    <Held hand={hand} keys={keys} buttons={buttons} />
    <section className={cx("left", stacked && "stacked")} aria-label="Now playing" onContextMenu={menu}>
      <div className="deck-top">
        <button type="button" className="btn quiet fold" data-fold aria-label="Hide the player"
          onClick={() => turn({ folded: true, stacked })}>
          <PanelLeftClose aria-hidden="true" size={24} /><span>Hide<em> the player</em></span>
        </button>
        {!stacked && (
          <IconButton icon={Image} tip={whole ? "Picture on the label only" : "Picture on the whole record"} on={whole}
            aria-pressed={whole} onClick={() => choose({ disc: whole ? "label" : "whole" })} />
        )}
        <ToQueue open={stacked} turn={turn} />
      </div>
      {stacked ? <Stack plays={plays} /> : <div className="fit"><RecordPlayer hand={hand} /></div>}
      <div className="title">
        <Rate way="up" />
        {stacked && <SmallDisc hand={hand} show={() => turn({ folded: false, stacked: false })} />}
        <div className="what" aria-live="polite"><Names /><AddedBy /></div>
        {stacked && <VolumeRing hand={hand} />}
        {now ? <IconButton icon={Ellipsis} tip="More for this song" onClick={(e) => menu(e.currentTarget)} /> : <span />}
      </div>
      <Progress hand={hand} />
      <div className="controls" ref={buttons}>
        <Control data-spot="shuffle" icon={Shuffle} word="Shuffle" disabled={keys.cannotShuffle} onClick={jb.shuffle} />
        <Control data-spot="play" main icon={hand.live ? Pause : Play} word={hand.live ? "Pause" : "Play"} disabled={keys.cannotPlay} onClick={hand.toggle} />
        <Control data-spot="next" icon={SkipForward} word="Next" tail=" song" disabled={keys.cannotSkip} onClick={next} />
        <Control data-spot="repeat" icon={keys.LoopIcon} word={keys.loopWord} data-tip={keys.loopTip} on={keys.looping} disabled={!hand.can} onClick={jb.loop} />
      </div>
      {stacked ? <PlayHere place={plays} /> : <Crate place="panel" />}
    </section>
    </>
  );
}

/** The same player folded into one line at the top. */
function Bar({ hand, stacked, turn }: Shaped) {
  const jb = useJukebox();
  const { next } = useSide();
  const keys = useKeys(hand);
  const menu = useNowMenu();
  const word = hand.live ? "Pause" : "Play";
  return (
    <section className="bar" aria-label="Now playing" onContextMenu={menu}>
      <SmallDisc hand={hand} show={() => turn({ folded: false, stacked: false })} />
      <div className="title"><div><Names /></div><AddedBy /></div>
      <div className="keys">
        <IconButton data-spot="shuffle" kind="shuffle" icon={Shuffle} tip="Shuffle" disabled={keys.cannotShuffle} onClick={jb.shuffle} />
        <button type="button" className="go" data-spot="play" aria-label={word} data-tip={word} disabled={keys.cannotPlay} onClick={hand.toggle}>
          {hand.live
            ? <Pause aria-hidden="true" size={30} fill="currentColor" />
            : <Play aria-hidden="true" size={30} fill="currentColor" />}
        </button>
        <IconButton data-spot="next" icon={SkipForward} tip="Next song" disabled={keys.cannotSkip} onClick={next} />
        <IconButton data-spot="repeat" kind="loop" icon={keys.LoopIcon} tip={keys.loopTip} on={keys.looping} disabled={!hand.can} onClick={jb.loop} />
      </div>
      <Progress hand={hand} />
      <div className="loud">
        <Rate way="down" />
        <Volume hand={hand} />
      </div>
      <ToQueue open={false} turn={turn} />
      <button type="button" className="btn unfold" data-fold data-tip="Show the player" aria-label="Show the player"
        onClick={() => turn({ folded: false, stacked })}>
        <Disc3 aria-hidden="true" size={24} /><span>Show player</span>
      </button>
      <Crate place="bar" />
    </section>
  );
}

// ── what do you think of it? ───────────────────────────────────────────

function Rate({ way }: { way: "up" | "down" }) {
  const { state, membersUrl } = useJukebox();
  const track = state.currentTrack;
  const feedback = track && state.trackFeedback?.url === track.url ? state.trackFeedback : null;
  // The bot tells whether the song can be rated; an older one does not.
  if (!track || !feedback || !membersUrl) return <span className="rate-none" />;
  return <Answers key={track.url} way={way} url={track.url} feedback={feedback} membersUrl={membersUrl} />;
}

/** Somebody likes the song: thumbs rise from the button, for all to see. */
function Cheer({ likes }: { likes: number }) {
  const [was, setWas] = useState({ likes, times: 0 });
  // Taken back, there is nothing to cheer.
  if (was.likes !== likes) setWas({ likes, times: was.times + (likes > was.likes ? 1 : 0) });
  if (!was.times) return null;
  return (
    <span className="cheer" key={was.times} aria-hidden="true">
      {[34, 24, 20].map((size, i) => <ThumbsUp key={i} size={size} fill="currentColor" />)}
    </span>
  );
}

/**
 * The like button. Pointed at, it rolls out the other answers, and each of
 * them says what it is. A finger opens it with the first press.
 */
function Answers({ way, url, feedback, membersUrl }: {
  way: "up" | "down";
  url: string;
  feedback: TrackFeedback;
  membersUrl: string;
}) {
  const { serverId, say } = useJukebox();
  const { rating, mine, give } = useVotes(membersUrl, serverId, url, say);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const finger = useRef(false);
  const menu = useSyncExternalStore(watchMenu, menuNow);
  useDismiss(box, open, () => setOpen(false));
  useEffect(() => () => clearTimeout(timer.current), []);
  const soon = (to: boolean, wait: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(to), wait);
  };
  const count = (n: number) => (n ? ` (${n})` : "");
  const all: [TrackVerdict, LucideIcon, string, boolean][] = [
    ["like", ThumbsUp, `I like it${count(feedback.up)}`, mine.value === 1],
    ["dislike", ThumbsDown, `Not for me${count(feedback.down)}`, mine.value === -1],
    ["wrong", VideoOff, feedback.rejected ? "Wrong version. It won't be picked again" : "Wrong version of the song", mine.wrong],
  ];
  if (feedback.canUnfit) {
    all.push(["unfit", Ban, feedback.label ? `Doesn't fit “${feedback.label}”` : "Doesn't fit the playlist", mine.unfit]);
  }
  // Closed, it shows the answer that was given.
  const first = (!open && all.find(([, , , given]) => given)) || all[0];
  const one = ([verdict, Icon, words, given]: (typeof all)[number], i: number) => (
    <button type="button" key={i} data-spot={i ? undefined : "like"} className={cx("icon", given && "on")} style={{ "--i": i } as React.CSSProperties}
      tabIndex={i && !open ? -1 : 0} aria-label={words} aria-pressed={given}
      onClick={() => {
        if (!i && finger.current && !open) return setOpen(true);
        give(verdict, !given);
      }}>
      <Icon aria-hidden="true" size={26} /><span className="say" aria-hidden="true">{words}</span>
    </button>
  );
  const shown = open && !menu;
  return (
    <div className={cx("rate", way, shown && "open")} ref={box} role="group" aria-label="What do you think of this song?"
      onPointerDown={(e) => { finger.current = e.pointerType !== "mouse"; }}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") soon(true, 70); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") soon(false, 260); }}
      onFocus={(e: FocusEvent) => { if (e.target.matches(":focus-visible")) setOpen(true); }}
      onBlur={(e: FocusEvent) => { if (e.relatedTarget && !box.current?.contains(e.relatedTarget)) setOpen(false); }}>
      {one(first, 0)}
      <div className="roll">{all.slice(1).map((answer, i) => one(answer, i + 1))}</div>
      <Cheer likes={feedback.up} />
      <RatingSignIn rating={rating} />
    </div>
  );
}
