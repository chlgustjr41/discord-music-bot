/** The floating panel with everything about a song of the map. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogTrack } from "../../types";
import { JukeboxContext, type Jukebox } from "../jukebox/session";
import { SideContext, type Side } from "./context";
import { closeMenu, openMenu } from "./menus";

vi.mock("../../firebase", () => ({ db: {}, auth: {}, app: {} }));
vi.mock("firebase/auth", () => ({ onAuthStateChanged: () => () => {}, getAuth: vi.fn(), GoogleAuthProvider: vi.fn() }));

import { SongFull } from "./SongFull";

const known = (id: number, title: string, more: Partial<CatalogTrack> = {}): CatalogTrack => ({
  id, title, artist: `${title} band`, origin: "playlist", addedAt: 0, state: "ready", described: true,
  url: `https://www.youtube.com/watch?v=${title.padEnd(11, "0")}`, ...more,
});
const tracks = [
  known(1, "Rain", {
    about: "Soft piano over slow drums. It is about waiting for someone; the end is hopeful.",
    genres: ["ballad", "k-pop"], moods: ["calm", "wistful"], language: "Korean", released: "2019-11-18", year: 2019, duration: 218,
  }),
  known(2, "Snow"), known(3, "Wind"), known(4, "Fog"), known(5, "Sun", { state: "missing", url: undefined, origin: "growth" }),
];
const songs = tracks.map((track, i) => ({
  track, x: 0, y: 0, region: i ? -1 : 0,
  closest: i ? [] : [1, 2, 3, 4].map((index) => ({ index, similarity: 0.9, sound: true })),
}));
const calls = { pick: vi.fn(), more: vi.fn(), close: vi.fn(), add: vi.fn(), play: vi.fn() };
const songAt = (i: number) => ({ title: tracks[i].title, artist: tracks[i].artist, url: tracks[i].url, region: songs[i].region });
const show = (index: number, queued = false) => (
  <JukeboxContext value={{ songs, songAt, areas: ["Slow songs"], plays: new Map([[0, 3]]), connected: true, add: calls.add } as unknown as Jukebox}>
    <SideContext value={{ playSong: calls.play, queued: () => queued } as unknown as Side}>
      <SongFull index={index} pick={calls.pick} more={calls.more} close={calls.close} />
    </SideContext>
  </JukeboxContext>
);
const button = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(() => Object.values(calls).forEach((f) => f.mockClear()));
afterEach(() => {
  act(() => closeMenu(false));
  cleanup();
});

describe("all about a song of the map", () => {
  it("tells everything that is known, none of it cut short", () => {
    render(show(0));
    expect(screen.getByRole("dialog", { name: "All about Rain" })).toHaveFocus();
    expect(screen.getByText(/Soft piano over slow drums\..*the end is hopeful\./)).toBeInTheDocument();
    const facts = [...document.querySelectorAll(".pairs > div")].map((row) => [...row.children].map((x) => x.textContent).join(": "));
    expect(facts).toEqual([
      "Kind of music: Slow songs", "Genres: Ballad, k-pop", "Mood: Calm, wistful", "Language: Korean",
      "Released: November 18, 2019", "Length: 3:38", "Played here: 3 times", "Came from: A request for an AI playlist",
    ]);
    expect(within(screen.getByRole("list")).getAllByRole("button")).toHaveLength(4);
  });

  it("leaves out what is not known, and says what is missing", () => {
    render(show(4));
    expect(screen.getByText("Not found on YouTube.")).toBeInTheDocument();
    expect(screen.queryByText("Language")).toBeNull();
    expect(button("Play now")).toBeDisabled();
    expect(button("Add to the queue")).toBeDisabled();
  });

  it("plays it, adds it, and goes on to one that sounds like it", () => {
    render(show(0));
    fireEvent.click(button("Play now"));
    fireEvent.click(button("Add to the queue"));
    fireEvent.click(button(/^Fog/));
    expect(calls.play).toHaveBeenCalledTimes(1);
    expect(calls.add).toHaveBeenCalledTimes(1);
    expect(calls.pick).toHaveBeenCalledWith(3);
  });

  it("says when it waits in the queue already", () => {
    render(show(0, true));
    expect(button("In the queue")).toBeDisabled();
  });

  it("starts each song at its top, with the keys in the panel", () => {
    const { rerender } = render(show(0));
    button(/^Snow/).focus();
    const before = document.querySelector(".body");
    rerender(show(1));
    expect(document.querySelector(".body")).not.toBe(before);
    expect(screen.getByRole("dialog", { name: "All about Snow" })).toHaveFocus();
  });

  it("closes on Escape, but not while a menu is open over it", () => {
    render(show(0));
    act(() => openMenu(button("More for this song"), { label: "More", items: [] }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(calls.close).not.toHaveBeenCalled();
    act(() => closeMenu(false));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(calls.close).toHaveBeenCalledTimes(1);
  });
});
