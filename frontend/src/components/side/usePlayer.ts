import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { TAIL } from "../../lib/jukebox";
import { useElapsed, useJukebox, type Song } from "../jukebox/session";
import { handNow, watchHand } from "./carry";
import { useSide, type DiscFace } from "./context";
import { armBy, armNow, dialBy, dialNow, share, unshare, watchGuests } from "./live";
import type { How } from "./useDial";

// ── the arm and the record, in numbers ─────────────────────────────────

/** The arm's angles: off the record, at its rim, and where the songs end. */
export const ARM_REST = 14;
const START = 23.2;
const END = 47.4;
/** Let go before this, and it is off the record. */
export const ARM_OFF = START - 4;
export const armAt = (done: number) => START + (END - START) * Math.max(0, Math.min(1, done));

/** The arm in the reader's hand, at this angle. */
export function heldArm(angle: number): Hold {
  const arm = Math.max(ARM_REST, Math.min(END, angle));
  return { arm, off: arm < ARM_OFF, done: Math.max(0, Math.min(1, (arm - START) / (END - START))) };
}

/** One turn of the record goes on by this many seconds. */
const TURN_SECONDS = 30;
/** Where turning the record by `sum` degrees leads. It stops turning at the ends of the song. */
export function turnedTo(from: number, sum: number, length: number): { pos: number; sum: number } {
  const pos = Math.max(0, Math.min(Math.max(0, length - TAIL), from + (sum / 360) * TURN_SECONDS));
  return { pos, sum: ((pos - from) / TURN_SECONDS) * 360 };
}

// ── the reader's hand on the player ────────────────────────────────────

/** What is held shows here until it is let go: the room hears one jump, not fifty. */
export interface Hold {
  /** The arm's angle, when it is the arm that is held. */
  arm?: number;
  /** Lifted off the record: letting go pauses. */
  off?: boolean;
  /** The share of the song that letting go leads to. */
  done: number;
}
export type Drop = "press" | "arm" | "record" | "cancel";

export interface Hand {
  song: Song | undefined;
  face: DiscFace;
  /** The bot can be told to do something. */
  can: boolean;
  /** A song sounds (or is about to). */
  live: boolean;
  spins: boolean;
  /** The arm is on the record. */
  down: boolean;
  seekable: boolean;
  /** The reader put this record on by hand just now. */
  landed: boolean;
  length: number;
  pos: number;
  done: number;
  hold: Hold | null;
  /** It is somebody else who holds it: it glides after what is heard of them. */
  led: boolean;
  /** Who that is, and who is turning the volume; "" for nobody else. */
  ledBy: string;
  turnedBy: string;
  put: (hold: Hold) => void;
  drop: (how: Drop) => void;
  toggle: () => void;
  /** The slider is moved; null lets go of it without going there. */
  slide: (seconds: number | null) => void;
  slid: () => void;
  volume: number;
  /** The room hears it when the hand lets go; null takes it back. */
  setVolume: (value: number | null, how: How) => void;
}

/** All the player's state, whichever of its two shapes it has. */
export function usePlayer(): Hand {
  const jb = useJukebox();
  const { now, choices } = useSide();
  const { changing, landed } = useSyncExternalStore(watchHand, handNow);
  const { state } = jb;
  const track = now && !now.waiting ? state.currentTrack : null;
  const can = jb.connected && !jb.resetting;
  const playing = !!track && !state.isPaused && can;
  const length = track?.duration ?? now?.song.duration ?? 0;
  const seekable = !!track && can && length > 0;
  const gone = useElapsed(track, !playing);

  const [own, setHold] = useState<Hold | null>(null);
  const arm = useSyncExternalStore(watchGuests, armNow);
  const led = !own && !!arm && !!track;
  const ledBy = useSyncExternalStore(watchGuests, armBy);
  const turnedBy = useSyncExternalStore(watchGuests, dialBy);
  const hold: Hold | null = own ?? (led
    ? { done: arm.value, ...(arm.arm >= 0 ? { arm: arm.arm, off: arm.arm < ARM_OFF } : {}) }
    : null);
  const held = useRef<Hold | null>(null);
  // Where the reader just sent the song, shown until the bot confirms it.
  const [sent, setSent] = useState<{ at: number; sign: string } | null>(null);
  const [slide, setSlide] = useState<{ at: number; sign: string } | null>(null);
  const sign = track ? `${track.url}\u0000${track.startedAt}` : "";
  // One that was begun on the last song means nothing to this one.
  const sliding = slide?.sign === sign ? slide.at : null;
  const most = Math.max(0, length - TAIL);
  const pos = Math.min(
    length || Infinity,
    hold && !hold.off ? Math.min(most, hold.done * length) : sliding ?? (sent?.sign === sign ? sent.at : null) ?? gone,
  );
  const seekTo = (seconds: number) => {
    const at = Math.max(0, Math.min(most, seconds));
    setSent({ at, sign });
    jb.seek(at);
  };

  // The dial is turned here and sent once the hand lets go: the room hears one
  // change of volume, not one for every degree. A wheel and a key have no
  // letting go: there it is sent once they rest.
  // Everyone else sees it turn all the while.
  const [volume, setVolume] = useState<number | null>(null);
  const heard = useSyncExternalStore(watchGuests, dialNow);
  const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resting.current), []);
  const turnVolume: Hand["setVolume"] = (value, how) => {
    clearTimeout(resting.current);
    if (value === null) {
      setVolume(null);
      return unshare();
    }
    const v = Math.max(0, Math.min(100, Math.round(value)));
    setVolume(v);
    const apply = () => {
      jb.setVolume(v);
      share({ kind: "dial", value: v }, true);
      // Let the bot's answer arrive before the dial follows the room again.
      resting.current = setTimeout(() => setVolume(null), 1500);
    };
    if (how === "done") return apply();
    share({ kind: "dial", value: v });
    if (how === "step") resting.current = setTimeout(apply, 350);
  };

  // While the bot is fetching the song there is nothing to pause yet.
  const toggle = () => {
    if (!now?.waiting) jb.toggle();
  };
  return {
    song: now?.song, face: choices.disc, can, seekable, length, pos,
    live: playing || (!!now?.waiting && can),
    spins: playing && !hold && !changing,
    down: playing && !changing,
    landed: !!now && landed === now.song.url,
    done: length > 0 ? pos / length : 0,
    hold, led, ledBy: led ? ledBy : "", turnedBy: volume === null ? turnedBy : "",
    put: (h) => {
      held.current = h;
      setHold(h);
      share({ kind: "arm", value: h.done, arm: h.arm ?? -1 });
    },
    drop: (how) => {
      const h = held.current;
      held.current = null;
      setHold(null);
      if (how === "press") return toggle();
      if (!h) return;
      if (how === "cancel") return unshare();
      share({ kind: "arm", value: h.done, arm: h.arm ?? -1 }, true);
      if (h.off) {
        if (playing) jb.toggle();
        return;
      }
      if (seekable) seekTo(h.done * length);
      if (how === "arm" && !playing) toggle();
    },
    toggle,
    slide: (seconds) => {
      setSlide(seconds === null ? null : { at: seconds, sign });
      if (seconds === null) unshare();
      else if (length > 0) share({ kind: "arm", value: seconds / length, arm: -1 });
    },
    slid: () => {
      if (sliding !== null) {
        if (length > 0) share({ kind: "arm", value: sliding / length, arm: -1 }, true);
        seekTo(sliding);
      }
      setSlide(null);
    },
    volume: volume ?? heard ?? state.volume ?? 0,
    setVolume: turnVolume,
  };
}
