/**
 * Place 2, the playlists: the cards, one that is open, the record of how the
 * AI made one, a playlist being made, and the editor. The documents are
 * shaped as the bot and the dashboard save them.
 */

import { createRef, type ReactElement } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMemberLogin, signOutMember } from "../../lib/memberAccess";
import type { AiBuild, AiLogEntry, AiPlaylist, Playlist, Track } from "../../types";
import { PlaylistEdit } from "./PlaylistEdit";
import { PlaylistHow } from "./PlaylistHow";
import { Playlists } from "./Playlists";
import { JukeboxContext, type Draft, type Jukebox } from "./session";

type Path = { path: string[] };
const store = vi.hoisted(() => ({
  playlists: [] as object[], aiPlaylists: [] as object[], taken: {} as Record<string, object>,
}));
const wrote = vi.hoisted(() => ({
  deleteDoc: vi.fn(() => Promise.resolve()), setDoc: vi.fn(() => Promise.resolve()), updateDoc: vi.fn(() => Promise.resolve()),
  set: vi.fn(), remove: vi.fn(), commit: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../firebase", () => ({ db: {} }));
vi.mock("../../lib/identity", () => ({ ANONYMOUS_NAME: "Web User", getIdentityName: () => "Ada", useIdentity: () => ({ name: "Ada" }) }));
vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, ...path: string[]) => ({ path }),
  doc: (_db: unknown, ...path: string[]) => ({ path }),
  onSnapshot: (ref: Path, next: (snap: unknown) => void) => {
    const rows = store[ref.path[2] as "playlists" | "aiPlaylists"] as { name: string }[];
    next({ docs: rows.map((d) => ({ id: d.name, data: () => d })) });
    return () => {};
  },
  getDoc: (ref: Path) => {
    const found = store.taken[ref.path[3]];
    return Promise.resolve({ exists: () => !!found, data: () => found });
  },
  writeBatch: () => ({ set: wrote.set, delete: wrote.remove, commit: wrote.commit }),
  serverTimestamp: () => "now",
  ...wrote,
}));

const track = (n: number): Track => ({
  title: `Song ${n}`, artist: `Artist ${n}`, url: `https://youtu.be/${n}`, thumbnail: "", duration: 200, requestedBy: "Ada",
});
const stamp = (ms: number) => ({ toMillis: () => ms });
const saved = (name: string, songs = 8): Playlist => ({
  name, tracks: Array.from({ length: songs }, (_, i) => track(i + 1)), createdBy: "Ada", createdAt: stamp(5) as unknown as string,
});
const ai = (over: Partial<AiPlaylist> = {}): AiPlaylist => ({
  name: "Rainy night drive", tracks: Array.from({ length: 8 }, (_, i) => track(i + 1)), createdBy: "AI", createdAt: stamp(10),
  source: "web", prompt: "make a playlist for a rainy night drive", basis: ["catalog", "web"], ratingKey: "k1",
  rating: { up: 2, down: 0 }, log: [], ...over,
});

let jb: Jukebox;
function session(over: Partial<Jukebox> = {}): Jukebox {
  return {
    serverId: "123456789012345678", me: "Ada", connected: true, membersUrl: null, access: null,
    state: { queue: [], currentTrack: null, webVoiceUrl: null } as unknown as Jukebox["state"],
    songs: [], areas: [], likely: [], recent: [], top: [], plays: new Map(),
    songOf: (t: Partial<Track>) => ({ thumbnail: "", duration: 0, artist: "", url: "", ...t, region: -1, index: -1, tone: -1 }),
    songAt: vi.fn(), say: vi.fn(), add: vi.fn(), addTracks: vi.fn(), replace: vi.fn(), go: vi.fn(), edit: vi.fn(),
    ...over,
  } as unknown as Jukebox;
}
const show = (ui: ReactElement) =>
  render(ui, { wrapper: ({ children }) => <JukeboxContext.Provider value={jb}>{children}</JukeboxContext.Provider> });
