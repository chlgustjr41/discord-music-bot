import type { ReactNode } from "react";
import { ArrowUpToLine, Map as MapIcon, Play, Plus } from "lucide-react";
import type { MenuItem } from "./kit";
import type { Item, Jukebox, Song } from "./session";

/** The name over the door when the server's own is not known. */
export const HOUSE = "Jacky";
export const TITLE = `${HOUSE} Radio`;

/** A list of songs under one name: a row of the racks, a playlist, an answer. */
export interface Rack {
  id: string;
  /** Changes when the list is another one, though the id stays ("all" of another area). */
  key?: string;
  label: string;
  items: Item[];
  /** More to do with one of its songs. */
  extra?: (item: Item) => MenuItem[];
  /** Shown after the last strip on a phone. */
  after?: ReactNode;
}

/** One for each area colour; teal is kept for what is chosen or live. */
export const AREA_COLOURS = ["#b6b4dc", "#d92bbd", "#6c63ff", "#ffd93d", "#ff6b6b"];
export const NO_AREA = "#6f7193";
export const colourOf = (song: Pick<Song, "tone">) => AREA_COLOURS[song.tone] ?? NO_AREA;

/** The class that gives a strip its area's colour. */
export const toneClass = (song: Pick<Song, "tone">) => `r${song.tone < 0 ? "x" : song.tone}`;

/** Everything one can do with a song, for its "more" menu. */
export function songItems(jb: Jukebox, song: Song, extra: MenuItem[] = []): MenuItem[] {
  return [
    { icon: Plus, text: "Add to queue", run: () => jb.add(song) },
    { icon: ArrowUpToLine, text: "Play next", run: () => jb.add(song, "next") },
    { icon: Play, text: "Play now", run: () => jb.add(song, "now"), off: !jb.connected },
    song.index >= 0 && "-",
    song.index >= 0 && { icon: MapIcon, text: "Show on the map", run: () => jb.go("map", { song }) },
    ...extra,
  ];
}
