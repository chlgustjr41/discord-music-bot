/**
 * The room: who is here and the session's settings, the room's taste, what
 * happened, and the catalog. Firestore and the bot are stand-ins; what the
 * tests hold on to is what gets WRITTEN, what is asked before something goes
 * for good, and what only members see.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  /** What a listener of a path is told: rows of a collection, or a document (null: none). */
  data: {} as Record<string, unknown>,
  addDoc: vi.fn(async () => {}),
  setDoc: vi.fn(async () => {}),
  updateDoc: vi.fn(async () => {}),
  deleteDoc: vi.fn(async () => {}),
  user: null as { uid: string } | null,
  signIn: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("../../firebase", () => ({ db: {}, auth: {} }));
vi.mock("firebase/auth", () => ({ onAuthStateChanged: vi.fn() }));
vi.mock("firebase/firestore", () => {
  const path = (_: unknown, ...parts: string[]) => parts.join("/");
  return {
    collection: path, doc: path, query: (at: string) => at,
    orderBy: vi.fn(), limit: vi.fn(), where: vi.fn(), increment: vi.fn(), getDoc: vi.fn(),
    serverTimestamp: () => "now",
    addDoc: store.addDoc, setDoc: store.setDoc, updateDoc: store.updateDoc, deleteDoc: store.deleteDoc,
    onSnapshot: (at: string, next: (snap: unknown) => void) => {
      const found = store.data[at];
      next(Array.isArray(found)
        ? { docs: found.map(({ id, ...row }) => ({ id, data: () => row })) }
        : { docs: [], exists: () => !!found, data: () => found ?? undefined });
      return () => {};
    },
  };
});
vi.mock("../../hooks/useAuth", () => ({
  useAuth: () => ({
    user: store.user, loading: false, error: null, signInWithGoogle: store.signIn, logout: store.signOut,
  }),
}));

import { setNickname } from "../../lib/identity";
import type { Participant } from "../../lib/presence";
import type { CatalogStatus, CatalogTrack, MusicHistoryEntry } from "../../types";
import { Room } from "./Room";
import { JukeboxContext, type Jukebox, type RoomTab, type Song } from "./session";

const AT = "servers/42";
const URL_ = "https://control.test/control/members";
const access = { url: URL_, serverId: "42", token: "a".repeat(64) };
const calls = vi.fn<(url: string, options?: RequestInit) => Promise<Response>>();
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const stamp = (minutesAgo: number) => ({ toMillis: () => Date.now() - minutesAgo * 60_000 });
const play = (id: string, over: Partial<MusicHistoryEntry> = {}): MusicHistoryEntry => ({
  id, title: `Song ${id}`, artist: "IU", url: `https://youtu.be/${id}`, thumbnail: "", duration: 200,
  requestedBy: "Bob", addedAt: stamp(5), playCount: 3, ...over,
});
const command = (id: string, over = {}) => ({
  id, command: "play", args: "IU", user: "Bob", source: "discord", transcript: "",
  callCount: 1, timestamp: Date.now() - 60_000, ...over,
});
const track = (id: number, over: Partial<CatalogTrack> = {}): CatalogTrack => ({
  id, title: `Known ${id}`, artist: "Eve", origin: "growth", addedAt: Date.now() / 1000 - 3600, state: "ready",
  described: true, url: `https://youtu.be/k${id}`, genres: ["j-pop"], moods: ["bright"], ...over,
});
const status: CatalogStatus = {
  songs: 1204, playable: 980, described: 0, grown: 0, confirmed: 0, rejected: 0, addedLately: 37,
  schedule: { keywordsEnabled: true, intervalHours: 168, dailySearches: 8, searchesToday: 3, perServerLimit: 2 },
  builtinKeywords: [{ keyword: "city pop", status: "queued" }],
  playlists: [{ name: "Top 100", lastReadAt: 0, newEntries: 0 }],
};
const person = (uid: string, name: string, over: Partial<Participant> = {}): Participant => ({
  uid, name, photoURL: null, color: "red", focused: true, updatedAt: 0, ...over,
});
const song = (row: { url?: string; title: string; artist?: string }): Song => ({
  title: row.title, artist: row.artist ?? "", url: row.url ?? "", thumbnail: "", duration: 0, tone: -1,
  region: -1, index: -1,
});

let jb: Jukebox;
const onReset = vi.fn();
const onEnd = vi.fn();

