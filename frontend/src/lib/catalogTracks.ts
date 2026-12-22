/**
 * The catalog's songs on the dashboard: reading the bot's pages, and the
 * wording and filters of the list (CatalogTracks.tsx). Pure — no Firestore.
 */

import type { CatalogTrack } from "../types";

export const RECENT_DAYS = 7;

export type TrackFilter = "all" | "recent" | "people" | "growth";

export const TRACK_FILTERS: { id: TrackFilter; label: string }[] = [
  { id: "all", label: "All songs" },
  { id: "recent", label: "Added this week" },
  { id: "people", label: "Added by people" },
  { id: "growth", label: "Added by growth jobs" },
];

/** The index's page list; anything that is not one is dropped. */
export function parsePages(value: unknown): { id: string; hash: string }[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (p): p is { id: string; hash: string } =>
      typeof p?.id === "string" && typeof p?.hash === "string",
  );
}

/** One page's songs. A page that cannot be read is empty, not an error. */
export function parsePage(json: unknown): CatalogTrack[] {
  if (typeof json !== "string") return [];
  try {
    const rows: unknown = JSON.parse(json);
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((r) => typeof r?.id === "number" && typeof r?.title === "string")
      .map((r) => ({ ...r, addedAt: Number(r.addedAt) || 0 }) as CatalogTrack);
  } catch {
    return [];
  }
}

const byGrowth = (track: CatalogTrack) => track.origin === "growth";

export function inFilter(track: CatalogTrack, filter: TrackFilter, now: number): boolean {
  switch (filter) {
    case "all":
      return true;
    case "recent":
      return track.addedAt >= now - RECENT_DAYS * 86_400;
    case "growth":
      return byGrowth(track);
    case "people":
      return !byGrowth(track);
  }
}

/** Every word typed appears somewhere in what is known about the song. */
export function matchesSearch(track: CatalogTrack, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = [
    track.title,
    track.artist,
    track.about,
    track.language,
    track.released ?? track.year,
    ...(track.genres ?? []),
    ...(track.moods ?? []),
  ]
    .join(" ")
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

export function originText(track: CatalogTrack): string {
  switch (track.origin) {
    case "growth":
      return "Growth job";
    case "play":
      return "Person · asked for by name";
    default:
      return "Person · AI playlist request";
  }
}

export function durationText(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

/** "3:38 · 2019-11-18 · Korean · 4 plays": only what is known. */
export function factsText(track: CatalogTrack): string {
  const { duration, released, year, language, plays, up, down } = track;
  return [
    duration ? durationText(duration) : "",
    released || (year ? String(year) : ""),
    language ?? "",
    plays ? `${plays.toLocaleString("en-US")} ${plays === 1 ? "play" : "plays"}` : "",
    up ? `${up} 👍` : "",
    down ? `${down} 👎` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What is still missing about a song, or "" when nothing is. */
export function stateText(track: CatalogTrack): string {
  switch (track.state) {
    case "waiting":
      return "Not looked up on YouTube yet";
    case "missing":
      return "Not found on YouTube";
    case "rejected":
      return "Link marked as the wrong version";
    default:
      return track.described ? "" : "Not described yet";
  }
}

/** The song's link, if it is one a browser may be sent to. */
export function safeTrackUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}
