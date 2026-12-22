/**
 * The song catalog on the dashboard: 👍 / 👎 on the playing track, and the
 * growth panel with this server's keywords. Rendered from documents shaped
 * exactly as the bot writes them.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogGrowth } from "./CatalogGrowth";
import { ChannelTaste } from "./ChannelTaste";
import { TrackFeedback } from "./TrackFeedback";
import type { CatalogJob, CatalogStatus, CatalogTrack, MusicHistoryEntry, TrackFeedback as Feedback } from "../types";

const store = vi.hoisted(() => ({
  status: null as unknown,
  jobs: null as unknown,
  // catalogTracks: page id -> document. No "index" = a bot that lists nothing.
  tracks: {} as Record<string, unknown>,
  listeners: new Map<string, (snap: unknown) => void>(),
  getDoc: vi.fn<(ref: { path: string[] }) => Promise<unknown>>(),
  setDoc: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  keywords: [] as { id: string; data: () => Record<string, unknown> }[],
  history: [] as { id: string; data: () => Record<string, unknown> }[],
  updateDoc: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  addDoc: vi.fn<(...args: unknown[]) => Promise<{ id: string }>>(async () => ({ id: "new" })),
  deleteDoc: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
}));

vi.mock("../firebase", () => ({ db: {} }));
vi.mock("../lib/identity", () => ({
  getIdentityName: () => "Ada",
  getMemberKey: () => "browser-me",
}));
vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, ...path: string[]) => ({ kind: "collection", path }),
  doc: (_db: unknown, ...path: string[]) => ({ kind: "doc", path }),
  serverTimestamp: () => "SERVER_TIME",
  query: (ref: unknown) => ref,
  orderBy: () => null,
  limit: () => null,
  onSnapshot: (ref: { kind: string; path: string[] }, next: (snap: unknown) => void) => {
    const path = ref.path.join("/");
    if (ref.kind === "doc") {
      const data =
        path === "catalogStatus/global"
          ? store.status
          : path === "catalogStatus/jobs"
            ? store.jobs
            : (store.tracks[ref.path[1]] ?? null);
      next({ exists: () => data !== null, data: () => data });
    } else {
      next({ docs: ref.path[2] === "musicHistory" ? store.history : store.keywords });
    }
    store.listeners.set(path, next);
    return () => {};
  },
  getDoc: store.getDoc,
  setDoc: store.setDoc,
  updateDoc: store.updateDoc,
  addDoc: store.addDoc,
  deleteDoc: store.deleteDoc,
}));

const URL = "https://www.youtube.com/watch?v=now";

function feedback(over: Partial<Feedback> = {}): Feedback {
  return { url: URL, up: 0, down: 0, rejected: false, canUnfit: false, label: "", last: null, ...over };
}

beforeEach(() => {
  localStorage.clear();
  store.status = null;
  store.jobs = null;
  store.tracks = {};
  store.listeners.clear();
  store.getDoc.mockReset();
  store.getDoc.mockImplementation(async (ref) => ({ data: () => store.tracks[ref.path[1]] }));
  store.setDoc.mockReset();
  store.setDoc.mockImplementation(async () => {});
  store.keywords = [];
  store.history = [];
  store.updateDoc.mockClear();
  store.addDoc.mockClear();
  store.deleteDoc.mockClear();
  store.updateDoc.mockImplementation(async () => {});
  store.addDoc.mockImplementation(async () => ({ id: "new" }));
});

// ── 👍 / 👎 ──────────────────────────────────────────────────────────────

describe("TrackFeedback", () => {
  it("shows nothing until the bot has published feedback for this track", () => {
    const { container, rerender } = render(
      <TrackFeedback serverId="1" trackUrl={URL} feedback={undefined} />,
    );
    expect(container).toBeEmptyDOMElement();
    // Feedback for the track that just ended is not this track's.
    rerender(
      <TrackFeedback serverId="1" trackUrl={URL} feedback={feedback({ url: "https://x.test/old" })} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("offers the two answers, with the votes so far, and the third only for a playlist pick", () => {
    const { rerender } = render(
      <TrackFeedback serverId="1" trackUrl={URL} feedback={feedback({ up: 3, down: 1 })} />,
    );
    const group = screen.getByRole("group", { name: "Rate this track" });
    expect(within(group).getAllByRole("button")).toHaveLength(2);
    // Icons only: the name is the label, the count a small number beside it.
    const like = screen.getByRole("button", { name: "Like, 3 votes" });
    const dislike = screen.getByRole("button", { name: "Dislike, wrong version, 1 vote" });
    expect(like).toHaveTextContent(/^3$/);
    expect(dislike).toHaveTextContent(/^1$/);
    // The same words appear as a tip on hover and on keyboard focus — for
    // sighted users only, the label already says it to everyone else.
    const tip = within(group).getByText("Like");
    expect(tip).toHaveAttribute("aria-hidden", "true");
    expect(tip.className).toContain("group-hover:opacity-100");
    expect(tip.className).toContain("group-focus-within:opacity-100");
    expect(within(group).getByText("Dislike · wrong version")).toBeInTheDocument();
    rerender(
      <TrackFeedback
        serverId="1"
        trackUrl={URL}
        feedback={feedback({ canUnfit: true, label: "rainy day jazz" })}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Doesn't fit “rainy day jazz”" }),
    ).toBeInTheDocument();
  });

  it("a press writes the vote for the bot, once, and stays pressed after a reload", async () => {
    const { unmount } = render(
      <TrackFeedback serverId="42" trackUrl={URL} feedback={feedback()} />,
    );
    const wrong = screen.getByRole("button", { name: "Dislike, wrong version" });
    expect(wrong).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(wrong);
    await waitFor(() => expect(store.updateDoc).toHaveBeenCalledTimes(1));
    const [ref, patch] = store.updateDoc.mock.calls[0] as [
      { path: string[] },
      { trackVote: Record<string, string> },
    ];
    expect(ref.path).toEqual(["servers", "42"]);
    expect(patch.trackVote).toMatchObject({ url: URL, verdict: "wrong", voter: "browser-me" });
    expect(Object.keys(patch.trackVote).sort()).toEqual(["at", "url", "verdict", "voter"]);
    expect(wrong).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(wrong);
    expect(store.updateDoc).toHaveBeenCalledTimes(1);
    // Still focusable: the press did not throw the keyboard focus away.
    expect(wrong).not.toBeDisabled();

    unmount();
    render(<TrackFeedback serverId="42" trackUrl={URL} feedback={feedback()} />);
    expect(screen.getByRole("button", { name: "Dislike, wrong version" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Like" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("shows the bot's answer to this browser's vote, and nobody else's", () => {
    const last = { voter: "browser-me", verdict: "wrong" as const, text: "Got it — never again." };
    const { rerender } = render(
      <TrackFeedback serverId="1" trackUrl={URL} feedback={feedback({ last })} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Got it — never again.");
    rerender(
      <TrackFeedback
        serverId="1"
        trackUrl={URL}
        feedback={feedback({ last: { ...last, voter: "someone-else" } })}
      />,
    );
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    // But everyone is told when the playing video has been marked wrong.
    rerender(<TrackFeedback serverId="1" trackUrl={URL} feedback={feedback({ rejected: true })} />);
    expect(screen.getByRole("status")).toHaveTextContent("won't be picked for the song again");
  });

  it("a vote that could not be sent is said so and can be pressed again", async () => {
    store.updateDoc.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<TrackFeedback serverId="1" trackUrl={URL} feedback={feedback()} />);
    const good = screen.getByRole("button", { name: "Like" });
    fireEvent.click(good);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("could not be sent"),
    );
    expect(good).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(good);
    await waitFor(() => expect(store.updateDoc).toHaveBeenCalledTimes(2));
    expect(good).toHaveAttribute("aria-pressed", "true");
  });
});

// ── the growth panel ─────────────────────────────────────────────────────

const NOW = 1_800_000_000;

function status(over: Partial<CatalogStatus> = {}): CatalogStatus {
  return {
    songs: 1204,
    playable: 980,
    described: 900,
    grown: 400,
    confirmed: 30,
    rejected: 4,
    addedLately: 37,
    recent: [
      { title: "Ditto", artist: "NewJeans" },
      { title: "Untitled", artist: "" },
    ],
    schedule: {
      keywordsEnabled: true,
      intervalHours: 168,
      dailySearches: 2,
      searchesToday: 1,
      perServerLimit: 10,
    },
    builtinKeywords: [
      { keyword: "K-pop", status: "scheduled", lastRunAt: NOW - 7200, lastAdded: 12, nextRunAt: NOW + 86_400 * 3 },
    ],
    playlists: [{ name: "Top 100 Songs Global", lastReadAt: NOW - 3600, newEntries: 5 }],
    ...over,
  };
}

const row = (id: string, data: Record<string, unknown>) => ({ id, data: () => data });

function open() {
  vi.spyOn(Date, "now").mockReturnValue(NOW * 1000);
  render(<CatalogGrowth serverId="42" />);
  fireEvent.click(screen.getByRole("button", { name: /Song Catalog/ }));
}

describe("CatalogGrowth", () => {
  it("shows what the catalog holds, how searches are rationed, and what arrived", () => {
    store.status = status();
    open();
    expect(
      screen.getByText("1,204 songs · 980 ready to play · 37 added this week"),
    ).toBeInTheDocument();
    expect(screen.getByText(/Each keyword is searched every 7 days/)).toHaveTextContent(
      "at most 2 searches a day across all keywords (1 left today)",
    );
    const builtin = screen.getByRole("list", { name: "Always searched on this bot" });
    expect(within(builtin).getByText("K-pop").closest("li")).toHaveTextContent(
      "Searched 2 hours ago · 12 new songs · next search in 3 days",
    );
    expect(within(builtin).getByText("Top 100 Songs Global").closest("li")).toHaveTextContent(
      "chart read 1 hour ago, 5 new",
    );
    const recent = screen.getByRole("list", { name: "Recently added" });
    expect(within(recent).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Ditto — NewJeans",
      "Untitled",
    ]);
  });

  it("lists this server's keywords with where each stands", () => {
    store.status = status();
    store.keywords = [
      row("b", { keyword: "IU", addedBy: "Ada", status: "queued", lastRunAt: 0, lastAdded: 0, nextRunAt: 0, addedAt: { toMillis: () => 2000 } }),
      row("a", { keyword: "city pop", addedBy: "Bo", status: "failed", lastRunAt: 0, lastAdded: 0, nextRunAt: NOW + 6 * 3600, addedAt: { toMillis: () => 1000 } }),
      row("c", { keyword: "just typed", addedBy: "Ada", addedAt: null }),
      row("junk", { keyword: { not: "text" } }),
    ];
    open();
    const mine = screen.getByRole("list", { name: "This server's keywords (3 of 10)" });
    const items = within(mine).getAllByRole("listitem");
    // Oldest first; the row still waiting for the server's time is last.
    expect(items.map((li) => li.querySelector("p")?.textContent)).toEqual([
      "city pop",
      "IU",
      "just typed",
    ]);
    expect(items[0]).toHaveTextContent("The last search failed — trying again in 6 hours · added by Bo");
    expect(items[1]).toHaveTextContent("Queued for its first search · added by Ada");
    expect(items[2]).toHaveTextContent("Waiting for the bot to see it");
  });

  it("adds a keyword exactly as the rules accept it", async () => {
    store.status = status();
    open();
    const input = screen.getByLabelText("Add a keyword");
    fireEvent.change(input, { target: { value: "  game   soundtracks " } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(store.addDoc).toHaveBeenCalledTimes(1));
    const [ref, data] = store.addDoc.mock.calls[0] as [{ path: string[] }, unknown];
    expect(ref.path).toEqual(["servers", "42", "growKeywords"]);
    expect(data).toEqual({ keyword: "game soundtracks", addedBy: "Ada", addedAt: "SERVER_TIME" });
    await waitFor(() => expect(input).toHaveValue(""));
    expect(screen.getByRole("status")).toHaveTextContent("Added “game soundtracks”.");
  });

  it.each([
    ["x", "Enter a keyword of at least 2 characters."],
    ["https://evil.test/list", "Enter a keyword as a name, such as an artist or a genre — not a link."],
    ["iu", "The keyword “iu” is already on the list."],
  ])("refuses %j, says why next to the field, and sends nothing", (typed, message) => {
    store.status = status();
    store.keywords = [row("a", { keyword: "IU", addedAt: { toMillis: () => 1 } })];
    open();
    const input = screen.getByLabelText("Add a keyword");
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(
      screen.getByText(message).id,
    );
    expect(input).toHaveFocus();
    expect(store.addDoc).not.toHaveBeenCalled();
    // Typing again clears the error.
    fireEvent.change(input, { target: { value: "jazz" } });
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("stops at the server's limit", () => {
    store.status = status({ schedule: { ...status().schedule, perServerLimit: 2 } });
    store.keywords = [
      row("a", { keyword: "IU", addedAt: { toMillis: () => 1 } }),
      row("b", { keyword: "jazz", addedAt: { toMillis: () => 2 } }),
    ];
    open();
    fireEvent.change(screen.getByLabelText("Add a keyword"), { target: { value: "polka" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(
      screen.getByText("This server already has 2 keywords. Remove one to add another."),
    ).toBeInTheDocument();
    expect(store.addDoc).not.toHaveBeenCalled();
  });

  it("removes a keyword, by a button that names it", async () => {
    store.status = status();
    store.keywords = [row("abc", { keyword: "city pop", addedAt: { toMillis: () => 1 } })];
    open();
    fireEvent.click(screen.getByRole("button", { name: "Remove keyword city pop" }));
    await waitFor(() => expect(store.deleteDoc).toHaveBeenCalledTimes(1));
    expect((store.deleteDoc.mock.calls[0][0] as { path: string[] }).path).toEqual([
      "servers", "42", "growKeywords", "abc",
    ]);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Removed “city pop”."),
    );
  });

  it("says so when the bot has no catalog, or has keyword searches switched off", () => {
    store.status = null;
    open();
    expect(screen.getByText(/has not reported a song catalog yet/)).toBeInTheDocument();
    expect(screen.getByText(/None yet\. Add an artist/)).toBeInTheDocument();
  });

  it("says when keyword searches are switched off on the bot", () => {
    store.status = status({
      schedule: { ...status().schedule, keywordsEnabled: false },
      builtinKeywords: [],
      playlists: [],
    });
    store.keywords = [row("a", { keyword: "IU", status: "off", addedAt: { toMillis: () => 1 } })];
    open();
    expect(screen.getByText(/Keyword searches are switched off on this bot, so/)).toBeInTheDocument();
    expect(screen.getByText(/Saved, but keyword searches are switched off/)).toBeInTheDocument();
    expect(screen.queryByText("Always searched on this bot")).not.toBeInTheDocument();
  });
});

// ── the songs ────────────────────────────────────────────────────────────

function song(id: number, over: Partial<CatalogTrack> = {}): CatalogTrack {
  return {
    id, title: `Song ${id}`, artist: "Act", origin: "growth", state: "ready", described: true,
    addedAt: NOW - 86_400 * 30, url: `https://www.youtube.com/watch?v=${id}`, ...over,
  };
}

function publish(pages: Record<string, CatalogTrack[]>, total?: number) {
  store.tracks = Object.fromEntries(
    Object.entries(pages).map(([id, tracks]) => [id, { tracks: JSON.stringify(tracks) }]),
  );
  store.tracks.index = {
    total: total ?? Object.values(pages).flat().length,
    pages: Object.entries(pages).map(([id, tracks]) => ({ id, hash: JSON.stringify(tracks) })),
  };
}

const songs = async () => {
  const list = await screen.findByRole("list", { name: "Songs in the catalog" });
  return within(list).getAllByRole("listitem");
};
const titles = async () => (await songs()).map((li) => /(Song \d+)/.exec(li.textContent!)![1]);

/** Songs 1 to 4 on the map: 1 is close to 2 and 3, 4 is on its own. */
function publishMap() {
  publish({
    p0: [
      song(1, { title: "Ditto", artist: "NewJeans", genres: ["k-pop"], moods: ["dreamy"], year: 2022,
        about: "Soft drums and a wistful hook." }),
      song(2, { title: "Super Shy", artist: "NewJeans", genres: ["k-pop"], moods: ["bright"], year: 2023 }),
      song(3, { title: "Spring Day", artist: "BTS", genres: ["k-pop"], moods: ["dreamy"], year: 2017 }),
      song(4, { title: "Megalovania", artist: "Toby Fox", genres: ["game soundtrack"], year: 2015 }),
    ],
  });
  const place = (id: number, closest: number[][]) => [id, id * 100, id * 100, 0, closest];
  store.tracks.map = {
    songs: 4,
    regions: JSON.stringify([{ name: "k-pop · dreamy", x: 200, y: 200, songs: 4 }]),
    pages: [{ id: "m0", hash: "one" }],
  };
  store.tracks.m0 = {
    places: JSON.stringify([
      place(1, [[2, 80, 0], [3, 60, 1]]), place(2, [[1, 80, 0]]), place(3, [[1, 60, 1]]), place(4, []),
    ]),
  };
}

