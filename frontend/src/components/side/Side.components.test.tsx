/**
 * The dashboard's third design, whole: what each press writes to the document
 * that the bot reads, what is asked before something is lost, and what a
 * reader is told. Driven against a small stand-in for the database.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerState, Track } from "../../types";

type Data = Record<string, unknown>;
const fake = vi.hoisted(() => ({
  /** Documents by path. */
  docs: new Map<string, Record<string, unknown>>(),
  watchers: new Set<() => void>(),
  online: { status: "idle", results: [] as unknown[] } as Record<string, unknown>,
  /** What the bot was asked to look for. */
  asked: "",
  people: [] as Record<string, unknown>[],
}));
const SERVER = "servers/s1";
const change = (path: string, data: Data | null) => {
  if (data) fake.docs.set(path, data);
  else fake.docs.delete(path);
  fake.watchers.forEach((tell) => tell());
};

vi.mock("../../firebase", () => ({ db: {}, auth: {}, app: {} }));
vi.mock("firebase/firestore", () => {
  const snapOf = (path: string) => ({
    id: path.split("/").pop(), exists: () => fake.docs.has(path), data: () => fake.docs.get(path), metadata: { hasPendingWrites: false },
  });
  const inside = (path: string) => [...fake.docs.keys()].filter((k) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes("/"));
  const tell = () => fake.watchers.forEach((f) => f());
  const put = async (ref: { path: string }, data: Data) => {
    fake.docs.set(ref.path, { ...fake.docs.get(ref.path), ...data });
    tell();
  };
  const at = (_db: unknown, ...path: string[]) => ({ path: path.join("/") });
  return {
    collection: at, doc: at, query: (ref: unknown) => ref, orderBy: vi.fn(), limit: vi.fn(), where: vi.fn(),
    onSnapshot: (ref: { path: string }, next: (snap: unknown) => void) => {
      const send = () =>
        next(ref.path.split("/").length % 2 ? { docs: inside(ref.path).map(snapOf), forEach: (f: (d: unknown) => void) => inside(ref.path).map(snapOf).forEach(f) } : snapOf(ref.path));
      fake.watchers.add(send);
      send();
      return () => fake.watchers.delete(send);
    },
    getDoc: async (ref: { path: string }) => snapOf(ref.path),
    getDocs: async (ref: { path: string }) => ({ docs: inside(ref.path).map(snapOf) }),
    setDoc: put, updateDoc: put, addDoc: async (ref: { path: string }, data: Data) => put({ path: `${ref.path}/new` }, data),
    deleteDoc: async (ref: { path: string }) => {
      fake.docs.delete(ref.path);
      tell();
    },
    writeBatch: () => {
      const jobs: (() => void)[] = [];
      return {
        set: (ref: { path: string }, data: Data) => jobs.push(() => fake.docs.set(ref.path, data)),
        delete: (ref: { path: string }) => jobs.push(() => fake.docs.delete(ref.path)),
        commit: async () => {
          jobs.forEach((job) => job());
          tell();
        },
      };
    },
    increment: (n: number) => n, serverTimestamp: () => new Date(), runTransaction: vi.fn(), arrayUnion: vi.fn(),
  };
});
vi.mock("firebase/auth", () => ({ onAuthStateChanged: () => () => {}, getAuth: vi.fn(), GoogleAuthProvider: vi.fn() }));
vi.mock("../../hooks/useAuth", () => ({
  useAuth: () => ({ user: null, loading: false, error: null, signInWithGoogle: vi.fn(), logout: vi.fn() }),
}));
vi.mock("../../lib/identity", async (real) => ({
  ...(await real<typeof import("../../lib/identity")>()),
  getIdentityName: () => "Ada", useIdentity: () => ({ name: "Ada", nickname: "Ada", named: true, accountName: "" }),
}));
vi.mock("../../lib/social", () => ({
  bumpMemberStat: vi.fn(),
  addTracksToQueue: async (_id: string, tracks: Track[]) => {
    const server = fake.docs.get("servers/s1")!;
    fake.docs.set("servers/s1", { ...server, queue: [...(server.queue as Track[]), ...tracks] });
    fake.watchers.forEach((f) => f());
  },
}));
vi.mock("../jukebox/useOnline", () => ({
  useOnline: (q: string) => {
    fake.asked = q;
    return q ? fake.online : { status: "idle", results: [] };
  },
}));

import { Side } from "./Side";
import { closeMenu } from "./menus";
import { findSpot, placeOf } from "./spots";
import { keepFor } from "./tools";

const track = (title: string, requestedBy = "Milo"): Track =>
  ({ title, artist: `${title} band`, url: `https://www.youtube.com/watch?v=${title.padEnd(11, "0")}`, thumbnail: "", duration: 200, requestedBy });
const queue = () => (fake.docs.get(SERVER)!.queue as Track[]).map((t) => t.title).join(" ");
const server = () => fake.docs.get(SERVER) as unknown as ServerState;
const onEnd = vi.fn();
const onTurn = vi.fn(async () => {});

const person = (uid: string, name: string, focused: boolean) => ({ uid, name, photoURL: null, focused, updatedAt: 0, color: "" });

/** The page with the document behind it, as the dashboard holds it. */
function Page() {
  const [, again] = useState(0);
  useState(() => fake.watchers.add(() => again((n) => n + 1)));
  return (
    <MemoryRouter>
      <Side serverId="s1" sessionCode="ABC123" state={{ ...server() }} selfId="u1" resetting={false} exiting={false} log={[]}
        people={fake.people as never}
        onReset={vi.fn()} onEnd={onEnd} onTurn={onTurn} onNearTurn={vi.fn()} />
    </MemoryRouter>
  );
}
function open(songs = ["one", "two", "six"], over: Partial<ServerState> = {}) {
  change(SERVER, {
    sessionCode: "ABC123", serverName: "Rooftop", voiceChannelName: "Lounge", voiceChannelId: "1", isPaused: false,
    loopMode: "off", volume: 50, currentTrack: { ...track("now"), startedAt: "t0" },
    queue: songs.map((t, i) => track(t, i ? "Milo" : "Ada")), ...over,
  });
  return render(<Page />);
}
const press = async (what: HTMLElement) => {
  await act(async () => void fireEvent.click(what));
};
const button = (name: string | RegExp, where: ReturnType<typeof within> | typeof screen = screen) => where.getByRole("button", { name });
const tab = (name: string) => press(within(screen.getByRole("navigation", { name: "Pages" })).getByRole("button", { name }));
const row = (name: RegExp) => screen.getByRole("listitem", { name });
const menuFor = async (el: HTMLElement) => {
  await act(async () => void fireEvent.contextMenu(el));
};
const choose = (name: string | RegExp) => press(screen.getByRole("menuitem", { name }));
const song = () => within(screen.getByRole("region", { name: "Now playing" })).getByRole("heading", { level: 2 });

