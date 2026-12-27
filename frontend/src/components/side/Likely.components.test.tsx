/**
 * "You might like" in the live design: the bot's list on "Add songs" and on
 * "Our taste", what it says when a song was here before or none is left, and
 * that the bot is told what somebody looked at.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogTrack, Track } from "../../types";

vi.mock("../../firebase", () => ({ db: {}, auth: {}, app: {} }));
vi.mock("firebase/auth", () => ({ onAuthStateChanged: () => () => {}, getAuth: vi.fn(), GoogleAuthProvider: vi.fn() }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(), doc: vi.fn(), query: vi.fn(), orderBy: vi.fn(), limit: vi.fn(), where: vi.fn(),
  onSnapshot: () => () => {}, deleteDoc: vi.fn(), increment: vi.fn(), serverTimestamp: vi.fn(),
}));

import { JukeboxContext, type Jukebox, type Song } from "../jukebox/session";
import { Add } from "./Add";
import { SideContext, type Side } from "./context";
import { Queue } from "./Queue";
import { keepFor } from "./tools";
import { Taste } from "./Taste";

const known = (id: number, title: string): CatalogTrack =>
  ({ id, title, artist: `${title} band`, origin: "growth", addedAt: 0, state: "ready", url: `https://youtu.be/${id}`, genres: ["jazz"] });
const tracks = [known(1, "Played"), known(2, "New"), known(3, "Back again")];
const songAt = (index: number): Song =>
  ({ ...tracks[index], artist: tracks[index].artist!, url: tracks[index].url!, thumbnail: "", duration: 200, region: -1, index, tone: 0 });
const DAY = 86_400_000;
const saw = vi.fn();
const add = vi.fn();

function open(what: React.ReactNode, over: Partial<Jukebox> = {}) {
  const jb = {
    serverId: "s1", me: "Ada", state: { queue: [] as Track[], currentTrack: null }, keys: [],
    membersUrl: "https://bot.example/control/members", access: {}, problem: null,
    songs: tracks.map((track) => ({ track, x: 0, y: 0, region: -1, closest: [] })),
    plays: new Map([[0, 6]]), top: [{ id: "h", title: "Played", artist: "Played band", url: "https://youtu.be/1", playCount: 6 }],
    recent: [], playsReady: true, mapReady: true, areas: [], songAt, songOf: () => songAt(0), find: () => 0, add, saw,
    likely: [{ index: 1, because: 0, heard: 0 }, { index: 2, because: 0, heard: Date.now() - 40 * DAY }],
    noLikely: { title: "That was all for now", text: "They come back later." }, ...over,
  } as unknown as Jukebox;
  const side = {
    live: () => jb, now: null, known: () => false, queued: () => false, go: vi.fn(), playSong: vi.fn(), playKey: vi.fn(),
    find: { text: "", set: vi.fn(), focus: vi.fn() },
  } as unknown as Side;
  return render(
    <JukeboxContext.Provider value={jb}><SideContext.Provider value={side}>{what}</SideContext.Provider></JukeboxContext.Provider>,
  );
}
const show = (chip: string) => fireEvent.click(screen.getByRole("button", { name: chip }));
let visit = 0;
const rows = (name: string) => within(screen.getByRole("list", { name })).getAllByRole("listitem").map((li) => li.textContent);

beforeEach(() => {
  keepFor(`visit ${++visit}`);
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe("songs you might like", () => {
  it("say when they were here last, on Add songs", () => {
    open(<Add />);
    const [fresh, back] = rows("You might like");
    expect(fresh).toContain("New band");
    expect(fresh).not.toContain("played");
    expect(back).toContain("Back again band, played 40 days ago");
  });

  it("leave out what waits in the queue already", () => {
    open(<Add />, { state: { queue: [{ url: "https://youtu.be/2" }], currentTrack: null } as never });
    expect(rows("You might like")).toHaveLength(1);
  });

  it("are told to the bot once somebody had time to look at them", () => {
    open(<Add />);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(saw).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1_500));
    expect(saw).toHaveBeenCalledExactlyOnceWith([1, 2]);
  });

  it("are not taken for seen while other songs are shown", () => {
    open(<Add />);
    show("Most played");
    act(() => void vi.advanceTimersByTime(10_000));
    expect(saw).not.toHaveBeenCalled();
  });

  it("are changed for others with a press, where the bot can do that", async () => {
    open(<Add />);
    expect(screen.queryByRole("button", { name: "Show other songs" })).toBeNull();
    cleanup();
    const say = vi.fn();
    const renew = vi.fn(async () => "new" as "new" | "none" | "failed");
    open(<Add />, { renew, say });
    const press = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: "Show other songs" })));
    await press();
    expect(renew).toHaveBeenCalledOnce();
    expect(say).not.toHaveBeenCalled();
    renew.mockResolvedValueOnce("none");
    await press();
    expect(say).toHaveBeenCalledWith("There are no other songs right now. Try again another day.");
    renew.mockResolvedValueOnce("failed");
    await press();
    expect(say).toHaveBeenLastCalledWith("Other songs could not be fetched. Try again in a moment.");
  });

  it("say why, or when they were here last, on Our taste", () => {
    open(<Taste />);
    show("You might like");
    expect(screen.getByText("Like Played, 6 plays here. Both jazz")).toBeInTheDocument();
    expect(screen.getByText("Like Played, 6 plays here. Last played here 40 days ago")).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(2_500));
    expect(saw).toHaveBeenCalledExactlyOnceWith([1, 2]);
  });

  it("say that more will come when all were taken", () => {
    const { unmount } = open(<Add />, { likely: [] });
    expect(screen.getByText("That was all for now")).toBeInTheDocument();
    expect(screen.getByText("They come back later.")).toBeInTheDocument();
    unmount();
    open(<Taste />, { likely: [] });
    show("You might like");
    expect(screen.getByText("That was all for now. They come back later.")).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(10_000));
    expect(saw).not.toHaveBeenCalled();
  });

  it("are offered on an empty queue, without the one that plays", () => {
    open(<Queue />, { state: { queue: [], currentTrack: { url: "https://youtu.be/3" } } as never });
    act(() => screen.getByRole("button", { name: "Add 1 song you might like" }).click());
    expect(add.mock.calls[0][0]).toMatchObject([{ title: "New" }]);
  });
});