const played = (n: number, title: string, artist: string, playCount: number) => ({
  id: `h${n}`,
  data: () => ({ title, artist, playCount, url: `https://www.youtube.com/watch?v=${n}` }),
});

describe("SongMap", () => {
  beforeEach(() => {
    store.status = status();
    // No canvas in jsdom: the dots are not drawn, all else is as it is.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  const list = async (name: string) =>
    within(await screen.findByRole("list", { name })).getAllByRole("listitem").map((li) => li.textContent);

  it("finds songs by what they are like, and the songs close to those", async () => {
    publishMap();
    open();
    fireEvent.change(await screen.findByRole("searchbox", { name: "Search the map" }), {
      target: { value: "wistful" },
    });
    expect(await list("Found")).toEqual(["Ditto — NewJeans"]);
    expect(await list("Similar to those")).toEqual([
      "Super Shy — NewJeanslike Ditto: same artist, both k-pop, from the same years",
      "Spring Day — BTSlike Ditto: similar sound and theme, both k-pop, both feel dreamy",
    ]);
    expect(screen.getByText("1 song found, 2 similar songs nearby.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the map" }), {
      target: { value: "polka" },
    });
    expect(await screen.findByText("Nothing matches “polka”.")).toBeInTheDocument();
  });

  it("tells about a chosen song in full", async () => {
    publishMap();
    store.history = [played(1, "Ditto", "NewJeans", 6)];
    open();
    fireEvent.click(await screen.findByRole("button", { name: "What we play" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Ditto/ }));
    const card = screen.getByRole("region", { name: "Chosen song" });
    expect(card).toHaveTextContent("2022 · 6 plays here · #1 artist here");
    expect(card).toHaveTextContent("Soft drums and a wistful hook.");
    expect(card).toHaveTextContent("In the area “k-pop · dreamy”");
    expect(within(card).getByRole("link", { name: "Ditto" })).toHaveAttribute(
      "href", "https://www.youtube.com/watch?v=1",
    );
  });

  it("follows what is played here as it is played", async () => {
    publishMap();
    store.history = [played(4, "Megalovania", "Toby Fox", 2)];
    open();
    fireEvent.click(await screen.findByRole("button", { name: "What we play" }));
    expect(await list("Played here")).toEqual(["Megalovania — Toby Fox2 plays"]);
    expect(screen.queryByRole("list", { name: "You might like" })).not.toBeInTheDocument();
    act(() => {
      store.listeners.get("servers/42/musicHistory")!({
        docs: [played(1, "Ditto", "NewJeans", 3), played(4, "Megalovania", "Toby Fox", 2)],
      });
    });
    expect(await list("Played here")).toHaveLength(2);
    expect((await list("You might like"))[0]).toMatch(/^Super Shy/);
  });

  it("says so while there is no map, and never half of one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    publishMap();
    store.getDoc.mockImplementation(async (ref) => {
      if (ref.path[1] === "m0") throw new Error("offline");
      return { data: () => store.tracks[ref.path[1]] };
    });
    open();
    expect(await screen.findByText(/A map of the songs appears here once/)).toBeInTheDocument();
  });
});

