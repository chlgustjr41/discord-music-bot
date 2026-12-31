import { createContext, useContext } from "react";
import type { Participant } from "../../lib/presence";
import type { Way } from "../../lib/together";
import type { Listed } from "../jukebox/playlistData";
import type { Jukebox, Song } from "../jukebox/session";

/** What the right side shows. A playlist's page is "list:" and its id. */
export type Page =
  | "queue" | "add" | "playlists" | "map" | "taste" | "more"
  | "happened" | "finding" | "settings"
  | `list:${string}`;

/** The song on the player. */
export interface Now {
  song: Song;
  by: string | undefined;
  /** It was asked for, and the bot has not begun it yet. */
  waiting: boolean;
}

export type Look = "dark" | "light";
/** Where the song's picture is on the record. */
export type DiscFace = "label" | "whole";
export interface Choices {
  look: Look;
  size: number;
  disc: DiscFace;
}

export interface Find {
  text: string;
  /** `caret` is where in it one is typing. */
  set: (text: string, caret?: number) => void;
  focus: () => void;
  way: Way;
  look: (way: Way) => void;
  caret: number;
  /** Whose words these are: an id as in the presence row, "" for one's own. */
  by: string;
  /** They are typing now. */
  live: boolean;
}

export interface Side {
  /** The session as it is at this moment. For whatever runs later than the
   *  press that led to it, as after a menu or a movement: the queue may have
   *  changed by then. */
  live: () => Jukebox;
  lists: Listed[];
  /** The playlists as they are at this moment. */
  liveLists: () => Listed[];
  listsLoaded: boolean;
  listsFailed: boolean;
  /** The server has had this song before. */
  known: (song: Song) => boolean;
  /** It waits in the queue. */
  queued: (song: Song) => boolean;

  now: Now | null;
  playSong: (song: Song) => void;
  /** Shows a song on the player ahead of the bot, which was told of it. */
  expect: (song: Song, by: string | undefined) => void;
  /** Plays a song of the queue. */
  playKey: (key: string) => void;
  next: () => void;

  /** The search above the tabs. What it finds is on "Add songs". */
  find: Find;
  /** Somebody else opened the page that is open. */
  led: boolean;
  /** The page is everybody's together, or this reader's own. */
  together: { on: boolean; flip: () => void };
  /** The queue is open in the player, in place of the record. */
  stacked: boolean;
  go: (to: Page, more?: { song?: Song }) => void;
  /** Shows how an AI playlist was made. */
  how: (id: string) => void;

  /** Who has the page open, and which of them is this browser. */
  people: Participant[];
  selfId: string | null;

  choices: Choices;
  choose: (choice: Partial<Choices>) => void;
}

export const SideContext = createContext<Side | null>(null);

export function useSide(): Side {
  const side = useContext(SideContext);
  if (!side) throw new Error("useSide is used outside of the Side by side dashboard");
  return side;
}