const page = (open: string | null = null, build: AiBuild | null = null, setOpen = vi.fn()) => ({
  setOpen, ...show(<Playlists phone={false} cols={3} open={open} setOpen={setOpen} build={build} />),
});
const press = (name: string | RegExp, role = "button") => fireEvent.click(screen.getByRole(role, { name }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  store.playlists = [saved("Friday warm-up")];
  store.aiPlaylists = [];
  store.taken = {};
  jb = session();
});
afterEach(() => {
  signOutMember("");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the cards", () => {
  it("shows the AI's newest first, then the saved ones, and adds one to the queue", () => {
    store.aiPlaylists = [ai({ name: "Old", createdAt: stamp(1) }), ai({ name: "New", createdAt: stamp(9) })];
    const { setOpen } = page();
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["New", "Old", "Friday warm-up"]);
    expect(screen.getByText("by you")).toBeInTheDocument();
    expect(screen.getAllByText("Made by AI")).toHaveLength(2);
    press("Add all of Friday warm-up to the queue");
    expect(jb.addTracks).toHaveBeenCalledWith(saved("x").tracks, "end", "Friday warm-up");
    press(/^New.*Made by AI/);
    expect(setOpen).toHaveBeenCalledWith("ai:New");
  });

  it("says when one came out short", () => {
    store.aiPlaylists = [ai({ requestedCount: 12, shortfall: "Too few fitted." })];
    page();
    expect(screen.getByText("8 of 12 songs, 27 min")).toBeInTheDocument();
  });

  it("explains how to ask only when the bot can listen at an address that is safe", () => {
    const at = (webVoiceUrl: string) => {
      jb = session({ state: { webVoiceUrl, webVoiceModels: ["luna"] } as unknown as Jukebox["state"] });
      const { unmount } = page();
      const found = screen.queryByRole("heading", { name: "Ask for a playlist" });
      const text = screen.queryByRole("button", { name: "AI settings" })?.textContent;
      unmount();
      return [!!found, text];
    };
    expect(at("https://bot.example.com/control/web-voice")).toEqual([true, "Luna, balanced"]);
    expect(at("https://evil.example.com/elsewhere")).toEqual([false, undefined]);
  });

  it("starts a new playlist in the editor", () => {
    page();
    press("New playlist");
    expect(jb.edit).toHaveBeenCalledWith({ title: "", tracks: [] });
  });
});

describe("an open playlist", () => {
  it("edits a saved one under its name, and an AI one as a copy without", () => {
    store.aiPlaylists = [ai()];
    const first = page("saved:Friday warm-up");
    press("More for Friday warm-up");
    press("Edit", "menuitem");
    expect(jb.edit).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Friday warm-up", title: "Friday warm-up" }));
    first.unmount();
    page("ai:Rainy night drive");
    press("More for Rainy night drive");
    press("Edit as your own copy", "menuitem");
    expect(jb.edit).toHaveBeenLastCalledWith(expect.objectContaining({ name: undefined, title: "Rainy night drive" }));
  });

  it("deletes a saved one at once, with a way back", async () => {
    const { setOpen } = page("saved:Friday warm-up");
    press("More for Friday warm-up");
    press("Delete playlist", "menuitem");
    expect(setOpen).toHaveBeenCalledWith(null);
    await waitFor(() => expect(jb.say).toHaveBeenCalled());
    expect(wrote.deleteDoc).toHaveBeenCalledWith({ path: ["servers", jb.serverId, "playlists", "Friday warm-up"] });
    const undo = vi.mocked(jb.say).mock.calls[0][1]!;
    await undo();
    expect(wrote.setDoc).toHaveBeenCalledWith(
      { path: ["servers", jb.serverId, "playlists", "Friday warm-up"] }, store.playlists[0],
    );
  });

  it("asks before deleting an AI one, as only the bot could write it again", async () => {
    store.aiPlaylists = [ai()];
    page("ai:Rainy night drive");
    press("More for Rainy night drive");
    press("Delete playlist", "menuitem");
    expect(wrote.deleteDoc).not.toHaveBeenCalled();
    press("Delete playlist");
    await waitFor(() => expect(jb.say).toHaveBeenCalledWith("Deleted Rainy night drive", undefined));
    expect(wrote.deleteDoc).toHaveBeenCalledWith({ path: ["servers", jb.serverId, "aiPlaylists", "Rainy night drive"] });
  });

  it("sends a rating, and takes it back when pressed again", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
      if (init.body) sent.push(JSON.parse(String(init.body)));
      return Promise.resolve(new Response(JSON.stringify(
        init.method === "POST" ? { playlist: { key: "k1" }, text: "Thanks." } : { track: null, playlists: {} },
      )));
    }));
    const membersUrl = "https://bot.example.com/control/members";
    setMemberLogin({ token: "a".repeat(64), name: "Ada" });
    jb = session({ membersUrl, access: { url: membersUrl, serverId: "123456789012345678", token: "a".repeat(64) } });
    store.aiPlaylists = [ai()];
    page("ai:Rainy night drive");
    const good = screen.getByRole("button", { name: "Matches the request, 2 said so" });
    expect(good).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(good);
    await waitFor(() => expect(good).toHaveAttribute("aria-pressed", "true"));
    expect(await screen.findByText("Thanks.")).toBeInTheDocument();
    fireEvent.click(good);
    await waitFor(() => expect(good).toHaveAttribute("aria-pressed", "false"));
    await act(async () => {}); // the answer's words come in
    expect(sent).toEqual([{ name: "Rainy night drive", value: 1 }, { name: "Rainy night drive", value: 0 }]);
  });

  it("says so when it is gone", () => {
    page("saved:Nothing");
    expect(screen.getByRole("heading", { name: "This playlist is gone" })).toBeInTheDocument();
  });
});