function open(tab: RoomTab, over: Partial<Jukebox> = {}, people: Participant[] = [person("me", "Ada")]) {
  jb = {
    serverId: "42", sessionCode: "DEMO42", me: "Ada", connected: true, resetting: false,
    state: { serverName: "Rooftop", voiceChannelName: "Lounge" },
    membersUrl: URL_, access: null, problem: null, catalog: status, tracks: undefined, log: [],
    songs: [], plays: new Map(), likely: [], saw: vi.fn(), noLikely: { title: "Nothing yet", text: "Play some." }, top: [], playsReady: true, recent: [], mapReady: true, mapProblem: null, total: 0,
    songOf: song, songAt: (i: number) => song({ title: `At ${i}`, url: `https://youtu.be/${i}` }),
    say: vi.fn(), add: vi.fn(), announce: vi.fn(), go: vi.fn(), ...over,
  } as unknown as Jukebox;
  const setTab = vi.fn();
  render(
    <MemoryRouter>
      <JukeboxContext.Provider value={jb}>
        <Room tab={tab} setTab={setTab} people={people} selfId="me" onReset={onReset} onEnd={onEnd} />
      </JukeboxContext.Provider>
    </MemoryRouter>,
  );
  return { setTab };
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  store.data = {};
  store.user = null;
  vi.clearAllMocks();
  localStorage.clear();
  setNickname("");
  calls.mockImplementation(async (url) => (url.includes("/delete") ? reply({ ok: true }) : reply({ commands: [] })));
  vi.stubGlobal("fetch", (url: string | URL, options?: RequestInit) => calls(String(url), options));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Here now", () => {
  it("lists you first, then the others with what they added or that they are away", () => {
    store.data[`${AT}/memberStats`] = [{ id: "b1", name: "old name", queueAdds: 4, total: 4 }];
    open("here", {}, [person("anon_b1", "Bob"), person("me", "Ada"), person("c", "Cy", { focused: false })]);
    const rows = [...document.querySelectorAll(".two > section:first-child .fact")].map((e) => e.textContent);
    expect(rows[0]).toContain("Ada (you)");
    expect(rows[1]).toContain("Added 4 songs");
    expect(rows[2]).toContain("Away, not looking right now");
  });

  it("asks nobody but the allowed hosts for a photo", () => {
    open("here", {}, [
      person("me", "Ada", { photoURL: "https://lh3.googleusercontent.com/a/x" }),
      person("b", "Bob", { photoURL: "https://tracker.test/pixel.png" }),
    ]);
    expect([...document.querySelectorAll("img")].map((e) => e.src)).toEqual(["https://lh3.googleusercontent.com/a/x"]);
  });

  it("renames you in place, and Escape gives it up", () => {
    open("here");
    press("Change name");
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "  Nova " } });
    press("Save");
    expect(localStorage.getItem("jacky:nickname") ?? Object.values(localStorage).join()).toContain("Nova");
    expect(jb.say).toHaveBeenCalledWith("You are Nova now");
    press("Change name");
    fireEvent.keyDown(screen.getByLabelText("Your name"), { key: "Escape" });
    expect(screen.queryByLabelText("Your name")).toBeNull();
    expect(jb.say).toHaveBeenCalledTimes(1);
  });

  it("saves the server for an account only, and takes it off again", async () => {
    open("here");
    expect(screen.getByRole("switch", { name: "Save to My servers" })).toBeDisabled();
    press("Sign in with Google");
    expect(store.signIn).toHaveBeenCalled();
  });

  it("writes the pin as the server's page reads it", async () => {
    store.user = { uid: "u1" };
    open("here");
    await act(async () => fireEvent.click(screen.getByRole("switch", { name: "Save to My servers" })));
    expect(store.setDoc).toHaveBeenCalledWith("users/u1/pinnedServers/42", { serverName: "Rooftop", pinnedAt: "now" });
  });

  it("removes a pin that is there", async () => {
    store.user = { uid: "u1" };
    store.data["users/u1/pinnedServers/42"] = { serverName: "Rooftop" };
    open("here");
    const pin = screen.getByRole("switch", { name: "Save to My servers" });
    expect(pin).toHaveAttribute("aria-checked", "true");
    await act(async () => fireEvent.click(pin));
    expect(store.deleteDoc).toHaveBeenCalledWith("users/u1/pinnedServers/42");
  });

  it("says the code when it cannot be copied", async () => {
    open("here");
    await act(async () => press("Copy session code DEMO42"));
    expect(jb.say).toHaveBeenCalledWith("The code could not be copied. It is DEMO42");
  });

  it("restarts, announces and ends through the dashboard", () => {
    open("here");
    press("Restart the bot's voice");
    fireEvent.click(screen.getByRole("switch", { name: "Announce songs in Discord" }));
    press("End the session");
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(jb.announce).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("offers the Discord sign-in only where the bot has one", () => {
    open("here", { membersUrl: null });
    expect(screen.queryByText("Discord member")).toBeNull();
  });
});

