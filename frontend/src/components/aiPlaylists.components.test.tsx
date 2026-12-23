/**
 * The AI Playlists section: where each playlist's songs came from, and the
 * record of how it was made. Rendered from documents shaped exactly as the
 * bot saves them.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiBuildRecord } from "./AiBuildRecord";
import { AiPlaylists } from "./AiPlaylists";
import { setMemberLogin, signOutMember } from "../lib/memberAccess";
import type { AiLogEntry, AiPlaylist } from "../types";

const store = vi.hoisted(() => ({ docs: [] as { id: string; data: () => unknown }[] }));

vi.mock("../firebase", () => ({ db: {} }));
vi.mock("../lib/identity", () => ({ getIdentityName: () => "Ada" }));
vi.mock("firebase/firestore", () => ({
  collection: (...path: unknown[]) => ({ path }),
  doc: (...path: unknown[]) => ({ path }),
  onSnapshot: (_ref: unknown, next: (snap: unknown) => void) => {
    next({ docs: store.docs });
    return () => {};
  },
  getDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
}));

const cand = (n: number) => ({ title: `Song ${n}`, artist: `Artist ${n}` });

const WEB_LOG: AiLogEntry[] = [
  {
    t: 6.2,
    kind: "search",
    queries: ["kpop hits 2026", "melon chart top 100"],
    sources: ["melon.com", "billboard.com"],
    note: "Chosen from the Melon and Billboard K-pop charts.",
    reasoning: [
      "Read the request as current K-pop hits, 30 songs.",
      "Searched the Melon weekly chart and kept the top entries.",
    ],
    criteria: ["K-pop", "released in 2026"],
    effort: "thorough",
    tier: "astra",
    model: "gpt-6.3-astra",
    fellBack: false,
    searches: 3,
    found: 64,
    added: 64,
    taste: false,
  },
  { t: 7.0, kind: "pick", candidate: cand(1), reason: "No. 1 on Melon this week", track: { title: "Song 1 (Official MV)", artist: "HYBE" }, how: "title+artist" },
  { t: 7.1, kind: "skip", candidate: cand(2), why: "no-match" },
  { t: 7.9, kind: "pick", candidate: cand(3), track: { title: "봄날", artist: "HYBE" }, how: "artist" },
];

function playlist(over: Partial<AiPlaylist> = {}): AiPlaylist {
  return {
    name: "kpop",
    tracks: [
      { title: "Song 1 (Official MV)", artist: "HYBE", url: "https://youtu.be/a", thumbnail: "", duration: 200 },
    ],
    createdBy: "AI",
    createdAt: null,
    topic: "kpop",
    source: "web",
    prompt: "create a new kpop playlist of 30 songs",
    basis: ["web"],
    log: WEB_LOG,
    stats: { searched: true, found: 64, picked: 2, skipped: 1, seconds: 8.4 },
    ...over,
  };
}

describe("AiBuildRecord", () => {
  it("labels a web search and shows what was searched, read and noted", () => {
    render(<AiBuildRecord playlist={playlist()} />);
    expect(screen.getByText("Web search")).toBeInTheDocument();
    expect(
      screen.getByText("Searched for: “kpop hits 2026”, “melon chart top 100”"),
    ).toBeInTheDocument();
    expect(screen.getByText("Read: melon.com, billboard.com")).toBeInTheDocument();
    expect(
      screen.getByText("Chosen from the Melon and Billboard K-pop charts."),
    ).toBeInTheDocument();
    // Site names are text, never links.
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("shows the conditions, how the checks went, and why a song was left out", () => {
    const log: AiLogEntry[] = [
      {
        t: 1,
        kind: "conditions",
        filters: { dateFrom: "2026-06-22", dateTo: "2026-12-22", performer: "female" },
        checks: ["Released from 2026-06-22 to 2026-12-22"],
        fresh: true,
      },
      ...WEB_LOG,
      {
        t: 8,
        kind: "skip",
        candidate: { title: "DDU-DU DDU-DU", artist: "BLACKPINK" },
        why: "date",
        detail: "released 2018-06-15",
      },
      {
        t: 9,
        kind: "check",
        rules: ["Released from 2026-06-22 to 2026-12-22"],
        passed: 12,
        rejected: { date: 8, artist: 1 },
        confirmed: 10,
        missing: 8,
        note: "Left out: 8 released outside the period asked for.",
      },
    ];
    render(<AiBuildRecord playlist={playlist({ log })} />);
    expect(screen.getByText("Released: 2026-06-22 to 2026-12-22")).toBeInTheDocument();
    expect(screen.getByText("Performed by: female artists")).toBeInTheDocument();
    expect(screen.getByText(/songs from earlier searches were not reused/)).toBeInTheDocument();
    expect(
      screen.getByText("outside the period asked for (released 2018-06-15)"),
    ).toBeInTheDocument();
    expect(screen.getByText(/12 passed, 9 did not fit and were left out/)).toHaveTextContent(
      "A music store confirmed 10 of the release dates.",
    );
  });

  it("opens with what the user was heard to say", () => {
    render(<AiBuildRecord playlist={playlist()} />);
    const words = screen.getByText("“create a new kpop playlist of 30 songs”");
    expect(words.tagName).toBe("BLOCKQUOTE");
    expect(words.closest("figure")).toHaveTextContent("Your request, as it was heard");
  });

  it("says how the request was read, and what was heard when a name was corrected", () => {
    const read = {
      t: 0,
      kind: "understand" as const,
      heard: "new genes",
      topic: "NewJeans",
      changed: true,
      title: "NewJeans Songs",
      summary: "Songs by NewJeans.",
    };
    const { rerender } = render(<AiBuildRecord playlist={playlist({ log: [read, ...WEB_LOG] })} />);
    expect(screen.getByText(/Heard/).parentElement).toHaveTextContent(
      "Heard “new genes” — understood as “NewJeans”",
    );
    expect(screen.getByText(/Read as:/).parentElement).toHaveTextContent(
      "Read as: Songs by NewJeans.",
    );
    // Heard right: nothing to correct, so nothing is claimed.
    rerender(
      <AiBuildRecord
        playlist={playlist({ log: [{ ...read, heard: "kpop", topic: "kpop", changed: false }, ...WEB_LOG] })}
      />,
    );
    expect(screen.queryByText(/understood as/)).not.toBeInTheDocument();
  });

  it("shows the effort the search ran at and what each song was checked against", () => {
    render(<AiBuildRecord playlist={playlist()} />);
    expect(
      screen.getByText("Search effort: Thorough — up to four searches, every song verified"),
    ).toBeInTheDocument();
    const list = screen.getByText("Checked every song against").nextElementSibling!;
    expect(within(list as HTMLElement).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "K-pop",
      "released in 2026",
    ]);
  });

  it("names the model tier and the exact model that answered", () => {
    render(<AiBuildRecord playlist={playlist()} />);
    expect(screen.getByText("Model: Astra (gpt-6.3-astra)")).toBeInTheDocument();
  });

  it("says so when the chosen tier was unavailable and the standard model answered", () => {
    const log = [
      { ...(WEB_LOG[0] as object), model: "gpt-4o-mini", fellBack: true },
    ] as AiLogEntry[];
    render(<AiBuildRecord playlist={playlist({ log })} />);
    expect(
      screen.getByText(
        "Model: Astra was chosen but was not available, so the standard model (gpt-4o-mini) answered instead.",
      ),
    ).toBeInTheDocument();
  });

  it("labels the bot's default model as standard, and omits the line when unknown", () => {
    const standard = [{ ...(WEB_LOG[0] as object), tier: "", model: "gpt-4o-mini" }] as AiLogEntry[];
    const { unmount } = render(<AiBuildRecord playlist={playlist({ log: standard })} />);
    expect(screen.getByText("Model: standard (gpt-4o-mini)")).toBeInTheDocument();
    unmount();
    const old = [{ ...(WEB_LOG[0] as object), tier: undefined, model: undefined }] as AiLogEntry[];
    render(<AiBuildRecord playlist={playlist({ log: old })} />);
    expect(screen.queryByText(/^Model:/)).not.toBeInTheDocument();
  });

  it("says nothing about effort or checks for a record that has none", () => {
    const log = [{ ...(WEB_LOG[0] as object), effort: undefined, criteria: undefined }] as AiLogEntry[];
    render(<AiBuildRecord playlist={playlist({ log })} />);
    expect(screen.queryByText(/Search effort:/)).not.toBeInTheDocument();
    expect(screen.queryByText("Checked every song against")).not.toBeInTheDocument();
  });

  it("shows the AI's reasoning step by step, as it wrote it", () => {
    render(<AiBuildRecord playlist={playlist()} />);
    const list = screen.getByText("The AI’s reasoning").nextElementSibling!;
    expect(within(list as HTMLElement).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Read the request as current K-pop hits, 30 songs.",
      "Searched the Melon weekly chart and kept the top entries.",
    ]);
  });

  const cells = () =>
    within(screen.getByRole("table", { name: "Settings and time" }))
      .getAllByRole("row")
      .map((row) => Array.from(row.children, (c) => c.textContent));

  it("shows the model, effort and time of every step in one table that adds up", () => {
    const timing: AiPlaylist["timing"] = [
      { stage: "understand", seconds: 1.2, model: "gpt-4o-mini" },
      { stage: "catalog", seconds: 0.3, model: "" },
      { stage: "search", seconds: 61.5, model: "gpt-6.2-sol", tier: "sol", effort: "thorough",
        thinking: "high", searches: 3, fellBack: false },
      { stage: "search", seconds: 9, model: "gpt-4o-mini", tier: "sol", effort: "thorough",
        thinking: "", searches: 1, fellBack: true },
      { stage: "pick", seconds: 7, model: "" },
    ];
    const stats = { searched: true, found: 64, picked: 2, skipped: 1, seconds: 80 };
    render(<AiBuildRecord playlist={playlist({ timing, stats })} />);
    expect(cells()).toEqual([
      ["Step", "Model", "Effort", "Time"],
      ["Understanding the request", "gpt-4o-mini", "Model default", "1.2 s"],
      ["Choosing from the song catalog", "—", "—", "0.3 s"],
      ["Searching the web (3 searches)", "Sol gpt-6.2-sol", "Thoroughthinking: high", "1 min 2 s"],
      ["Searching the web (1 search)", "gpt-4o-miniSol was not available", "Thorough", "9 s"],
      ["Checking songs and finding them on YouTube", "No AI", "—", "7 s"],
      ["Everything else", "No AI", "—", "1 s"],
      ["Total", "1 min 20 s"],
    ]);
  });

  it("shows what an older playlist recorded, without inventing times", () => {
    render(<AiBuildRecord playlist={playlist()} />);
    expect(cells()).toEqual([
      ["Step", "Model", "Effort", "Time"],
      ["Searching the web (3 searches)", "Astra gpt-6.3-astra", "Thorough", "not measured"],
      ["Total", "8.4 s"],
    ]);
  });

  it("lists every candidate in order with the decision in words", () => {
    render(<AiBuildRecord playlist={playlist()} />);
    const list = screen.getByText("Songs considered, in order (3)").nextElementSibling!;
    const rows = within(list as HTMLElement).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      "PickedArtist 1 – Song 1Suggested because: No. 1 on Melon this weekYouTube: HYBE – Song 1 (Official MV) — title and artist both matched",
      "SkippedArtist 2 – Song 2no matching video on YouTube",
      "PickedArtist 3 – Song 3YouTube: HYBE – 봄날 — first result by the artist — the title did not match",
    ]);
    expect(
      screen.getByText("2 picked of 3 considered · 1 had no match · took 8.4 s"),
    ).toBeInTheDocument();
  });

  it("never presents reused songs as a new search", () => {
    const log: AiLogEntry[] = [
      {
        t: 0,
        kind: "pool",
        size: 58,
        searchedAt: Date.UTC(2026, 11, 10, 12) / 1000,
        queries: ["kpop hits 2026"],
        sources: ["melon.com"],
        note: "From the Melon chart.",
      },
      { t: 0.1, kind: "pick", candidate: cand(4), track: cand(4), how: "remembered" },
    ];
    render(<AiBuildRecord playlist={playlist({ basis: ["pool"], log })} />);
    expect(screen.getByText("Earlier web search")).toBeInTheDocument();
    expect(screen.queryByText("Web search")).not.toBeInTheDocument();
    expect(screen.getByText(/No new web search was run for this playlist/)).toHaveTextContent(
      /drawn from 58 found by a web search on .*2026/,
    );
    expect(screen.getByText("its link was already known")).toBeInTheDocument();
  });

  it("says when the songs came from the bot's own catalog, and how they were chosen", () => {
    const log: AiLogEntry[] = [
      {
        t: 1.2,
        kind: "catalog",
        outcome: "picked",
        size: 840,
        matched: 96,
        considered: 96,
        chosen: 12,
        note: "Chose the fastest tracks, two per group at most.",
        criteria: ["released in 2025 or 2026"],
        filters: {
          artists: [],
          excludeArtists: ["BLACKPINK"],
          dateFrom: "2025-01-01",
          dateTo: "2026-12-20",
          genres: ["k-pop"],
          moods: ["workout"],
          languages: ["ko"],
          vibe: "upbeat girl-group k-pop",
        },
      },
      { t: 1.3, kind: "pick", candidate: cand(4), track: cand(4), how: "remembered" },
    ];
    render(<AiBuildRecord playlist={playlist({ basis: ["catalog"], log })} />);
    expect(screen.getByText("Song catalog")).toBeInTheDocument();
    expect(screen.queryByText("Web search")).not.toBeInTheDocument();
    expect(screen.getByText(/song catalog was asked before any web search/)).toHaveTextContent(
      "Of the 840 songs it could offer, 96 met the request; the AI was shown the 96 closest and chose 12.",
    );
    const read = screen.getByText("The request was read as").nextElementSibling!;
    expect(within(read as HTMLElement).getAllByRole("listitem").map((r) => r.textContent)).toEqual([
      "Not by: BLACKPINK",
      "Released: 2025-01-01 to 2026-12-20",
      "Genres: k-pop",
      "Moods: workout",
      "Language: ko",
      "Sound: upbeat girl-group k-pop",
    ]);
    expect(screen.getByText("released in 2025 or 2026")).toBeInTheDocument();
    expect(screen.getByText(/Chose the fastest tracks/)).toBeInTheDocument();
  });

  it("says why the catalog had no answer when the web was searched instead", () => {
    const step = (outcome: "small" | "needs-web" | "thin" | "failed"): AiLogEntry => ({
      t: 0.4,
      kind: "catalog",
      outcome,
      size: 40,
      matched: 3,
      considered: 0,
      chosen: 0,
      note: "",
    });
    const { rerender } = render(<AiBuildRecord playlist={playlist({ log: [step("thin")] })} />);
    expect(screen.getByText(/song catalog was asked first, but/)).toHaveTextContent(
      "only 3 of its 40 songs met the request — too few to fill the playlist.",
    );
    // No catalog badge: none of this playlist's songs came from it.
    expect(screen.queryByText("Song catalog")).not.toBeInTheDocument();
    rerender(<AiBuildRecord playlist={playlist({ log: [step("small")] })} />);
    expect(screen.getByText(/asked first, but/)).toHaveTextContent(
      "it holds only 40 described songs so far.",
    );
    rerender(<AiBuildRecord playlist={playlist({ log: [step("needs-web")] })} />);
    expect(screen.getByText(/asked first, but/)).toHaveTextContent("the request is about what is current");
  });

  it("labels a history playlist as history, with no AI involved", () => {
    const log: AiLogEntry[] = [{ t: 0, kind: "history", which: "top", found: 20 }];
    render(
      <AiBuildRecord
        playlist={playlist({ source: "history_top", basis: ["history"], log, stats: undefined })}
      />,
    );
    expect(screen.getByText("Play history")).toBeInTheDocument();
    expect(
      screen.getByText(/Took the 20 most played tracks from this server’s play history/),
    ).toHaveTextContent("No AI and no web search were used.");
    expect(screen.queryByText("Web search")).not.toBeInTheDocument();
  });

  it("shows the history check and the web search as separate labelled steps", () => {
    const log: AiLogEntry[] = [
      { t: 0.1, kind: "taste", tracks: 120 },
      { ...(WEB_LOG[0] as Extract<AiLogEntry, { kind: "search" }>), taste: true },
    ];
    render(<AiBuildRecord playlist={playlist({ source: "taste", basis: ["history", "web"], log })} />);
    const labels = screen.getAllByText(/^(Play history|Web search)$/).map((el) => el.textContent);
    expect(labels).toEqual(["Play history", "Web search"]);
    expect(screen.getByText(/Read 120 tracks this server plays/)).toHaveTextContent(
      "titles and artists only",
    );
    expect(screen.getByText(/steered by the play history above/)).toBeInTheDocument();
  });

  it("says when a due search could not run", () => {
    const log: AiLogEntry[] = [
      { t: 0, kind: "no_search", why: "daily-limit" },
      { t: 0, kind: "pool", size: 40, searchedAt: 0, queries: [], sources: [], note: "" },
    ];
    render(<AiBuildRecord playlist={playlist({ basis: ["pool"], log })} />);
    expect(
      screen.getByText(/A fresh web search was due but today’s search limit had been reached/),
    ).toBeInTheDocument();
  });

  it("is honest about playlists made before records existed", () => {
    render(<AiBuildRecord playlist={playlist({ log: undefined, basis: undefined })} />);
    expect(screen.getByText(/No record was kept for this playlist/)).toBeInTheDocument();
  });
});

describe("AiPlaylists", () => {
  beforeEach(() => {
    store.docs = [
      { id: "kpop", data: () => playlist() },
      {
        id: "Most Played",
        data: () =>
          playlist({
            name: "Most Played",
            source: "history_top",
            topic: "",
            basis: ["history"],
            log: [{ t: 0, kind: "history", which: "top", found: 1 }],
          }),
      },
    ];
  });

  function open() {
    render(<AiPlaylists serverId="1" />);
    fireEvent.click(screen.getByRole("button", { name: /AI Playlists/ }));
  }

  it("says on the row itself when a playlist came out short, and only then", () => {
    store.docs = [
      {
        id: "New",
        data: () =>
          playlist({ requestedCount: 20, shortfall: "Left out: 8 without a matching video." }),
      },
      { id: "Full", data: () => playlist({ requestedCount: 1, shortfall: "" }) },
    ];
    open();
    expect(screen.getByText(/1 of 20 tracks/)).toBeInTheDocument();
    expect(
      screen.getByText("Came out short. Left out: 8 without a matching video."),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/came out short/i)).toHaveLength(1);
  });

  it("keeps the origin tag off the row until the record is opened", () => {
    open();
    expect(screen.queryByText("Web search")).not.toBeInTheDocument();
    expect(screen.queryByText("Play history")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "How kpop was made" }));
    expect(screen.getByText("Web search")).toBeInTheDocument();
    // Only the opened playlist's origin is revealed.
    expect(screen.queryByText("Play history")).not.toBeInTheDocument();
  });

  it("opens the record from a labelled button that reports its state", () => {
    open();
    const toggle = screen.getByRole("button", { name: "How kpop was made" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const panel = document.getElementById(toggle.getAttribute("aria-controls")!);
    expect(panel).not.toBeNull();
    expect(panel).not.toBeVisible();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel).toBeVisible();
    expect(within(panel!).getByText("How it was made")).toBeInTheDocument();
    expect(within(panel!).getByText("Read: melon.com, billboard.com")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(panel).not.toBeVisible();
  });

  it("opens the track list independently, with resolvable aria-controls", () => {
    open();
    const name = screen.getByRole("button", { name: /^kpop/ });
    expect(document.getElementById(name.getAttribute("aria-controls")!)).not.toBeNull();
    fireEvent.click(name);
    expect(name).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Song 1 (Official MV)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "How kpop was made" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("opens the whole record in full screen, with the words that were heard", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "How kpop was made" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Show how kpop was made in full screen" }),
    );
    const dialog = screen.getByRole("dialog", { name: "How “kpop” was made" });
    expect(dialog.className).toContain("h-dvh");
    expect(dialog.className).toContain("w-screen");
    const inside = within(dialog);
    expect(inside.getByText("“create a new kpop playlist of 30 songs”")).toBeInTheDocument();
    expect(inside.getByText("Read: melon.com, billboard.com")).toBeInTheDocument();
    fireEvent.click(inside.getByRole("button", { name: "Exit full screen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("rates a playlist against its request, once per person, in the row and full screen", async () => {
    const members = "https://control.test/control/members";
    const sent: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        if (init.method !== "POST") {
          return new Response(JSON.stringify({ track: null, playlists: { k2: -1 } }));
        }
        const body = JSON.parse(String(init.body));
        sent.push(body);
        return new Response(
          JSON.stringify({ playlist: { key: "k1", value: body.value }, text: "Noted" }),
        );
      }),
    );
    setMemberLogin({ token: "b".repeat(64), name: "Ada" });
    store.docs = [
      { id: "kpop", data: () => playlist({ ratingKey: "k1", rating: { up: 2, down: 0 } }) },
      { id: "Other", data: () => playlist({ ratingKey: "k2" }) },
    ];
    render(<AiPlaylists serverId="1" membersUrl={members} />);
    fireEvent.click(screen.getByRole("button", { name: /AI Playlists/ }));
    const group = (name: string) =>
      within(screen.getByRole("group", { name: `Does ${name} match what was asked for?` }));
    await waitFor(() =>
      expect(group("Other").getByRole("button", { name: "Misses the request" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
    const good = group("kpop").getByRole("button", { name: "Matches the request, 2 people" });
    fireEvent.click(good);
    await waitFor(() => expect(good).toHaveAttribute("aria-pressed", "true"));
    fireEvent.click(good);
    await waitFor(() => expect(good).toHaveAttribute("aria-pressed", "false"));
    expect(sent).toEqual([
      { name: "kpop", value: 1 },
      { name: "kpop", value: 0 },
    ]);
    signOutMember(members);
    vi.unstubAllGlobals();
  });

  it("offers no rating where the bot cannot tell who is asking", () => {
    open();
    expect(screen.queryByRole("group", { name: /match what was asked for/ })).toBeNull();
  });
});