beforeEach(() => {
  // A tab stays as one left it, for as long as the session lasts.
  keepFor("");
  fake.docs.clear();
  fake.watchers.clear();
  fake.online = { status: "idle", results: [] };
  fake.people = [person("u1", "Ada", true), person("u2", "Milo", false)];
  localStorage.clear();
  onEnd.mockClear();
  onTurn.mockClear();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("up next", () => {
  it("lists the songs with who added them, and says Me to that person", () => {
    open();
    expect(row(/^one, one band, added by Me/)).toHaveTextContent("Added by Me");
    expect(row(/^two/)).toHaveTextContent("Added by Milo");
    expect(document.body.textContent).not.toMatch(/asked for|\d:\d\d [AP]M/);
  });
  it("removes a song, and Undo brings it back", async () => {
    open();
    await press(button("Remove two"));
    await waitFor(() => expect(queue()).toBe("one six"));
    await press(button("Undo"));
    expect(queue()).toBe("one two six");
  });
  it("offers the rest with a right-click", async () => {
    open();
    await menuFor(row(/^six/));
    await choose("Play next");
    expect(queue()).toBe("six one two");
    await menuFor(row(/^six/));
    await choose("Move to the end");
    expect(queue()).toBe("one two six");
  });
  it("can be put in order and shortened with the keyboard", async () => {
    open();
    await act(async () => void fireEvent.keyDown(row(/^one/), { key: "ArrowDown", altKey: true }));
    expect(queue()).toBe("two one six");
    await act(async () => void fireEvent.keyDown(row(/^two/), { key: "Delete" }));
    expect(queue()).toBe("one six");
  });
  it("does something with several songs at once", async () => {
    open();
    await press(button("More for the queue"));
    await choose("Choose several");
    await press(row(/^Not chosen: one/));
    await press(row(/^Not chosen: six/));
    // The focus is on the row, so the row says it.
    expect(row(/^Chosen: one/)).toBeInTheDocument();
    expect(screen.getByText("2 songs chosen")).toBeInTheDocument();
    await press(button("Remove these"));
    expect(queue()).toBe("two");
  });
});

describe("the record", () => {
  it("shows a song at once when it is asked for, and the bot's own as soon as that begins", async () => {
    open();
    await press(button("Play six now"));
    expect(song()).toHaveTextContent("six");
    expect(server().currentTrack).toBeNull();
    await act(async () => change(SERVER, { ...fake.docs.get(SERVER), currentTrack: { ...track("live"), startedAt: "t1" } }));
    expect(song()).toHaveTextContent("live");
  });
  it("stops waiting for a bot that does not answer", async () => {
    vi.useFakeTimers();
    open();
    fireEvent.click(button("Play six now"));
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(song()).toHaveTextContent("six");
    await act(async () => void vi.advanceTimersByTime(9000));
    expect(song()).toHaveTextContent("Nothing is playing");
  });
  it("shows the song asked for from a menu that was open since the song before", async () => {
    open();
    await menuFor(row(/^six/));
    await act(async () => change(SERVER, { ...fake.docs.get(SERVER), currentTrack: { ...track("live"), startedAt: "t1" } }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Play now" }));
    expect(song()).toHaveTextContent("six");
  });
  it("forgets a slide that the browser took for a scroll", async () => {
    open();
    const slider = screen.getByRole("slider", { name: "Place in the song" });
    fireEvent.change(slider, { target: { value: "90" } });
    expect(slider).toHaveValue("90");
    fireEvent.pointerCancel(slider);
    await act(async () => void fireEvent.blur(slider));
    expect(slider).not.toHaveValue("90");
    expect(server()).not.toHaveProperty("seekPosition");
  });
  it("does not take a slide over to the next song", async () => {
    open();
    const slider = screen.getByRole("slider", { name: "Place in the song" });
    fireEvent.change(slider, { target: { value: "90" } });
    await act(async () => change(SERVER, { ...fake.docs.get(SERVER), currentTrack: { ...track("live"), startedAt: "t1" } }));
    await act(async () => void fireEvent.blur(slider));
    expect(server()).not.toHaveProperty("seekPosition");
  });
  it("goes to the place where a slide ends", async () => {
    open();
    const slider = screen.getByRole("slider", { name: "Place in the song" });
    fireEvent.change(slider, { target: { value: "90" } });
    await act(async () => void fireEvent.pointerUp(slider));
    expect(server()).toHaveProperty("seekPosition", 90);
  });
  it("folds into a bar, which is remembered", async () => {
    const page = open();
    await press(button(/^Hide the player/));
    expect(button("Show the player")).toBeInTheDocument();
    page.unmount();
    open();
    expect(button("Show the player")).toBeInTheDocument();
  });
  describe("with the queue in its place", () => {
    const player = () => within(screen.getByRole("region", { name: "Now playing" }));
    const stack = () => screen.queryByRole("region", { name: "The queue in the player" });
    const record = () => document.querySelector(".player");

    it("keeps its controls, whatever the lists beside it show", async () => {
      open();
      await tab("Add songs");
      expect(button("Up next, 3 songs", player())).toHaveAttribute("aria-expanded", "false");
      await press(button("Up next, 3 songs", player()));
      expect(button("Up next, 3 songs", player())).toHaveAttribute("aria-expanded", "true");
      expect(within(stack()!).getAllByRole("listitem")).toHaveLength(3);
      expect(record()).toBeNull();
      expect(screen.getByRole("region", { name: "Add songs" })).toBeInTheDocument();
      for (const name of ["Pause", "Next song", "Shuffle", "Repeat"]) expect(button(name, player())).toBeInTheDocument();
      expect(player().getByRole("slider", { name: "Volume" })).toHaveAttribute("aria-valuenow", "50");
      expect(player().getByRole("slider", { name: "Place in the song" })).toBeInTheDocument();
      await tab("Playlists");
      expect(stack()).toBeInTheDocument();
      await press(within(stack()!).getByRole("button", { name: "Remove two" }));
      await waitFor(() => expect(queue()).toBe("one six"));
      await press(button("Up next, 2 songs", player()));
      expect(stack()).toBeNull();
      expect(record()).toBeInTheDocument();
    });
    it("opens from the bar as well, and goes back to the record from the small one", async () => {
      open();
      await press(button(/^Hide the player/));
      await press(button("Up next, 3 songs", player()));
      expect(stack()).toBeInTheDocument();
      // Folded and unfolded, it is as one left it.
      await press(button(/^Hide the player/));
      expect(stack()).toBeNull();
      await press(button("Show the player"));
      expect(stack()).toBeInTheDocument();
      await press(button("Show the record player"));
      expect(stack()).toBeNull();
      expect(record()).toBeInTheDocument();
    });
    it("says when nothing waits, and has no number then", async () => {
      open([]);
      await press(button("Up next", player()));
      expect(button("Up next", player())).toHaveTextContent(/^$/);
      expect(stack()).toHaveTextContent("No songs are waiting");
    });
  });
  it("says so when the bot has left, and plays nothing", () => {
    open(["one"], { voiceChannelId: null as never });
    expect(screen.getByRole("alert")).toHaveTextContent("The bot has left the voice channel.");
    expect(button("Play one now")).toBeDisabled();
    expect(within(screen.getByRole("region", { name: "Now playing" })).queryByText(/Added by/)).toBeNull();
  });
});

describe("add songs", () => {
  const search = async (count: number) => {
    change(`${SERVER}/musicHistory/h1`, { ...track("found1"), playCount: 3, addedAt: new Date() });
    open();
    await tab("Add songs");
    fake.online = { status: "done", results: Array.from({ length: count }, (_, i) => track(`found${i}`)) };
    await act(async () => void fireEvent.change(screen.getByRole("searchbox"), { target: { value: "found" } }));
    return within(screen.getByRole("list", { name: "Songs found online" }));
  };
  it("keeps what is found online in one list, a page at a time", async () => {
    const list = await search(20);
    expect(list.getAllByRole("listitem")).toHaveLength(8);
    await press(button("Show more results"));
    expect(list.getAllByRole("listitem")).toHaveLength(16);
    await press(button("Show more results"));
    expect(list.getAllByRole("listitem")).toHaveLength(20);
    expect(screen.queryByRole("button", { name: "Show more results" })).toBeNull();
  });
  it("marks the songs that the server has already", async () => {
    const list = await search(3);
    expect(list.getByRole("listitem", { name: /^found1.*already here/ })).toHaveTextContent("Already here");
    expect(list.getByRole("listitem", { name: /^found2/ })).not.toHaveTextContent("Already here");
  });
  it("adds with the plus, which then says that it is in the queue", async () => {
    const list = await search(3);
    await press(button("Add found2 to the queue"));
    expect(queue()).toBe("one two six found2");
    expect(list.getByRole("listitem", { name: /^found2.*in the queue/ })).toBeInTheDocument();
  });
  it("does not ask the bot again for what it still has", async () => {
    await search(3);
    await tab("Up next");
    fake.asked = "";
    await tab("Add songs");
    expect(within(screen.getByRole("list", { name: "Songs found online" })).getAllByRole("listitem")).toHaveLength(3);
    expect(fake.asked).toBe("");
    await act(async () => void fireEvent.change(screen.getByRole("searchbox"), { target: { value: "other" } }));
    expect(fake.asked).toBe("other");
  });
  describe("with the search above the tabs", () => {
    const field = () => screen.getByRole("searchbox", { name: /Find songs/ });
    const type = (value: string) => act(async () => void fireEvent.input(field(), { target: { value } }));
    const found = () => screen.queryByRole("list", { name: "Songs found online" });
    const here = (name: string) => screen.queryByRole("region", { name });
    beforeEach(() => {
      fake.online = { status: "done", results: [track("found1"), track("found2")] };
    });

    it("goes to what is found from any tab, as soon as one types", async () => {
      open();
      for (const name of ["Up next", "Playlists", "Song map", "Our taste", "More"]) {
        await tab(name);
        await type("");
        expect(here(name)).toBeInTheDocument();
        await type("f");
        expect(here("Add songs")).toBeInTheDocument();
        expect(found()).toBeInTheDocument();
        expect(field()).toHaveValue("f");
      }
    });
    it("keeps what was found on its tab until it is cleared", async () => {
      open();
      await type("found");
      await tab("Playlists");
      expect(here("Playlists")).toBeInTheDocument();
      expect(field()).toHaveValue("found");
      await tab("Add songs");
      expect(found()).toBeInTheDocument();
      await press(button("Clear the search"));
      expect(field()).toHaveValue("");
      expect(field()).toHaveFocus();
      expect(found()).toBeNull();
      expect(here("Add songs")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Clear the search" })).toBeNull();
    });
    it("stays on the tab one is on when it is cleared there, and Enter leads back", async () => {
      open();
      await type("found");
      await tab("Playlists");
      await act(async () => void fireEvent.keyDown(field(), { key: "Enter" }));
      expect(here("Add songs")).toBeInTheDocument();
      await tab("Playlists");
      await press(button("Clear the search"));
      expect(here("Playlists")).toBeInTheDocument();
    });
    it("shows other words from the start of what they find", async () => {
      open();
      await type("found");
      const pane = here("Add songs")!;
      pane.scrollTop = 900;
      await type("found ");
      expect(pane.scrollTop).toBe(900);
      await type("found 2");
      expect(pane.scrollTop).toBe(0);
    });
    it("takes the focus with /", async () => {
      open();
      await tab("Playlists");
      await act(async () => void fireEvent.keyDown(document.body, { key: "/" }));
      expect(field()).toHaveFocus();
      expect(here("Playlists")).toBeInTheDocument();
    });
  });
});

describe("playlists", () => {
  beforeEach(() => {
    change(`${SERVER}/playlists/Trip`, { name: "Trip", tracks: [track("a1"), track("a2")], createdBy: "Ada" });
    change(`${SERVER}/aiPlaylists/Calm`, {
      name: "Calm", tracks: [track("c1")], createdBy: "Milo", prompt: "something calm", topic: "calm", source: "web", log: [],
    });
  });
  const card = (name: string) => screen.getByText(name, { selector: "b" }).closest("button")!;

  it("keeps those made by people apart from those made by the AI", async () => {
    open();
    await tab("Playlists");
    const [ours, made] = [screen.getByText("Our playlists"), screen.getByText("Made by AI")].map((h) => h.closest("section")!);
    expect(ours).toHaveTextContent("Trip2 songs, by Me");
    expect(made).toHaveTextContent("Calm“something calm”");
  });
  it("adds all of one, and takes one song out of it", async () => {
    open();
    await tab("Playlists");
    await press(button("Add all of Trip to the queue"));
    expect(queue()).toBe("one two six a1 a2");
    await press(card("Trip"));
    await menuFor(row(/^a1/));
    await choose("Remove from this playlist");
    expect((fake.docs.get(`${SERVER}/playlists/Trip`)!.tracks as Track[]).map((t) => t.title)).toEqual(["a2"]);
  });
  describe("while others change it", () => {
    const trip = () => (fake.docs.get(`${SERVER}/playlists/Trip`)?.tracks as Track[] | undefined)?.map((t) => t.title).join(" ");
    const hold = async (...songs: string[]) =>
      act(async () => change(`${SERVER}/playlists/Trip`, { name: "Trip", tracks: songs.map((t) => track(t)), createdBy: "Ada" }));

    it("takes out the song of the menu, and nothing that came or went since", async () => {
      open();
      await tab("Playlists");
      await press(card("Trip"));
      await menuFor(row(/^a2/));
      await hold("b0", "a1", "a2", "b3");
      await choose("Remove from this playlist");
      expect(trip()).toBe("b0 a1 b3");
      await hold("b0", "a1", "b3", "b4");
      await press(button("Undo"));
      expect(trip()).toBe("b0 a1 a2 b3 b4");
    });
    it("does not bring back a playlist that was deleted", async () => {
      open();
      await tab("Playlists");
      await press(card("Trip"));
      await menuFor(row(/^a1/));
      await act(async () => change(`${SERVER}/playlists/Trip`, null));
      await choose("Remove from this playlist");
      expect(trip()).toBeUndefined();
      expect(screen.getByText("That playlist is gone")).toBeInTheDocument();
    });
    it("adds the songs it has when its menu is used", async () => {
      open();
      await tab("Playlists");
      await menuFor(card("Trip"));
      await hold("a1", "a2", "b3");
      await choose("Add all to the queue");
      expect(queue()).toBe("one two six a1 a2 b3");
    });
  });
  it("asks before an AI playlist goes, since it cannot come back", async () => {
    open();
    await tab("Playlists");
    await press(card("Calm"));
    await press(button("Delete the playlist"));
    expect(screen.getByRole("alert")).toHaveTextContent("Delete it for everyone?");
    expect(fake.docs.has(`${SERVER}/aiPlaylists/Calm`)).toBe(true);
    await press(button("Delete"));
    await waitFor(() => expect(fake.docs.has(`${SERVER}/aiPlaylists/Calm`)).toBe(false));
  });
  it("does not throw away an edit without asking", async () => {
    open();
    await tab("Playlists");
    await press(card("Trip"));
    await press(button("Edit"));
    await act(async () => void fireEvent.change(screen.getByLabelText("Name of the playlist"), { target: { value: "Trip 2" } }));
    await press(button("Close"));
    expect(screen.getByText("Discard your changes?")).toBeInTheDocument();
    await press(button("Keep editing"));
    expect(screen.getByLabelText("Name of the playlist")).toHaveValue("Trip 2");
  });
});

describe("a playlist being made", () => {
  const build = (over: Data) => ({
    id: "b1", status: "picking", label: "calm playlist", topic: "calm", title: "Calm", source: "web", requestedCount: 5, searched: true,
    basis: [], found: 9, candidates: [], considering: [], picked: [{ title: "a1", artist: "x", thumbnail: "" }], skipped: 0,
    name: "", queued: false, error: "", updatedAt: new Date(), ...over,
  });
  const panel = () => screen.queryByRole("region", { name: "Playlist being made" });
  it("shows itself, stays when it is done, and goes when it is closed", async () => {
    change(`${SERVER}/aiBuilds/current`, build({}));
    open();
    expect(panel()).toHaveTextContent("Making “Calm”");
    expect(panel()).toHaveTextContent("1 of 5");
    await act(async () => change(`${SERVER}/aiBuilds/current`, build({ status: "done", name: "Calm" })));
    expect(panel()).toHaveTextContent("Calm is ready");
    await press(button("Close"));
    expect(panel()).toBeNull();
  });
  it("says why one could not be made", async () => {
    change(`${SERVER}/aiBuilds/current`, build({}));
    open();
    await act(async () => change(`${SERVER}/aiBuilds/current`, build({ status: "failed", error: "The search came back empty." })));
    expect(panel()).toHaveTextContent("The search came back empty.");
  });
});

describe("the banner", () => {
  it("has the code, the people and the end of the session in sight", async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    open();
    expect(button("Who is here: Ada (you); Milo, away")).toBeInTheDocument();
    await press(button("Copy the session code ABC123"));
    expect(writeText).toHaveBeenCalledWith("ABC123");
    await press(button("End session"));
    expect(onEnd).not.toHaveBeenCalled();
    await press(button("Keep playing"));
    expect(onEnd).not.toHaveBeenCalled();
    await press(button("End session"));
    await press(within(screen.getByRole("dialog", { name: "End the session" })).getByRole("button", { name: "End session" }));
    expect(onEnd).toHaveBeenCalledOnce();
  });
  it("shows who comes and goes while the list of people is open", async () => {
    open();
    await press(button(/^Who is here/));
    const box = within(screen.getByRole("dialog", { name: "Who is here" }));
    expect(box.queryByText("June")).toBeNull();
    fake.people = [...fake.people, person("u3", "June", true)];
    await act(async () => change(SERVER, { ...fake.docs.get(SERVER) }));
    expect(box.getByText("June")).toBeInTheDocument();
  });
  it("goes to the next design from the title, and home from the logo", async () => {
    open();
    await press(button(/^Rooftop Radio.*Change the design$/));
    expect(onTurn).toHaveBeenCalledOnce();
    expect(screen.getByRole("link", { name: "Jacky Music home page" })).toHaveAttribute("href", "/");
  });
});

describe("more", () => {
  const settings = async () => {
    await tab("More");
    await press(button(/^Settings/));
  };
  it("keeps the text size and the colours, and leaves nothing behind for other pages", async () => {
    const page = open();
    const html = document.documentElement;
    await settings();
    await press(button("Largest"));
    await press(button("Light"));
    expect(html.style.fontSize).toBe("125%");
    expect(html.dataset.look).toBe("light");
    page.unmount();
    expect(html.style.fontSize).toBe("");
    expect(html.dataset.look).toBeUndefined();
    open();
    expect(html.style.fontSize).toBe("125%");
  });
  it("switches the announcements for the bot", async () => {
    open();
    await settings();
    await press(within(screen.getByRole("group", { name: /^Announce songs/ })).getByRole("button", { name: "Off" }));
    expect(server().discordNotify).toBe(false);
  });
  it("shows what only members may see to nobody else", async () => {
    open([], { membersUrl: "https://bot.example/control/members" } as never);
    await tab("Song map");
    expect(screen.getByText("The song map is for members of the server")).toBeInTheDocument();
    await tab("More");
    await press(button(/^What happened/));
    await press(button("Commands"));
    expect(screen.getByText("The list of commands is for members of the server")).toBeInTheDocument();
  });
});

describe("together", () => {
  const HANDS = "presence/ABC123/hands";
  let turn = 0;
  /** What Milo's page says of their hand. */
  const milo = (move: Data | null, done = false) =>
    act(async () => change(`${HANDS}/u2`, move && { tab: "milos", turn, done, at: { toMillis: () => ++clock }, ...move }));
  let clock = 0;
  const held = (over: Data = {}) => ({
    kind: "disc", zone: "record", x: 0, y: 0, to: 0, from: -1, title: "new", artist: "new band", url: "https://youtu.be/new", thumbnail: "", ...over,
  });
  const says = () => document.querySelector(".crate-says")?.textContent ?? "";
  const spines = () => document.querySelectorAll(".records .sleeve").length;

  // The page has no layout here: the player on the left, the record in it, and the crate below that.
  const boxes: [string, number, number, number, number][] = [
    [".stack", 20, 60, 460, 540], [".stack ol", 20, 100, 460, 300], [".play-here", 20, 620, 460, 260], [".left .disc.small", 80, 640, 60, 60],
    [".records", 20, 520, 460, 150], [".crate", 0, 500, 500, 400], [".player .disc", 50, 50, 300, 300], [".left", 0, 0, 500, 900], [".song, .song *", 600, 300, 600, 80],
  ];
  /** The test environment knows no pointers, and no element that scrolls the page. */
  class Pointer extends MouseEvent {
    pointerId = 1;
    pointerType = "mouse";
  }
  beforeEach(() => {
    turn++;
    vi.stubGlobal("PointerEvent", Pointer);
    Object.defineProperty(document, "scrollingElement", { value: document.documentElement, configurable: true });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const [, x, y, w, h] = boxes.find(([q]) => this.matches(q)) ?? ["", 0, 0, 0, 0];
      return new DOMRect(x, y, w, h);
    });
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(460);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const lift = async (what: Element) => {
    await act(async () => {
      fireEvent.pointerDown(what, { button: 0, clientX: 650, clientY: 340 });
      fireEvent.pointerMove(window, { buttons: 1, clientX: 630, clientY: 340 });
      fireEvent.pointerMove(window, { buttons: 1, clientX: 600, clientY: 340 });
    });
  };
  const over = (x: number, y: number) => act(async () => void fireEvent.pointerMove(window, { buttons: 1, clientX: x, clientY: y }));
  const letGo = (x: number, y: number) => act(async () => void fireEvent.pointerUp(window, { clientX: x, clientY: y }));

  it("turns the dial along with somebody else's hand, and saves nothing", async () => {
    open();
    const dial = screen.getByRole("slider", { name: "Volume" });
    await milo({ kind: "dial", value: 80 });
    expect(dial).toHaveAttribute("aria-valuenow", "80");
    expect(server().volume).toBe(50);
    await milo(null);
    expect(dial).toHaveAttribute("aria-valuenow", "50");
  });
  it("pulls the small volume from its number, and turns it by its rim", async () => {
    open();
    await press(button("Up next, 3 songs"));
    const ring = screen.getByRole("slider", { name: "Volume" });
    expect(ring).toHaveClass("vol");
    ring.getBoundingClientRect = () => new DOMRect(100, 100, 64, 64);
    Object.defineProperty(ring, "offsetWidth", { value: 64 });
    const hand = (kind: "pointerDown" | "pointerMove" | "pointerUp", clientX: number, clientY: number) =>
      act(async () => void fireEvent[kind](ring, { button: 0, pointerId: 1, clientX, clientY }));
    const says = (value: string) => {
      expect(ring).toHaveAttribute("aria-valuenow", value);
      expect(ring).toHaveTextContent(value);
    };
    // A press on the number changes nothing.
    await hand("pointerDown", 132, 132);
    await hand("pointerUp", 132, 132);
    says("50");
    await hand("pointerDown", 132, 132);
    await hand("pointerMove", 132, 92);
    says("70");
    await hand("pointerMove", 132, 152);
    says("40");
    // However long it is held, the room hears it when the hand lets go.
    await act(async () => new Promise((done) => setTimeout(done, 500)));
    expect(server().volume).toBe(50);
    await hand("pointerUp", 132, 152);
    await waitFor(() => expect(server().volume).toBe(40));
    // Taken away by the browser, as when the page scrolls, it was nothing.
    await hand("pointerDown", 132, 132);
    await hand("pointerMove", 132, 92);
    says("60");
    await act(async () => void fireEvent.pointerCancel(ring, { pointerId: 1 }));
    says("40");
    // The rim, at three o'clock.
    await hand("pointerDown", 162, 132);
    await hand("pointerUp", 162, 132);
    says("80");
    await act(async () => void fireEvent.wheel(ring, { deltaY: 100 }));
    says("76");
    await act(async () => void fireEvent.keyDown(ring, { key: "ArrowUp" }));
    says("81");
    await waitFor(() => expect(server().volume).toBe(81));
  });
  it("rolls the queue out for a record in somebody else's hand, with the place it is held over", async () => {
    open();
    expect(document.querySelector(".crate")).toBeNull();
    await milo(held());
    expect(document.querySelector(".carried.guest")).toBeInTheDocument();
    expect(says()).toBe("3 songs up nextMilo has a record in hand.");
    expect(spines()).toBe(3);
    await milo(held({ zone: "crate", to: 1 }));
    expect(says()).toBe("Milo: 2nd in lineAfterone" + "one bandBeforetwotwo band");
    // One that comes from the queue itself is out of the line meanwhile.
    await milo(held({ zone: "crate", to: 2, from: 0 }));
    expect(spines()).toBe(2);
    expect(says()).toContain("Milo: last in line");
    expect(queue()).toBe("one two six");
  });
  it("takes no notice of what a closed page left behind", async () => {
    await milo(held());
    open();
    expect(document.querySelector(".crate, .carried")).toBeNull();
    // Unless it is still at it.
    await milo(held());
    expect(document.querySelector(".crate")).toBeInTheDocument();
  });
  it("shows what somebody else let play before the bot has taken it", async () => {
    open();
    const { queue: list } = server();
    await act(async () => change(SERVER, { ...fake.docs.get(SERVER), currentTrack: null, isPlaying: true, queue: [track("new"), ...list!] }));
    expect(song()).toHaveTextContent("new");
    await act(async () => change(SERVER, { ...fake.docs.get(SERVER), currentTrack: { ...track("new"), startedAt: "t1" }, queue: list }));
    expect(song()).toHaveTextContent("new");
  });
  it("cheers for a like, whoever it is from", async () => {
    const likes = (up: number) => ({ url: track("now").url, up, down: 0, rejected: false, canUnfit: false, label: "" });
    open(undefined, { trackFeedback: likes(1), membersUrl: "https://bot.example/control/members" } as never);
    expect(document.querySelector(".cheer")).toBeNull();
    await act(async () => change(SERVER, { ...fake.docs.get(SERVER), trackFeedback: likes(2) }));
    expect(document.querySelector(".cheer")).toBeInTheDocument();
  });

  it("rolls the queue out as soon as a song is over the player, and tells the others", async () => {
    open();
    await lift(row(/^six/));
    expect(document.querySelector(".crate")).toBeNull();
    await waitFor(() => expect(fake.docs.get(`${HANDS}/u1`)).toMatchObject({ kind: "disc", zone: "out", title: "six", from: 2 }));
    await over(490, 340);
    expect(document.querySelector(".crate")).toBeInTheDocument();
    // Its own record is in the hand, not in the line.
    expect(spines()).toBe(2);
    await waitFor(() => expect(fake.docs.get(`${HANDS}/u1`)).toMatchObject({ kind: "disc", zone: "record", title: "six", from: 2, done: false }));
    // Over nothing it is still in the hand, and missed in the queue.
    await over(550, 340);
    await waitFor(() => expect(fake.docs.get(`${HANDS}/u1`)).toMatchObject({ zone: "out", from: 2 }));
    // Let go there, nothing has happened.
    await over(700, 340);
    await letGo(700, 340);
    await waitFor(() => expect(fake.docs.get(`${HANDS}/u1`)).toBeUndefined());
    expect(queue()).toBe("one two six");
  });
  it("shows a song in somebody else's hand at its place in the queue", async () => {
    open();
    const names = () => within(screen.getByRole("region", { name: "Up next" })).getAllByRole("listitem").map((li) => li.querySelector("b")?.textContent);
    const theirs = () => document.querySelector(".song.theirs");
    const one = { from: 0, title: "one", url: track("one").url, zone: "list" };
    await milo(held({ ...one, to: 2 }));
    expect(names()).toEqual(["two", "six", "one"]);
    expect(theirs()).toHaveAttribute("data-by", "u2");
    expect(queue()).toBe("one two six");
    // Out of the list it is missed where it was; over the player it is a record.
    await milo(held({ ...one, zone: "out" }));
    expect(names()).toEqual(["one", "two", "six"]);
    expect(theirs()).toHaveClass("away");
    expect(document.querySelector(".carried")).toBeNull();
    await milo(held({ ...one, zone: "record" }));
    expect(document.querySelector(".carried.guest")).toBeInTheDocument();
    await milo(null);
    expect(theirs()).toBeNull();
    // Let go at another place it stays there until the queue has it so.
    await milo(held({ ...one, to: 1 }), true);
    expect(names()).toEqual(["two", "one", "six"]);
    await act(async () => change(SERVER, { ...fake.docs.get(SERVER), queue: ["two", "one", "six"].map((t) => track(t)) }));
    expect(names()).toEqual(["two", "one", "six"]);
  });
  it("tells the others that a song is played", async () => {
    open();
    await act(async () => void fireEvent.click(button("Play six now")));
    await waitFor(() => expect(fake.docs.get(`${HANDS}/u1`)).toMatchObject({ kind: "disc", zone: "record", title: "six", from: 2, done: true }));
    await waitFor(() => expect(queue()).toBe("six one two"));
  });

  describe("the shared view", () => {
    const SHARED = "presence/ABC123/shared";
    const POINTERS = "presence/ABC123/pointers";
    const point = (data: Data) =>
      act(async () => change(`${POINTERS}/u2`, { n: 1, holds: false, moves: true, tab: "milos", at: { toMillis: () => 1e12 + ++clock }, ...data }));
    const share = (what: string, data: Data) =>
      act(async () => change(`${SHARED}/${what}`, { by: "u2", tab: "milos", at: { toMillis: () => 1e12 + ++clock }, ...data }));
    const field = () => screen.getByRole("searchbox", { name: /^Find songs/ });
    const type = (value: string) => act(async () => void fireEvent.input(field(), { target: { value } }));
    const player = () => within(screen.getByRole("region", { name: "Now playing" }));

    it("shows what somebody else types", async () => {
      open();
      await share("search", { text: "night dr", way: "online", caret: 8 });
      expect(field()).toHaveValue("night dr");
      expect(document.querySelector(".find-all .flag")).toHaveTextContent("Milo is searching");
      await tab("Add songs");
      expect(fake.asked).toBe("night dr");
      await share("search", { text: "night dr", way: "recent", caret: 8 });
      expect(button("Recently searched")).toHaveAttribute("aria-pressed", "true");
      await share("search", { text: "", way: "online", caret: 0 });
      expect(button("You might like")).toBeInTheDocument();
    });
    it("tells the others what is typed here", async () => {
      open();
      await type("jazz");
      expect(screen.getByRole("region", { name: "Add songs" })).toBeInTheDocument();
      await waitFor(() => expect(fake.docs.get(`${SHARED}/search`)).toMatchObject({ text: "jazz", way: "online", by: "u1" }));
      await press(button("Similar songs"));
      await waitFor(() => expect(fake.docs.get(`${SHARED}/search`)).toMatchObject({ text: "jazz", way: "similar" }));
    });
    it("pulls the queue up in everybody's player", async () => {
      open();
      await share("player", { stacked: true, disc: "label" });
      await waitFor(() => expect(document.querySelector(".left .stack")).toBeInTheDocument());
      // The volume is in one row with the small record and the song's menu.
      expect(document.querySelector(".stacked .title .disc.small ~ .vol")).toHaveTextContent("50");
      await press(player().getByRole("button", { name: "Show the record player" }));
      await waitFor(() => expect(fake.docs.get(`${SHARED}/player`)).toMatchObject({ stacked: false, by: "u1" }));
    });
    it("opens the tab that somebody else opens, and tells which one is opened here", async () => {
      open();
      await share("page", { value: "taste" });
      await waitFor(() => expect(screen.getByRole("region", { name: "Our taste" })).toBeInTheDocument());
      // Going along is not going: it is not said again.
      expect(fake.docs.get(`${SHARED}/page`)).toMatchObject({ value: "taste", by: "u2" });
      await share("page", { value: "constructor" });
      expect(screen.getByRole("region", { name: "Our taste" })).toBeInTheDocument();
      await tab("Add songs");
      await waitFor(() => expect(fake.docs.get(`${SHARED}/page`)).toMatchObject({ value: "add", by: "u1" }));
    });
    it("waits with the tab until a menu is closed", async () => {
      open();
      await act(async () => void fireEvent.contextMenu(row(/^six/)));
      await share("page", { value: "add" });
      await act(async () => new Promise((done) => setTimeout(done, 400)));
      expect(screen.getByRole("region", { name: "Up next" })).toBeInTheDocument();
      await act(async () => closeMenu());
      await waitFor(() => expect(screen.getByRole("region", { name: "Add songs" })).toBeInTheDocument());
    });
    it("shows a pointer for somebody else, and tells where this one is", async () => {
      open();
      await point({ spot: "player/play" });
      const pointer = () => document.querySelector(".pointer");
      expect(pointer()).toHaveTextContent("Milo");
      expect(pointer()).toHaveClass("moves");
      await point({ spot: "player/play", moves: false });
      expect(pointer()).not.toHaveClass("moves");
      expect(pointer()).toHaveClass("rests");
      await press(player().getByRole("button", { name: "Shuffle" }));
      await waitFor(() => expect(fake.docs.get(`${POINTERS}/u1`)).toMatchObject({ spot: "player/shuffle", holds: false }));
      // A song goes by a number, never by its name.
      await press(button("Play six now"));
      await waitFor(() => expect((fake.docs.get(`${POINTERS}/u1`) as Data).spot).toMatch(/^pane\/[a-z0-9]+\/s\.[a-z0-9]+\.\d+$/));
      await press(button("Shared view"));
      expect(pointer()).toBeNull();
      expect(fake.docs.get(`${POINTERS}/u1`)).toBeUndefined();
    });
    it("tells only a place, and nothing of the song, where members see more than others", async () => {
      open();
      await tab("Add songs");
      const pane = screen.getByRole("region", { name: "Add songs" });
      const presses = within(pane).getAllByRole("button").filter((el) => !el.dataset.spot);
      expect(presses.length).toBeGreaterThan(0);
      await act(async () => void fireEvent.click(presses.at(-1)!));
      const said = () => (fake.docs.get(`${POINTERS}/u1`) as Data).spot as string;
      await waitFor(() => expect(said()).toMatch(/^pane\/[a-z0-9]+\/(n\.\d+\.\d+|l\.\d+\.\d+\.\d+)$/));
    });
    it("finds the same place only in a list that is as long", async () => {
      open();
      await tab("Add songs");
      const pane = screen.getByRole("region", { name: "Add songs" });
      // The test environment draws nothing: everything there counts as seen.
      const rects = vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
      const el = within(pane).getAllByRole("button").find((b) => !b.dataset.spot)!;
      const spot = placeOf(el)!;
      expect(findSpot(spot)).toBe(el);
      expect(findSpot(spot.replace(/\/([ln])\.(\d+)\.\d+/, "/$1.$2.999"))).toBeNull();
      rects.mockRestore();
    });
    it("shows who presses something before their name has come", async () => {
      open();
      const stranger = (data: Data) => act(async () =>
        change(`${POINTERS}/u9`, { spot: "player/play", n: 1, holds: false, tab: "new", at: { toMillis: () => 1e12 + ++clock }, ...data }));
      await stranger({ moves: true });
      expect(document.querySelector(".pointer b")).toHaveTextContent("Someone");
      // At rest they are still there, in grey, until the name comes.
      await stranger({ moves: false });
      expect(document.querySelector(".pointer b")).toHaveTextContent("Someone");
      expect(document.querySelector(".pointer")).toHaveClass("rests");
    });
    it("lets nobody stay at what the page that was open had", async () => {
      open();
      const rects = vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
      const said = () => (fake.docs.get(`${POINTERS}/u1`) as Data).spot;
      await press(button("Play six now"));
      await waitFor(() => expect(said()).toMatch(/^pane/));
      await point({ spot: placeOf(row(/^two/))! });
      const mark = () => document.querySelector<HTMLElement>(".pointer")!;
      expect(mark().dataset.on).toBe("yes");
      await share("page", { value: "add" });
      await waitFor(() => expect(said()).toBe(""));
      await waitFor(() => expect(mark().dataset.on).toBe("no"));
      // Who is at the player stays there, whatever page is opened.
      await point({ spot: "player/play" });
      await share("page", { value: "taste" });
      await act(async () => new Promise((done) => setTimeout(done, 700)));
      expect(mark().dataset.on).toBe("yes");
      rects.mockRestore();
    });
    it("is at a song as soon as it is taken, and goes with it", async () => {
      open();
      const taken = row(/^six/);
      const spot = placeOf(taken);
      await act(async () => {
        fireEvent.pointerDown(taken, { button: 0, pointerType: "mouse", clientX: 10, clientY: 10 });
        fireEvent.pointerMove(window, { buttons: 1, pointerType: "mouse", clientX: 10, clientY: 40 });
      });
      await waitFor(() => expect(fake.docs.get(`${POINTERS}/u1`)).toMatchObject({ spot }));
      // To let go is no other press, though the browser makes a click of it.
      const { n } = fake.docs.get(`${POINTERS}/u1`) as Data;
      await act(async () => void fireEvent.pointerCancel(window));
      await act(async () => void fireEvent.click(taken, { detail: 1 }));
      await act(async () => new Promise((done) => setTimeout(done, 400)));
      expect(fake.docs.get(`${POINTERS}/u1`)).toMatchObject({ spot, n });
      // The next one is.
      await act(async () => {
        fireEvent.pointerDown(taken, { button: 0, pointerType: "mouse", clientX: 10, clientY: 10 });
        fireEvent.pointerUp(window, { button: 0, pointerType: "mouse", clientX: 10, clientY: 10 });
        fireEvent.click(taken, { detail: 1 });
      });
      await waitFor(() => expect(fake.docs.get(`${POINTERS}/u1`)).toMatchObject({ spot, n: (n as number) + 1 }));
    });
    it("leaves a hidden player hidden when an older page changes it", async () => {
      open();
      await share("player", { folded: true, stacked: false, disc: "label" });
      await waitFor(() => expect(button("Show the player")).toBeInTheDocument());
      await share("player", { stacked: true, disc: "label" });
      await act(async () => new Promise((done) => setTimeout(done, 400)));
      expect(button("Show the player")).toBeInTheDocument();
    });
    it("hides the player for everybody, and shows it again", async () => {
      open();
      await press(button("Hide the player"));
      await waitFor(() => expect(fake.docs.get(`${SHARED}/player`)).toMatchObject({ folded: true, by: "u1" }));
      await act(async () => new Promise((done) => setTimeout(done, 1300)));
      await share("player", { folded: false, stacked: false, disc: "label" });
      await waitFor(() => expect(button("Hide the player")).toBeInTheDocument());
      await share("player", { folded: true, stacked: false, disc: "label" });
      await waitFor(() => expect(button("Show the player")).toBeInTheDocument());
    });
    it("has pictures on the player's buttons, and the words where one points at them", () => {
      open();
      for (const el of player().getAllByRole("button")) {
        if (el.closest(".rate, .crate")) continue;
        expect(el.textContent?.replace(/\d+/g, "")).toBe("");
        expect(el.querySelector("svg, img")).toBeInTheDocument();
        expect(el.getAttribute("aria-label")?.trim()).toBeTruthy();
        expect(el.getAttribute("data-tip")?.trim()).toBeTruthy();
      }
    });
    it("keeps a field for the one who types in it, and says so to the others", async () => {
      open();
      await point({ spot: "find/search", holds: true });
      expect(field()).toHaveAttribute("readonly");
      await act(async () => void fireEvent.pointerDown(field()));
      expect(screen.getByText(/is using this right now/)).toHaveTextContent("Milo");
      expect(screen.getByText(/turn “Shared view” off/)).toBeInTheDocument();
      await point({ spot: "find/search", holds: false });
      expect(field()).not.toHaveAttribute("readonly");
      await type("jazz");
      await waitFor(() => expect(fake.docs.get(`${POINTERS}/u1`)).toMatchObject({ holds: true }));
    });
    it("leaves the volume to the hand that is on it", async () => {
      open();
      await milo({ kind: "dial", value: 80 });
      const dial = screen.getByRole("slider", { name: "Volume" });
      await act(async () => void fireEvent.keyDown(dial, { key: "ArrowUp" }));
      expect(dial).toHaveAttribute("aria-valuenow", "80");
      expect(screen.getByText(/is using this right now/)).toBeInTheDocument();
      // Let go of, it is free at once.
      await milo({ kind: "dial", value: 80, done: true });
      await act(async () => void fireEvent.keyDown(dial, { key: "ArrowUp" }));
      expect(Number(dial.getAttribute("aria-valuenow"))).toBeGreaterThan(80);
    });
    it("gives the reader's own words back when they go on alone", async () => {
      open();
      await share("search", { text: "night", way: "online", caret: 5 });
      expect(field()).toHaveValue("night");
      await press(button("Shared view"));
      expect(field()).toHaveValue("");
    });
    it("lets the reader look around on their own", async () => {
      open();
      await press(button("Shared view"));
      expect(button("Shared view")).toHaveAttribute("aria-pressed", "false");
      await share("search", { text: "night", way: "online", caret: 5 });
      await share("player", { stacked: true, disc: "label" });
      await milo(held());
      expect(field()).toHaveValue("");
      expect(document.querySelector(".stack, .carried, .crate")).toBeNull();
      await type("mine");
      expect(fake.docs.get(`${SHARED}/search`)).toMatchObject({ text: "night" });
    });
    it("lists what was looked for, with the songs", async () => {
      change("presence/ABC123/searches/x", { words: "city pop", name: "Milo", by: "u2", at: { toMillis: () => Date.now() - 60_000 }, songs: [track("plastic")] });
      open();
      await type("jazz");
      await press(button("Recently searched"));
      expect(screen.getByRole("list", { name: "Found for city pop" })).toHaveTextContent("plastic");
      await press(button("Look for city pop again"));
      expect(field()).toHaveValue("city pop");
      expect(button("Online")).toHaveAttribute("aria-pressed", "true");
    });
  });
  it("stores a song of the queue at another place", async () => {
    open();
    await lift(row(/^six/));
    await over(300, 200);
    await over(24, 600);
    expect(says()).toMatch(/^Plays next/);
    await letGo(24, 600);
    await waitFor(() => expect(queue()).toBe("six one two"));
    expect(server().currentTrack).toMatchObject({ title: "now" });
  });
  describe("with the queue open in the player", () => {
    const place = () => document.querySelector(".gap-row > b")?.textContent;
    const inStack = () => within(document.querySelector<HTMLElement>(".stack")!).getAllByRole("listitem").map((li) => li.querySelector("b")?.textContent);
    beforeEach(async () => {
      // Rows of 80 pixels, one below the other.
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
        return this.parentElement ? [...this.parentElement.children].indexOf(this) * 80 : 0;
      });
      open();
      await press(button(/^Up next, 3/, within(screen.getByRole("region", { name: "Now playing" }))));
    });
    const lifted = async () => {
      fake.online = { status: "done", results: [track("fresh")] };
      await act(async () => void fireEvent.change(screen.getByRole("searchbox"), { target: { value: "fresh" } }));
      await lift(await screen.findByRole("listitem", { name: /^fresh/ }));
      // Out of its list, and not over the player yet.
      await over(550, 340);
    };

    it("takes a song between two others, and rolls no records out", async () => {
      await lifted();
      expect(document.querySelector(".stack.ready")).toBeInTheDocument();
      expect(document.querySelector(".play-here.ready")).toHaveTextContent("Drop it here to play it now");
      expect(place()).toBeUndefined();
      await over(300, 200);
      expect(place()).toBe("2nd in line");
      expect(document.querySelector(".stack.hot")).toBeInTheDocument();
      expect(document.querySelector(".crate")).toBeNull();
      await over(300, 110);
      expect(place()).toBe("Plays next");
      await over(300, 590);
      expect(place()).toBe("Last in line");
      await over(300, 200);
      await letGo(300, 200);
      await waitFor(() => expect(queue()).toBe("one fresh two six"));
      expect(server().currentTrack).toMatchObject({ title: "now" });
    });
    it("plays a song that is put on the controls", async () => {
      await lifted();
      await over(300, 700);
      expect(document.querySelector(".play-here.hot")).toBeInTheDocument();
      expect(document.querySelector(".stack.hot, .crate")).toBeNull();
      await letGo(300, 700);
      await waitFor(() => expect(queue()).toBe("fresh one two six"));
      expect(server()).toMatchObject({ currentTrack: null, isPlaying: true });
    });
    it("moves a song that comes from the queue itself, which is not there twice", async () => {
      const tabs = within(screen.getByRole("region", { name: "Up next" }));
      await lift(tabs.getByRole("listitem", { name: /^six/ }));
      await over(300, 110);
      expect(inStack()).toEqual(["one", "two"]);
      expect(place()).toBe("Plays next");
      await letGo(300, 110);
      await waitFor(() => expect(queue()).toBe("six one two"));
    });
    it("shows where somebody else holds one", async () => {
      await milo(held({ zone: "crate", to: 1 }));
      // One's own song, put in the queue just before, is shown there first.
      await waitFor(() => expect(place()).toBe("Milo: 2nd in line"));
      expect(document.querySelector(".crate")).toBeNull();
      await milo(null);
      expect(place()).toBeUndefined();
    });
  });
  it("stores a song from elsewhere between two others, and plays it when it is put on the record", async () => {
    fake.online = { status: "done", results: [{ ...track("fresh"), duration: 100 }, { ...track("other"), duration: 100 }] };
    open();
    await tab("Add songs");
    await act(async () => void fireEvent.change(screen.getByRole("searchbox"), { target: { value: "fresh" } }));
    await lift(await screen.findByRole("listitem", { name: /^fresh/ }));
    await over(300, 200);
    await over(20 + 38 + 2, 600);
    expect(says()).toMatch(/^2nd in line/);
    // Somebody takes the first song away in the meantime: it still goes in front of the same one.
    await act(async () => change(SERVER, { ...fake.docs.get(SERVER), queue: server().queue!.slice(1) }));
    await over(20 + 10, 600);
    expect(says()).toMatch(/^Plays next/);
    await letGo(20 + 10, 600);
    await waitFor(() => expect(queue()).toBe("fresh two six"));

    await lift(await screen.findByRole("listitem", { name: /^other/ }));
    await over(200, 200);
    await letGo(200, 200);
    await waitFor(() => expect(queue()).toBe("other fresh two six"));
    expect(server()).toMatchObject({ currentTrack: null, isPlaying: true });
    expect(song()).toHaveTextContent("other");
  });
});