describe("Our taste", () => {
  it("says what is known and leaves the rest to members", () => {
    open("taste", { top: [play("a", { playCount: 9 }), play("b", { artist: "Eve", playCount: 2 })] });
    expect(screen.getByText("A lot of IU.")).toBeInTheDocument();
    expect(screen.getByText(/Song a is the most played song, 9 times/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Genres" })).toBeNull();
    expect(screen.getByText(/Only members of this Discord server can see its favourite genres/)).toBeInTheDocument();
  });

  it("shows genres, moods and songs like yours to a member", () => {
    const place = (index: number) => ({ track: track(index), x: 0, y: 0, region: 0, closest: [] });
    open("taste", {
      access, top: [play("a")], songs: [place(0), place(1)] as never, plays: new Map([[0, 3]]),
      likely: [{ index: 1, because: 0, heard: 0 }],
    });
    expect(screen.getByText("Mostly j-pop, mostly bright, and a lot of IU.")).toBeInTheDocument();
    expect(screen.getByText(/Like At 0, 3 plays here/)).toBeInTheDocument();
    press("Add At 1 to the queue");
    expect(jb.add).toHaveBeenCalledWith(expect.objectContaining({ title: "At 1" }));
  });

  it("turns the people's list to the most active", () => {
    store.data[`${AT}/memberStats`] = [{ id: "b", name: "Bob", queueAdds: 4, drags: 2, searches: 1, total: 7 }];
    open("taste", { top: [play("a")] });
    press("Most active");
    expect(screen.getByText("Added 4, moved 2, searched 1")).toBeInTheDocument();
  });

  it("does not say that nothing was played while it still loads", () => {
    open("taste", { playsReady: false });
    expect(screen.queryByText("No plays yet")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Loading what we play…");
  });

  it("waits for a first play", () => {
    open("taste");
    expect(screen.getByText("No plays yet")).toBeInTheDocument();
  });
});

describe("What happened", () => {
  const log = [{ id: 1, message: "Bob added a song", timestamp: new Date() }] as never;
  const answer = (...commands: unknown[]) =>
    calls.mockImplementation(async (url) => (url.includes("/delete") ? reply({ ok: true }) : reply({ commands })));

  it("shows songs to everybody, and neither commands nor notes", () => {
    open("happened", { recent: [play("a")], log });
    expect(screen.getByText("Song a")).toBeInTheDocument();
    expect(screen.queryByText("Bob added a song")).toBeNull();
    expect(calls).not.toHaveBeenCalled();
    press("Notes");
    expect(screen.queryByText("Bob added a song")).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in with Discord" })).toBeInTheDocument();
  });

  it("shows a member everything, the notes only after the bot has answered", async () => {
    answer(command("c1"), command("c2", { source: "voice", transcript: "play some IU" }));
    open("happened", { access, recent: [play("a")], log });
    expect(screen.queryByText("Bob added a song")).toBeNull();
    expect(await screen.findByText("j!play IU")).toBeInTheDocument();
    expect(screen.getByText("“play some IU”")).toBeInTheDocument();
    expect(screen.getByText("Bob added a song")).toBeInTheDocument();
  });

  it("hides commands and notes from someone who has left the server", async () => {
    calls.mockImplementation(async () => reply({ error: "not-a-member" }, 403));
    open("happened", { access, recent: [play("a")], log });
    await waitFor(() => expect(calls).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.getByText("Song a")).toBeInTheDocument();
    expect(screen.queryByText("Bob added a song")).toBeNull();
  });

  it("runs again only what the bot can run again", async () => {
    answer(command("c1", { command: "skip", args: "" }), command("c2", { command: "summon", args: "" }));
    open("happened", { access });
    const again = await screen.findByRole("button", { name: "Run j!skip again" });
    await act(async () => fireEvent.click(again));
    expect(screen.queryByRole("button", { name: "Run j!summon again" })).toBeNull();
    expect(store.updateDoc).toHaveBeenCalledWith(AT, {
      retriggerCommand: { command: "skip", args: "", triggeredAt: expect.any(String) },
    });
  });

  it("asks before forgetting, and forgets several at once", async () => {
    answer(command("c1"));
    open("happened", { access, recent: [play("a"), play("b")] });
    await screen.findByText("j!play IU");
    press("More for what happened");
    fireEvent.click(screen.getByRole("menuitem", { name: "Choose several" }));
    press("Choose all");
    expect(screen.getByText("3 chosen")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Choose Song b"));
    press("Forget");
    expect(store.deleteDoc).not.toHaveBeenCalled();
    const box = within(screen.getByRole("dialog", { name: "Forget for good" }));
    expect(box.getByText("Forget 1 song and 1 command?")).toBeInTheDocument();
    await act(async () => fireEvent.click(box.getByRole("button", { name: "Forget" })));
    expect(store.deleteDoc.mock.calls).toEqual([[`${AT}/musicHistory/a`]]);
    expect(calls.mock.calls.some(([url, o]) => url.includes("/delete") && String(o?.body).includes("c1"))).toBe(true);
    expect(jb.say).toHaveBeenCalledWith("Forgot 1 song and 1 command");
  });

  it("keeps everything when the answer is no", async () => {
    answer(command("c1"));
    open("happened", { access });
    await screen.findByText("j!play IU");
    press("More for what happened");
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear all commands" }));
    press("Keep");
    expect(calls.mock.calls.some(([url]) => url.includes("/delete"))).toBe(false);
  });
});

describe("Catalog", () => {
  it("tells what the bot knows and what it looks for", () => {
    store.data[`${AT}/growKeywords`] = [{ id: "w1", keyword: "Eve", addedBy: "Bob", status: "queued" }];
    open("catalog");
    expect(screen.getByRole("heading", { name: "1,204 songs the bot knows" })).toBeInTheDocument();
    expect(screen.getByText(/Each word is searched every 7 days\. 5 searches left today.*1 of 2 words used/)).toBeInTheDocument();
    expect(screen.getByText("Queued for its first search, added by Bob")).toBeInTheDocument();
    expect(screen.getByText("Top 100")).toBeInTheDocument();
    expect(screen.getByText("city pop")).toBeInTheDocument();
  });

  it("adds a word, and refuses one that is there", async () => {
    store.data[`${AT}/growKeywords`] = [{ id: "w1", keyword: "Eve" }];
    open("catalog");
    const field = screen.getByLabelText("New word to look for");
    fireEvent.change(field, { target: { value: "eve" } });
    press("Add word");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(store.addDoc).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: " city  pop " } });
    await act(async () => press("Add word"));
    expect(store.addDoc).toHaveBeenCalledWith(`${AT}/growKeywords`, {
      keyword: "city pop", addedBy: expect.any(String), addedAt: "now",
    });
  });

  it("takes a word off, and puts it back as it was", async () => {
    store.data[`${AT}/growKeywords`] = [{ id: "w1", keyword: "Eve", addedBy: "Bob", status: "queued" }];
    open("catalog");
    await act(async () => press("Stop looking for Eve"));
    expect(store.deleteDoc).toHaveBeenCalledWith(`${AT}/growKeywords/w1`);
    const [, undo] = vi.mocked(jb.say).mock.calls[0];
    await undo?.();
    expect(store.setDoc).toHaveBeenCalledWith(`${AT}/growKeywords/w1`, { keyword: "Eve", addedBy: "Bob", addedAt: "now" });
  });

  it("runs a job once, and not while it runs or rests", async () => {
    const soon = Date.now() / 1000 + 600;
    store.data["catalogStatus/jobs"] = { jobs: {
      "grow-playlists": { available: true, state: "idle", text: "Never run", at: 1, readyAt: 0 },
      "find-links": { available: true, state: "running", text: "", at: 1, readyAt: 0 },
      "describe": { available: true, state: "done", text: "25 described", at: 1, readyAt: soon },
    } };
    open("catalog");
    await act(async () => {
      press("Run now: Read the chart playlists");
      press("Run now: Find missing links");
      press("Run now: Describe songs");
    });
    expect(store.setDoc.mock.calls).toEqual([[`${AT}/catalogRuns/grow-playlists`, { at: "now" }]]);
    expect(screen.getByRole("button", { name: "Run now: Describe songs" })).toHaveTextContent("Resting");
    expect(screen.getByText("Asking the bot…")).toBeInTheDocument();
  });

  it("lists the catalog's songs for a member, by filter and by search", () => {
    open("catalog", {
      access,
      tracks: [track(1), track(2, { origin: "play" }), track(3, { url: "javascript:alert(1)" })],
    });
    expect(screen.getByRole("link", { name: "Known 1" })).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: "Known 3" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Search the catalog's songs"), { target: { value: "known 2" } });
    expect(screen.queryByText("Known 1")).toBeNull();
    expect(screen.getByText("Known 2")).toBeInTheDocument();
  });

  it("still takes words when the bot has no catalog", () => {
    open("catalog", { catalog: null });
    expect(screen.getByText(/has not reported a song catalog yet/)).toBeInTheDocument();
    expect(screen.getByLabelText("New word to look for")).toBeEnabled();
  });
});
