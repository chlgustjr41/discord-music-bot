/**
 * The song catalog on the dashboard: 👍 / 👎 on the playing track, and the
 * growth panel with this server's keywords. Rendered from documents shaped
 * exactly as the bot writes them.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogGrowth } from "./CatalogGrowth";
import { ChannelTaste } from "./ChannelTaste";
import { TrackFeedback } from "./TrackFeedback";
import { setMemberLogin, signOutMember } from "../lib/memberAccess";
import type { CatalogJob, CatalogStatus, CatalogTrack, MusicHistoryEntry, TrackFeedback as Feedback } from "../types";

const store = vi.hoisted(() => ({
  status: null as unknown,
  jobs: null as unknown,
  listeners: new Map<string, (snap: unknown) => void>(),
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
          : store.jobs;
      next({ exists: () => data !== null, data: () => data });
    } else {
      next({ docs: ref.path[2] === "musicHistory" ? store.history : store.keywords });
    }
    store.listeners.set(path, next);
    return () => {};
  },
  setDoc: store.setDoc,
  updateDoc: store.updateDoc,
  addDoc: store.addDoc,
  deleteDoc: store.deleteDoc,
}));

const URL = "https://www.youtube.com/watch?v=now";

function feedback(over: Partial<Feedback> = {}): Feedback {
  return { url: URL, up: 0, down: 0, rejected: false, canUnfit: false, label: "", ...over };
}

beforeEach(() => {
  localStorage.clear();
  store.status = null;
  store.jobs = null;
  store.listeners.clear();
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
  const RATINGS = "https://control.test/control/members";
  const nothing = { value: 0, wrong: false, unfit: false };
  let said: Record<string, unknown>;
  let sent: { url: string; body: Record<string, unknown>; token: string }[];

  beforeEach(() => {
    said = { ...nothing };
    sent = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (init.method !== "POST") {
          return new Response(JSON.stringify({ track: said, playlists: {} }));
        }
        const body = JSON.parse(String(init.body));
        const headers = init.headers as Record<string, string>;
        sent.push({ url: String(url), body, token: headers.Authorization });
        if (body.verdict === "like") said = { ...said, value: body.on ? 1 : 0 };
        else if (body.verdict === "dislike") said = { ...said, value: body.on ? -1 : 0 };
        else said = { ...said, [body.verdict]: body.on };
        return new Response(JSON.stringify({ track: said, text: `Noted: ${body.verdict}` }));
      }),
    );
  });
  afterEach(() => {
    signOutMember(RATINGS);
    vi.unstubAllGlobals();
  });

  const show = (over: Partial<Feedback> = {}, membersUrl: string | null = RATINGS) => (
    <TrackFeedback
      serverId="42" trackUrl={URL} feedback={feedback(over)} membersUrl={membersUrl}
    />
  );
  const signIn = () => setMemberLogin({ token: "a".repeat(64), name: "Ada" });
  const button = (name: string | RegExp) => screen.getByRole("button", { name });

  it("shows nothing until the bot has published feedback for this track", () => {
    const { container, rerender } = render(
      <TrackFeedback serverId="1" trackUrl={URL} feedback={undefined} membersUrl={RATINGS} />,
    );
    expect(container).toBeEmptyDOMElement();
    // Feedback for the track that just ended is not this track's.
    rerender(show({ url: "https://x.test/old" }));
    expect(container).toBeEmptyDOMElement();
    // A bot that cannot tell who is asking has nobody to keep a rating for.
    rerender(show({}, null));
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps taste apart from corrections, and counts people", () => {
    const { rerender } = render(show({ up: 3, down: 1 }));
    const taste = screen.getByRole("group", { name: "Do you like this song?" });
    expect(within(taste).getAllByRole("button")).toHaveLength(2);
    expect(button("Like, 3 people")).toHaveTextContent(/^3$/);
    expect(button("Dislike, 1 person")).toHaveTextContent(/^1$/);
    const fixes = screen.getByRole("group", { name: "Correct the bot’s pick" });
    expect(within(fixes).getAllByRole("button")).toHaveLength(1);
    expect(within(fixes).getByRole("button", { name: "Wrong version of the song" })).toBeVisible();
    rerender(show({ canUnfit: true, label: "rainy day jazz" }));
    expect(button("Doesn't fit “rainy day jazz”")).toBeInTheDocument();
    rerender(show({ rejected: true }));
    expect(screen.getByText(/won't be picked for the song again/)).toBeInTheDocument();
  });

  it("shows what this person said before, and lets them change it or take it back", async () => {
    said = { ...nothing, value: -1 };
    signIn();
    render(show());
    await waitFor(() => expect(button("Dislike")).toHaveAttribute("aria-pressed", "true"));
    fireEvent.click(button("Like"));
    await waitFor(() => expect(button("Like")).toHaveAttribute("aria-pressed", "true"));
    expect(button("Dislike")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("status")).toHaveTextContent("Noted: like");
    fireEvent.click(button("Like"));
    await waitFor(() => expect(button("Like")).toHaveAttribute("aria-pressed", "false"));
    expect(sent.map((s) => s.body)).toEqual([
      { url: URL, verdict: "like", on: true },
      { url: URL, verdict: "like", on: false },
    ]);
    expect(sent[0].url).toBe(`${RATINGS}/ratings/track?guildId=42`);
    expect(sent[0].token).toBe(`Bearer ${"a".repeat(64)}`);
    // Nothing about who said what goes through the shared document.
    expect(store.updateDoc).not.toHaveBeenCalled();
  });

  it("asks who is rating before sending anything", () => {
    render(show());
    expect(screen.queryByText(/Sign in with Discord to save yours/)).toBeNull();
    fireEvent.click(button("Like"));
    expect(screen.getByText(/Sign in with Discord to save yours/)).toBeInTheDocument();
    expect(sent).toEqual([]);
    expect(button("Like")).toHaveAttribute("aria-pressed", "false");
  });

  it("a rating that could not be sent is said so and is not shown as given", async () => {
    signIn();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("offline"))));
    render(show());
    fireEvent.click(button("Like"));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("could not be sent"),
    );
    expect(button("Like")).toHaveAttribute("aria-pressed", "false");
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

function open(membersUrl: string | null = null) {
  vi.spyOn(Date, "now").mockReturnValue(NOW * 1000);
  render(<CatalogGrowth serverId="42" membersUrl={membersUrl} />);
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

const MEMBERS = "https://control.test/control/members";
const fetchMock = vi.fn<(url: string) => Promise<Response>>();

function answer(tracks: unknown[], total = tracks.length) {
  const list = { tag: `t${tracks.length}`, total, tracks };
  fetchMock.mockImplementation(async (url) =>
    url.includes("/suggestions")
      // Without a list of its own: a bot from before there was one.
      ? new Response(JSON.stringify(published.suggested ?? {}), { status: published.suggested ? 200 : 404 })
      : new Response(JSON.stringify(url.includes("/map?") ? published.map : list)),
  );
}

const NO_MAP = { tag: "", regions: [], places: [] };
const published = { map: NO_MAP as unknown, suggested: null as unknown };

/** Signed in, with a bot that answers. */
function asMember() {
  store.status = status();
  published.map = NO_MAP;
  published.suggested = null;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  setMemberLogin({ token: "a".repeat(64), name: "ada" });
}

