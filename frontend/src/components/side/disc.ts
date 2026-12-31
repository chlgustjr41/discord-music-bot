import { nth } from "../../lib/hands";
import type { Song } from "../jukebox/session";
import type { Held, Zone } from "./carry";
import { moveOf, type DiscGuest } from "./live";

/** The record in a hand, whoever's it is. */
export interface Disc {
  id: string;
  song: Pick<Song, "title" | "artist" | "url" | "thumbnail">;
  zone: Zone;
  to: number;
  /** Where it was taken from in the queue; -1 for a song from elsewhere. */
  from: (keys: string[]) => number;
  done: boolean;
  filed: boolean;
  /** It can go in the queue. */
  keeps: boolean;
  guest: DiscGuest | null;
}
/** In somebody else's hand it is shown only over the player: see `isDisc`. */
const zoneOf = (zone: DiscGuest["signal"]["zone"]): Zone => (zone === "list" ? "out" : zone);
export const discOf = (of: Held | DiscGuest): Disc =>
  "signal" in of
    ? { ...of.signal, id: moveOf(of), zone: zoneOf(of.signal.zone), from: () => of.signal.from, filed: of.filed, keeps: true, guest: of }
    : {
        id: String(of.id), song: of.what.song, zone: of.zone, to: of.to, done: of.done, filed: of.filed, keeps: of.what.keeps, guest: null,
        from: (keys) => (of.what.key === undefined ? -1 : keys.indexOf(of.what.key)),
      };

/** The place `at` in a queue of `others` songs besides it, in words. */
export const placeIn = (at: number, others: number) =>
  at === 0 ? "Plays next" : at === others ? "Last in line" : `${nth(at + 1)} in line`;