describe("how it was made", () => {
  const LOG: AiLogEntry[] = [
    { t: 1, kind: "understand", heard: "rainy dive", topic: "rainy drive", changed: true, title: "", summary: "Slow songs." },
    { t: 2, kind: "conditions", filters: { artists: ["IU"], dateFrom: "2020-01-01" }, checks: [], fresh: true },
    { t: 3, kind: "catalog", outcome: "thin", size: 40, matched: 3, considered: 3, chosen: 0, note: "" },
    {
      t: 4, kind: "search", queries: ["rain songs"], sources: ["melon.com"], note: "From the charts.", reasoning: ["Kept the slow ones."],
      criteria: ["slow"], effort: "thorough", tier: "astra", model: "gpt-x", fellBack: true, found: 30, added: 20, taste: false,
    },
    { t: 5, kind: "pick", candidate: { title: "Teardrop", artist: "Massive Attack" }, reason: "A classic", track: { title: "Teardrop MV", artist: "MA" }, how: "title+artist", released: "1998" },
    { t: 6, kind: "skip", candidate: { title: "Drive", artist: "Nobody" }, why: "date", detail: "released 1971" },
    { t: 7, kind: "skip", candidate: { title: "Dawn", artist: "" }, why: "duplicate", detail: "https://x" },
  ];
  const how = (over: Partial<AiPlaylist>) => show(<PlaylistHow playlist={ai(over)} open close={() => {}} />);

  it("tells every step, what was left out and why, and the times", () => {
    how({
      log: LOG, model: "luna", effort: "thorough", stats: { searched: true, found: 30, picked: 1, skipped: 1, rejected: 1, seconds: 72 },
      timing: [{ stage: "search", seconds: 60, model: "gpt-x", tier: "astra", fellBack: true, effort: "thorough", searches: 2 }],
    });
    for (const text of [
      "Heard “rainy dive”, understood as “rainy drive”", "Slow songs.", "Artists: IU", "Released: since 2020-01-01",
      "This request is about time, so songs from earlier searches were not reused.",
      "The bot’s own song catalog was asked first, but only 3 of its 40 songs met the request, too few to fill the playlist",
      "Searched the web, and found 30 songs, 20 of them new to this topic", "Searched for: “rain songs”", "Read: melon.com",
      "Model: Astra was chosen but was not available, so the standard model (gpt-x) answered instead.", "Kept the slow ones.",
      "Song catalog and web search", "Luna, thorough search, 1 min 12 s",
      "3 considered, 1 picked, 2 left out (1 had no match, 1 did not fit the request)",
      "Suggested because: A classic", "Searching the web (2 searches)", "gpt-x, as Astra was not available, thorough effort", "Everything else",
    ]) expect(screen.getByText(text)).toBeInTheDocument();
    const items = screen.getAllByRole("listitem", { hidden: true }).map((li) => li.textContent);
    expect(items).toContain("Drive by Nobody, outside the period asked for (released 1971)");
    expect(items).toContain("Dawn, same song or video as another pick");
    // Names of sites are said, never offered as links.
    expect(screen.queryByRole("link", { hidden: true })).not.toBeInTheDocument();
  });

  it("copes with a playlist from before records were kept", () => {
    how({ log: undefined, stats: undefined, timing: undefined, basis: undefined, source: "history_top", prompt: undefined });
    expect(screen.getByText("The steps were not kept for this playlist.")).toBeInTheDocument();
    expect(screen.getByText("Play history")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});

describe("a playlist being made", () => {
  const build = (over: Partial<AiBuild> = {}): AiBuild => ({
    id: "b1", status: "picking", label: "rainy playlist", topic: "rainy", prompt: "songs for the rain", source: "web",
    requestedCount: 4, searched: false, title: "Rain", basis: ["catalog"], found: 9, candidates: [], considering: [], picked: [],
    skipped: 0, name: "", queued: false, error: "", updatedAt: null, ...over,
  });
  const songs = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Song ${i + 1}`, artist: "A", thumbnail: "" }));

  it("is announced on the page of playlists", () => {
    const { setOpen } = page(null, build({ picked: songs(1) }));
    expect(screen.getByRole("heading", { name: "Making Rain" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
    press("Watch");
    expect(setOpen).toHaveBeenCalledWith("build");
  });

  it("shows what is picked, what is being tried, and the thinking", () => {
    const { rerender } = page("build", build({ picked: songs(2), considering: [{ title: "Creep", artist: "R" }], skipped: 1, rejected: 1 }));
    const strips = within(screen.getByRole("list", { name: "Songs picked" })).getAllByRole("listitem");
    expect(strips.map((s) => s.textContent)).toEqual(["Song 1A", "Song 2A", "Trying Creep", ""]);
    expect(screen.getByText("considered").textContent).toBe("4considered");
    rerender(
      <Playlists phone={false} cols={3} open="build" setOpen={vi.fn()}
        build={build({ status: "searching", thinking: "Slow ones.", queries: ["rain"], steps: [{ key: "s", title: "Searching the web", detail: "" }] })} />,
    );
    expect(screen.getByText("Slow ones.")).toBeInTheDocument();
    expect(screen.getByText("Reading results for “rain”")).toBeInTheDocument();
    expect(screen.getByText("Searching the web").closest("li")).toHaveAttribute("aria-current", "step");
  });

  it("prints songs one by one, and then opens the finished playlist", () => {
    vi.useFakeTimers();
    const setOpen = vi.fn();
    const at = (b: AiBuild) => <Playlists phone={false} cols={3} open="build" setOpen={setOpen} build={b} />;
    store.aiPlaylists = [ai({ name: "Rain", tracks: [track(1), track(2)] })];
    const { rerender } = show(at(build({ picked: songs(0) })));
    rerender(at(build({ status: "done", name: "Rain", picked: songs(2), shortfall: "Too few fitted.", note: "All slow." })));
    expect(screen.queryByRole("button", { name: "Open the playlist" })).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(250));
    expect(screen.getByText("Song 1")).toBeInTheDocument();
    expect(screen.queryByText("Song 2")).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(250));
    expect(screen.getByText("Came out short. Too few fitted.")).toBeInTheDocument();
    press("Add all to queue");
    expect(jb.addTracks).toHaveBeenCalledWith([track(1), track(2)], "end", "Rain");
    press("Open the playlist");
    expect(setOpen).toHaveBeenCalledWith("ai:Rain");
  });

  it("does not offer to add songs that were queued already", () => {
    store.aiPlaylists = [ai({ name: "Rain" })];
    page("build", build({ status: "done", name: "Rain", queued: true, picked: songs(2) }));
    expect(screen.queryByRole("button", { name: "Add all to queue" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open the playlist" })).toBeEnabled();
  });

  it("says why it failed", () => {
    page("build", build({ status: "failed", error: "No songs could be found." }));
    expect(screen.getByText("No songs could be found.")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });
});

describe("the editor", () => {
  const edit = (draft: Partial<Draft> = {}) => {
    const guard = createRef<((asked: boolean) => boolean) | null>();
    const close = vi.fn();
    show(<PlaylistEdit draft={{ title: "", tracks: [], ...draft }} guard={guard} close={close} />);
    return { guard, close };
  };
  const call = (name: string) => fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: name } });
  const rows = () => screen.getAllByRole("button", { name: /^Remove / }).map((b) => b.getAttribute("aria-label")!.slice(7));

  it("makes a new playlist from the queue", async () => {
    jb = session({ state: { queue: [track(1), track(2)], currentTrack: null } as unknown as Jukebox["state"] });
    const { close } = edit();
    expect(screen.getByRole("button", { name: "Save playlist" })).toBeDisabled();
    press("Add Song 2 to the playlist");
    expect(screen.getByRole("button", { name: "Take Song 2 out of the playlist" })).toHaveAttribute("aria-pressed", "true");
    call("  Kitchen ");
    press("Save playlist");
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(wrote.set).toHaveBeenCalledWith(
      { path: ["servers", jb.serverId, "playlists", "Kitchen"] },
      { name: "Kitchen", tracks: [track(2)], createdBy: "Ada", createdAt: "now" },
    );
    expect(wrote.remove).not.toHaveBeenCalled();
  });

  it("does not write over another playlist, nor under a name that cannot be one", async () => {
    store.taken = { Taken: saved("Taken") };
    const { close } = edit({ tracks: [track(1)] });
    call("Taken");
    press("Save playlist");
    expect(await screen.findByRole("alert")).toHaveTextContent("There is already a playlist called “Taken”.");
    call("AC/DC");
    press("Save playlist");
    expect(await screen.findByRole("alert")).toHaveTextContent("A name cannot have a slash");
    expect(wrote.commit).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("renames in one write, and keeps who made it and when", async () => {
    const before = { ...saved("Friday warm-up", 2), createdBy: "Milo" };
    store.taken = { "Friday warm-up": before };
    const { close } = edit({ name: "Friday warm-up", title: "Friday warm-up", tracks: before.tracks });
    call("Saturday");
    press("Save playlist");
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(wrote.set).toHaveBeenCalledWith(
      { path: ["servers", jb.serverId, "playlists", "Saturday"] },
      expect.objectContaining({ name: "Saturday", createdBy: "Milo", createdAt: before.createdAt }),
    );
    expect(wrote.remove).toHaveBeenCalledWith({ path: ["servers", jb.serverId, "playlists", "Friday warm-up"] });
    expect(wrote.commit).toHaveBeenCalledTimes(1);
    expect(jb.go).toHaveBeenCalledWith("playlists", { list: "saved:Saturday" });
  });

  it("moves songs with the arrow keys and takes one of two alike out", () => {
    edit({ name: "x", title: "x", tracks: [track(1), track(2), track(1)] });
    fireEvent.keyDown(screen.getAllByRole("button", { name: /^Move Song 1/ })[0], { key: "ArrowDown" });
    expect(rows()).toEqual(["Song 2", "Song 1", "Song 1"]);
    expect(screen.getByText("Song 1 is now number 2 of 3")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Remove Song 1" })[0]);
    expect(rows()).toEqual(["Song 2", "Song 1"]);
  });

  it("asks before changes are thrown away", () => {
    const { guard, close } = edit({ name: "x", title: "x", tracks: [track(1), track(2)] });
    expect(guard.current?.(true)).toBe(false);
    press("Remove Song 1");
    // Escape shut the dialog: it stays, and nothing more is asked by this alone.
    expect(guard.current?.(false)).toBe(true);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    press("Cancel");
    expect(close).not.toHaveBeenCalled();
    press("Discard");
    expect(close).toHaveBeenCalled();
  });
});