const songs = async () => {
  const list = await screen.findByRole("list", { name: "Songs in the catalog" });
  return within(list).getAllByRole("listitem");
};
const titles = async () => (await songs()).map((li) => /(Song \d+)/.exec(li.textContent!)![1]);

/** Songs 1 to 4 on the map: 1 is close to 2 and 3, 4 is on its own. */
function publishMap() {
  answer([
    song(1, { title: "Ditto", artist: "NewJeans", genres: ["k-pop"], moods: ["dreamy"], year: 2022,
      about: "Soft drums and a wistful hook." }),
    song(2, { title: "Super Shy", artist: "NewJeans", genres: ["k-pop"], moods: ["bright"], year: 2023 }),
    song(3, { title: "Spring Day", artist: "BTS", genres: ["k-pop"], moods: ["dreamy"], year: 2017 }),
    song(4, { title: "Megalovania", artist: "Toby Fox", genres: ["game soundtrack"], year: 2015 }),
  ]);
  const place = (id: number, closest: number[][]) => [id, id * 100, id * 100, 0, closest];
  published.map = {
    tag: "m1",
    regions: [{ name: "k-pop · dreamy", x: 200, y: 200, songs: 4 }],
    places: [
      place(1, [[2, 80, 0], [3, 60, 1]]), place(2, [[1, 80, 0]]), place(3, [[1, 60, 1]]), place(4, []),
    ],
  };
}

