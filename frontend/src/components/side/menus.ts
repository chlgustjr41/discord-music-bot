import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { Song } from "../jukebox/session";

/** One line of a menu. What it does runs later than the menu was opened: go
 *  through `live()` (see context.ts) for anything that changes the queue. */
export interface Choice {
  icon?: LucideIcon;
  /** A dot in the colour of an area of the map, instead of an icon. */
  dot?: number;
  text: string;
  note?: string | number;
  run?: () => void;
  /** Opens these in its place. */
  items?: Line[];
  off?: boolean;
  /** One of several, of which this one holds (or not). */
  on?: boolean;
  kind?: "danger";
}
export type Line = Choice | "-" | false | null | undefined;

export interface Menu {
  label: string;
  /** The song it is about. */
  head?: { song?: Pick<Song, "url" | "thumbnail">; title: string; note: string };
  /** A menu of things to do … */
  items?: Line[];
  /** … or a panel, drawn by itself: give a component, so that it stays current. */
  view?: () => ReactNode;
  kind?: string;
  /** Escape was pressed, which also closes it. */
  onEscape?: () => void;
}

export interface Opened extends Menu {
  under: Element | null;
  x: number;
  y: number;
  from: Element | null;
}

let menu: Opened | null = null;
const watchers = new Set<() => void>();
const put = (next: Opened | null) => {
  menu = next;
  watchers.forEach((tell) => tell());
};

export const watchMenu = (tell: () => void) => {
  watchers.add(tell);
  return () => void watchers.delete(tell);
};
export const menuNow = () => menu;

type At = Element | { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void };

/** Opens a menu under an element, or where the pointer is. Opening it under
 *  the same element again closes it. */
export function openMenu(at: At, next: Menu): void {
  const el = at instanceof Element ? at : null;
  if (!(at instanceof Element)) {
    at.preventDefault?.();
    at.stopPropagation?.();
  }
  if (el && menu?.under === el) return closeMenu();
  const active = document.activeElement;
  put({
    ...next, under: el,
    x: at instanceof Element ? 0 : at.clientX,
    y: at instanceof Element ? 0 : at.clientY,
    from: el ?? (active === document.body ? null : active),
  });
}

export function closeMenu(refocus = true): void {
  const was = menu;
  if (!was) return;
  put(null);
  if (refocus && was.from?.isConnected) (was.from as HTMLElement).focus({ preventScroll: true });
}