describe("ChannelTaste", () => {
  const history = [
    { ...played(1, "Ditto", "NewJeans", 6).data(), id: "a" },
    { ...played(4, "Megalovania", "Toby Fox", 2).data(), id: "b" },
  ] as MusicHistoryEntry[];

  it("names the favourites and suggests songs close to them, ready to queue", async () => {
    publishMap();
    const add = vi.fn();
    render(<ChannelTaste history={history} busy={false} onAdd={add} />);
    const list = await screen.findByRole("list", { name: "You might like" });
    expect(screen.getByText("Favourite artist").parentElement).toHaveTextContent("NewJeans6 plays");
    expect(screen.getByText("Favourite genre").parentElement).toHaveTextContent("k-pop6 plays");
    expect(screen.getByText("Favourite mood").parentElement).toHaveTextContent("dreamy6 plays");
    expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent(
      "Like Ditto, 6 plays here: same artist, both k-pop, from the same years",
    );
    fireEvent.click(within(list).getByRole("button", { name: "Add Super Shy to the queue" }));
    expect(add.mock.calls[0][1]).toMatchObject({ url: "https://www.youtube.com/watch?v=2" });
  });

  it("works from plays alone when there is no map", async () => {
    render(<ChannelTaste history={history} busy={false} onAdd={() => {}} />);
    expect(await screen.findByText(/No suggestions yet/)).toBeInTheDocument();
    expect(screen.getByText("Favourite artist")).toBeInTheDocument();
    expect(screen.queryByText("Favourite genre")).not.toBeInTheDocument();
  });
});