const played = (n: number, title: string, artist: string, playCount: number) => ({
  id: `h${n}`,
  data: () => ({ title, artist, playCount, url: `https://www.youtube.com/watch?v=${n}` }),
});

describe("SongMap", () => {
  beforeEach(() => {
    asMember();
    // No canvas in jsdom: the dots are not drawn, all else is as it is.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => vi.unstubAllGlobals());

  const list = async (name: string) =>
    within(await screen.findByRole("list", { name })).getAllByRole("listitem").map((li) => li.textContent);

  it("finds songs by what they are like, and the songs close to those", async () => {
    publishMap();
    open(MEMBERS);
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
    open(MEMBERS);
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
    open(MEMBERS);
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

  it("says so while there is no map, and still lists the songs", async () => {
    answer([song(1)]);
    open(MEMBERS);
    expect(await screen.findByText(/A map of the songs appears here once/)).toBeInTheDocument();
    expect(await songs()).toHaveLength(1);
  });

  it("takes the songs and the map away from someone who left the server", async () => {
    publishMap();
    vi.useFakeTimers();
    try {
      open(MEMBERS);
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      expect(screen.getByText("Map of songs")).toBeInTheDocument();
      fetchMock.mockImplementation(async () => new Response("{}", { status: 403 }));
      await act(async () => { await vi.advanceTimersByTimeAsync(121_000); });
      expect(screen.getByText(/not in this server/)).toBeInTheDocument();
      expect(screen.queryByText("Map of songs")).not.toBeInTheDocument();
      expect(screen.queryByText(/Ditto/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ChannelTaste", () => {
  beforeEach(asMember);
  afterEach(() => vi.unstubAllGlobals());

  const history = [
    { ...played(1, "Ditto", "NewJeans", 6).data(), id: "a" },
    { ...played(4, "Megalovania", "Toby Fox", 2).data(), id: "b" },
  ] as MusicHistoryEntry[];

  it("names the favourites and suggests songs close to them, ready to queue", async () => {
    publishMap();
    const add = vi.fn();
    render(<ChannelTaste serverId="42" membersUrl={MEMBERS} history={history} busy={false} onAdd={add} />);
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

  it("shows the bot's own suggestions, and when a song was here last", async () => {
    publishMap();
    const longAgo = Date.now() / 1000 - 40 * 86_400;
    published.suggested = { made: 5, songs: [{ id: 3, because: 1, heard: longAgo }, { id: 2, because: 1, heard: 0 }] };
    render(<ChannelTaste serverId="42" membersUrl={MEMBERS} history={history} busy={false} onAdd={() => {}} />);
    const rows = within(await screen.findByRole("list", { name: "You might like" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Spring Day — BTSLike Ditto, 6 plays here: last played 40 days ago");
    expect(rows[1]).toHaveTextContent("Like Ditto, 6 plays here: same artist, both k-pop");
  });

  it("says that songs come back when all of them are resting", async () => {
    publishMap();
    published.suggested = { made: 5, songs: [] };
    render(<ChannelTaste serverId="42" membersUrl={MEMBERS} history={history} busy={false} onAdd={() => {}} />);
    expect(await screen.findByText(/That was all for now/)).toBeInTheDocument();
  });

  it("shows what is played to anyone, and asks for a sign-in for the rest", () => {
    publishMap();
    signOutMember(MEMBERS);
    fetchMock.mockClear();
    render(<ChannelTaste serverId="42" membersUrl={MEMBERS} history={history} busy={false} onAdd={() => {}} />);
    expect(screen.getByText("Favourite artist")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in with Discord" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("works from plays alone when there is no map", async () => {
    answer([song(1)]);
    render(<ChannelTaste serverId="42" membersUrl={MEMBERS} history={history} busy={false} onAdd={() => {}} />);
    expect(await screen.findByText(/No suggestions yet/)).toBeInTheDocument();
    expect(screen.getByText("Favourite artist")).toBeInTheDocument();
    expect(screen.queryByText("Favourite genre")).not.toBeInTheDocument();
  });
});

describe("CatalogTracks", () => {
  beforeEach(() => {
    asMember();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("lists every song with what is known about it, newest first", async () => {
    answer([
      song(1),
      song(201, {
        origin: "play", addedAt: NOW - 7200, duration: 218, released: "2019-11-18", year: 2019,
        language: "Korean", genres: ["k-pop"], moods: ["upbeat"], plays: 4, up: 2,
      }),
      song(2, { state: "missing", url: undefined, origin: "playlist" }),
    ]);
    open(MEMBERS);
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
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${MEMBERS}/catalog?guildId=42`);
    expect(options.headers).toEqual({ Authorization: `Bearer ${"a".repeat(64)}` });
  });

  it("tells songs people brought from songs the growth jobs found", async () => {
    answer([
      song(1), song(2, { origin: "play" }), song(3, { origin: "playlist", addedAt: NOW - 60 }),
      song(4, { addedAt: NOW - 86_400 }),
    ]);
    open(MEMBERS);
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
    answer([song(1, { moods: ["calm"], year: 2020 }), song(2, { artist: "IU" })]);
    open(MEMBERS);
    await songs();
    const box = screen.getByRole("searchbox", { name: "Search the catalog's songs" });
    fireEvent.change(box, { target: { value: "CALM 2020" } });
    expect(await titles()).toEqual(["Song 1"]);
    expect(screen.getByRole("button", { name: "All songs (1)" })).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "polka" } });
    expect(screen.getByText("No songs match.")).toBeInTheDocument();
  });

  it("shows a long list fifty at a time", async () => {
    answer(Array.from({ length: 120 }, (_, i) => song(i)), 500);
    open(MEMBERS);
    expect(await songs()).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "Show more (70 left)" }));
    expect(await songs()).toHaveLength(100);
    expect(screen.getByText("Only the newest 120 of 500 songs are listed.")).toBeInTheDocument();
  });

  it("never links or loads anything but https, and drops what is not a song", async () => {
    answer([
      song(201, { url: "javascript:alert(1)", thumbnail: "https://evil.test/x.png" }),
      "junk", { id: "x" }, null,
    ]);
    open(MEMBERS);
    const rows = await songs();
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).queryByRole("link")).not.toBeInTheDocument();
    expect(rows[0].querySelector("img")).toBeNull();
  });

  it("asks nobody for songs until someone signs in; the rest of the panel stays open", () => {
    answer([]);
    signOutMember(MEMBERS);
    fetchMock.mockClear();
    open(MEMBERS);
    expect(screen.getByRole("button", { name: "Sign in with Discord" })).toBeInTheDocument();
    expect(screen.getByText(/1,204 songs/)).toBeInTheDocument();
    expect(screen.getByLabelText("Add a keyword")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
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
