/**
 * The song catalog on the dashboard: 👍 / 👎 on the playing track, and the
 * growth panel with this server's keywords. Rendered from documents shaped
 * exactly as the bot writes them.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogGrowth } from "./CatalogGrowth";
import { TrackFeedback } from "./TrackFeedback";
import type { CatalogStatus, TrackFeedback as Feedback } from "../types";

const store = vi.hoisted(() => ({
  status: null as unknown,
  keywords: [] as { id: string; data: () => Record<string, unknown> }[],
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
  onSnapshot: (ref: { kind: string }, next: (snap: unknown) => void) => {
    if (ref.kind === "doc") {
      next({ exists: () => store.status !== null, data: () => store.status });
    } else {
      next({ docs: store.keywords });
    }
    return () => {};
  },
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
  store.keywords = [];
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