describe("CatalogTracks", () => {
  beforeEach(() => {
    store.status = status();
  });

  it("lists every song with what is known about it, newest first", async () => {
    publish({
      p1: [song(201, {
        origin: "play", addedAt: NOW - 7200, duration: 218, released: "2019-11-18", year: 2019,
        language: "Korean", genres: ["k-pop"], moods: ["upbeat"], plays: 4, up: 2,
      })],
      p0: [song(1), song(2, { state: "missing", url: undefined, origin: "playlist" })],
    });
    open();
    const [first, second, third] = await songs();
    expect(first).toHaveTextContent("Song 201 — Act");
    expect(first).toHaveTextContent("Person · asked for by name");
    expect(first).toHaveTextContent("added 2 hours ago");
    expect(first).toHaveTextContent("3:38 · 2019-11-18 · Korean · 4 plays · 2 👍");
    expect(first).toHaveTextContent("k-pop, upbeat");
    expect(within(first).getByRole("link", { name: "Song 201" })).toHaveAttribute(
      "href", "https://www.youtube.com/watch?v=201",
    );
    expect(second).toHaveTextContent("Person · AI playlist request");
    expect(second).toHaveTextContent("Not found on YouTube");
    expect(within(second).queryByRole("link")).not.toBeInTheDocument();
    expect(third).toHaveTextContent("Growth job");
    // The list says it better than ten bare names do.
    expect(screen.queryByText("Recently added")).not.toBeInTheDocument();
  });

  it("tells songs people brought from songs the growth jobs found", async () => {
    publish({
      p0: [
        song(1), song(2, { origin: "play" }), song(3, { origin: "playlist", addedAt: NOW - 60 }),
        song(4, { addedAt: NOW - 86_400 }),
      ],
    });
    open();
    expect(await titles()).toHaveLength(4);
    const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    press("Added by growth jobs (2)");
    expect(await titles()).toEqual(["Song 4", "Song 1"]);
    press("Added by people (2)");
    expect(await titles()).toEqual(["Song 3", "Song 2"]);
    press("Added this week (2)");
    expect(await titles()).toEqual(["Song 3", "Song 4"]);
    expect(screen.getByRole("button", { name: "Added this week (2)" })).toHaveAttribute(
      "aria-pressed", "true",
    );
  });

  it("searches titles, artists and descriptions, and counts what matches", async () => {
    publish({ p0: [song(1, { moods: ["calm"], year: 2020 }), song(2, { artist: "IU" })] });
    open();
    await songs();
    const box = screen.getByRole("searchbox", { name: "Search the catalog's songs" });
    fireEvent.change(box, { target: { value: "CALM 2020" } });
    expect(await titles()).toEqual(["Song 1"]);
    expect(screen.getByRole("button", { name: "All songs (1)" })).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "polka" } });
    expect(screen.getByText("No songs match.")).toBeInTheDocument();
  });

  it("shows a long list fifty at a time", async () => {
    publish({ p0: Array.from({ length: 120 }, (_, i) => song(i)) }, 500);
    open();
    expect(await songs()).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "Show more (70 left)" }));
    expect(await songs()).toHaveLength(100);
    expect(screen.getByText("Only the newest 120 of 500 songs are listed.")).toBeInTheDocument();
  });

  it("fetches again only the page that changed", async () => {
    publish({ p1: [song(201)], p0: [song(1)] });
    open();
    await songs();
    expect(store.getDoc).toHaveBeenCalledTimes(2);
    publish({ p1: [song(202, { addedAt: NOW }), song(201)], p0: [song(1)] });
    await act(async () => {
      const index = store.tracks.index;
      store.listeners.get("catalogTracks/index")!({ exists: () => true, data: () => index });
    });
    expect(await titles()).toEqual(["Song 202", "Song 201", "Song 1"]);
    expect(store.getDoc.mock.calls.map(([ref]) => ref.path[1])).toEqual(["p1", "p0", "p1"]);
  });

  it("never links or loads anything but https, and survives a bad page", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    publish({
      p1: [song(201, { url: "javascript:alert(1)", thumbnail: "https://evil.test/x.png" })],
      p0: [song(1)],
      p2: [song(401)],
    });
    store.tracks.p0 = { tracks: "{not json" };
    store.getDoc.mockImplementation(async (ref) => {
      if (ref.path[1] === "p2") throw new Error("offline");
      return { data: () => store.tracks[ref.path[1]] };
    });
    open();
    const rows = await songs();
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).queryByRole("link")).not.toBeInTheDocument();
    expect(rows[0].querySelector("img")).toBeNull();
    expect(screen.getByText(/Some songs could not be loaded/)).toBeInTheDocument();
  });
});

// ── the jobs ─────────────────────────────────────────────────────────────

describe("CatalogJobs", () => {
  const job = (over: Partial<CatalogJob> = {}): CatalogJob => ({
    available: true, state: "idle", text: "", at: 0, readyAt: 0, ...over,
  });
  const jobs = (over: Record<string, CatalogJob> = {}) => ({
    jobs: {
      "grow-playlists": job(), "grow-keywords": job(), "find-links": job(), describe: job(),
      ...over,
    },
  });
  const button = (label: string) => screen.getByRole("button", { name: `Run now: ${label}` });
  const answer = (data: unknown) =>
    act(async () => {
      store.listeners.get("catalogStatus/jobs")!({ exists: () => true, data: () => data });
    });

  beforeEach(() => {
    store.status = status();
    store.jobs = jobs();
  });

  it("has a button for each job, and none for a bot that offers no runs", () => {
    open();
    const list = screen.getByRole("list", { name: "Growth jobs" });
    expect(within(list).getAllByRole("button")).toHaveLength(4);
    expect(list).toHaveTextContent("Uses one of the day's 2 searches (1 left)");
  });

  it("no jobs published: no section", () => {
    store.jobs = null;
    open();
    expect(screen.queryByText("Growth jobs")).not.toBeInTheDocument();
  });

  it("a press asks the bot once, follows the run, and rests after it", async () => {
    open();
    const run = button("Find missing links");
    fireEvent.click(run);
    fireEvent.click(run);
    expect(store.setDoc).toHaveBeenCalledTimes(1);
    const [ref, data] = store.setDoc.mock.calls[0] as [{ path: string[] }, unknown];
    expect(ref.path).toEqual(["servers", "42", "catalogRuns", "find-links"]);
    expect(data).toEqual({ at: "SERVER_TIME" });
    expect(screen.getByText("Asking the bot…")).toBeInTheDocument();
    // Another job can still be asked for, and focus was not thrown away.
    expect(button("Describe songs")).not.toHaveAttribute("aria-disabled", "true");
    expect(run).not.toHaveAttribute("disabled");

    await answer(jobs({ "find-links": job({ state: "running", at: NOW }) }));
    expect(screen.getByText("Running now…")).toBeInTheDocument();
    await answer(jobs({
      "find-links": job({ state: "done", at: NOW + 9, readyAt: NOW + 309, text: "Looked up 3 songs: 2 found." }),
    }));
    expect(screen.getByText("Looked up 3 songs: 2 found.")).toBeInTheDocument();
    expect(run).toHaveTextContent("Resting");
    fireEvent.click(run);
    expect(store.setDoc).toHaveBeenCalledTimes(1);
  });

  it("says why a job cannot run, or did not", () => {
    store.jobs = jobs({
      "grow-playlists": job({ available: false }),
      "grow-keywords": job({ state: "failed", at: NOW - 600, text: "Today's 2 web searches are used up." }),
    });
    open();
    expect(screen.getByText("No chart playlists are set up on this bot.")).toBeInTheDocument();
    fireEvent.click(button("Read chart playlists"));
    expect(store.setDoc).not.toHaveBeenCalled();
    expect(screen.getByText("Today's 2 web searches are used up.")).toBeInTheDocument();
    expect(button("Search for a keyword")).toHaveTextContent("Run now");
  });

  it("a request that could not be sent, or is never answered, is said so", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      store.setDoc.mockRejectedValueOnce(new Error("offline"));
      open();
      await act(async () => {
        fireEvent.click(button("Describe songs"));
      });
      expect(screen.getByText(/could not be sent/)).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(button("Describe songs"));
      });
      expect(screen.getByText("Asking the bot…")).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expect(screen.getByText(/The bot has not answered/)).toBeInTheDocument();
      expect(button("Describe songs")).toHaveTextContent("Run now");
    } finally {
      vi.useRealTimers();
    }
  });
});
