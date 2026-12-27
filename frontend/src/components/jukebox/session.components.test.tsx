/**
 * The one place that changes the queue: what each press writes to the
 * document that the bot reads, and that Undo respects what others did in
 * the meantime. Driven against a small stand-in for that document.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerState, Track } from "../../types";

const fake = vi.hoisted(() => ({ server: {} as Record<string, unknown>, writes: [] as Record<string, unknown>[], down: false }));

vi.mock("../../firebase", () => ({ db: {}, auth: {} }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(), query: vi.fn(), orderBy: vi.fn(), limit: vi.fn(),
  doc: (_db: unknown, ...path: string[]) => ({ path }),
  onSnapshot: () => () => {},
  getDoc: async () => ({ exists: () => true, data: () => fake.server }),
  setDoc: vi.fn(async () => {}),
  updateDoc: async (_ref: unknown, change: Record<string, unknown>) => {
    if (fake.down) throw new Error("offline");
    fake.writes.push(change);
    Object.assign(fake.server, change);
  },
  increment: (n: number) => ({ plus: n }), serverTimestamp: () => "now",
}));
vi.mock("../../lib/identity", () => ({ getIdentityName: () => "Ada", useIdentity: () => ({ name: "Ada" }) }));
vi.mock("../../lib/social", () => ({
  bumpMemberStat: vi.fn(),
  addTracksToQueue: async (_id: string, tracks: Track[]) => {
    fake.server.queue = [...(fake.server.queue as Track[]), ...tracks];
  },
}));
vi.mock("../../lib/memberAccess", () => ({ PROBLEMS: {}, safeMembersUrl: () => null, useMemberLogin: () => ({ login: null }) }));
vi.mock("../../hooks/useCatalog", () => ({ useCatalogStatus: () => null, useCatalogTracks: () => ({ tracks: undefined, problem: null }) }));
vi.mock("../../hooks/useSuggestions", () => ({ useSuggestions: () => ({ songs: [], ready: true, resting: false, saw: vi.fn() }) }));
vi.mock("../../hooks/useSongMap", () => ({ useSongMap: () => ({ map: undefined, problem: null }), useTopPlays: () => [] }));

import { useSession } from "./session";

const track = (title: string, requestedBy = "Milo"): Track =>
  ({ title, artist: "x", url: `https://youtu.be/${title}`, thumbnail: "", duration: 100, requestedBy });
const titles = () => (fake.server.queue as Track[]).map((t) => t.title).join(" ");

function open(queue: string[], over: Partial<ServerState> = {}) {
  fake.server = {
    queue: queue.map((t) => track(t)), currentTrack: null, isPaused: false, loopMode: "off", volume: 50, voiceChannelId: "1", ...over,
  };
  const props = () => ({
    serverId: "s1", sessionCode: "ABC123", state: { ...fake.server } as unknown as ServerState,
    resetting: false, log: [], go: vi.fn(), edit: vi.fn(),
  });
  const hook = renderHook((p: ReturnType<typeof props>) => useSession(p), { initialProps: props() });
  /** One press, then the snapshot that the write causes. */
  const press = async (run: (jb: typeof hook.result.current) => unknown) => {
    await act(async () => void run(hook.result.current));
    hook.rerender(props());
  };
  return { ...hook, press, jb: () => hook.result.current, undo: () => press((jb) => jb.toast!.undo!()) };
}
const byFriend = (title: string) => { fake.server.queue = [...(fake.server.queue as Track[]), track(title)]; };

beforeEach(() => {
  fake.writes = [];
  fake.down = false;
});

describe("adding songs", () => {
  it("puts them at the end, next, or plays them at once", async () => {
    const t = open(["a", "b"]);
    await t.press((jb) => jb.addTracks([track("c")], "end", "c"));
    expect(titles()).toBe("a b c");
    await t.press((jb) => jb.addTracks([track("d")], "next", "d"));
    expect(titles()).toBe("d a b c");
    expect(fake.writes.at(-1)).not.toHaveProperty("currentTrack");
    await t.press((jb) => jb.addTracks([track("e")], "now", "e"));
    expect(titles()).toBe("e d a b c");
    // A cleared track is how the bot is told to go on to the next one.
    expect(fake.writes.at(-1)).toMatchObject({ currentTrack: null, isPlaying: true });
    expect(t.jb().toast).toMatchObject({ text: "Playing e", undo: undefined });
  });
  it("puts this person's name on them", async () => {
    const t = open([]);
    await t.press((jb) => jb.addTracks([track("c", "someone else")], "end", "c"));
    expect((fake.server.queue as Track[])[0].requestedBy).toBe("Ada");
  });
  it("can be undone, leaving what a friend added since", async () => {
    const t = open(["a"]);
    await t.press((jb) => jb.addTracks([track("b"), track("c")], "end", "2 songs"));
    byFriend("d");
    await t.undo();
    expect(titles()).toBe("a d");
  });
});

describe("changing the queue", () => {
  const key = (t: ReturnType<typeof open>, i: number) => t.jb().keys[i];

  it("removes songs, and puts them back where they were", async () => {
    const t = open(["a", "b", "c", "d"]);
    await t.press((jb) => jb.remove([key(t, 1), key(t, 2)]));
    expect(titles()).toBe("a d");
    expect(t.jb().toast?.text).toBe("Removed 2 songs");
    byFriend("e");
    await t.undo();
    expect(titles()).toBe("a b c d e");
  });
  it("removes only the copy that was pressed", async () => {
    const t = open(["a", "b", "a"]);
    await t.press((jb) => jb.remove([key(t, 2)]));
    expect(titles()).toBe("a b");
  });
  it("moves a song, and ignores places that are not there", async () => {
    const t = open(["a", "b", "c"]);
    await t.press((jb) => jb.move(0, 2));
    expect(titles()).toBe("b c a");
    await t.press((jb) => jb.move(0, 9));
    expect(titles()).toBe("b c a");
  });
  it("undoing a new order does not lose a friend's song or bring back one that has started", async () => {
    const t = open(["a", "b", "c"]);
    await t.press((jb) => jb.playNext(key(t, 2)));
    expect(titles()).toBe("c a b");
    fake.server.queue = (fake.server.queue as Track[]).slice(1); // "c" starts
    byFriend("d");
    await t.undo();
    expect(titles()).toBe("a b d");
  });
  it("undoing a replaced queue keeps what was added since", async () => {
    const t = open(["a", "b"]);
    await t.press((jb) => jb.replace([track("x"), track("y")], "Road trip"));
    expect(titles()).toBe("x y");
    byFriend("d");
    await t.undo();
    expect(titles()).toBe("a b d");
  });
  it("empties it, and brings it back in front of what was added since", async () => {
    const t = open(["a", "b"]);
    await t.press((jb) => jb.clear());
    expect(titles()).toBe("");
    byFriend("d");
    await t.undo();
    expect(titles()).toBe("a b d");
  });
});

describe("the player", () => {
  it("pauses, and wakes a bot that sits still while songs wait", async () => {
    const t = open(["a"], { currentTrack: { ...track("n"), startedAt: "" } as never });
    await t.press((jb) => jb.toggle());
    expect(fake.writes).toEqual([{ isPaused: true }]);
    const idle = open(["a"]);
    fake.writes = [];
    await idle.press((jb) => jb.toggle());
    expect(fake.writes).toEqual([{ isPaused: true }, { isPaused: false }]);
  });
  it("goes through the loop modes, and keeps volume and time within bounds", async () => {
    const t = open([]);
    for (const mode of ["track", "queue", "off"]) {
      await t.press((jb) => jb.loop());
      expect(fake.server.loopMode).toBe(mode);
    }
    await t.press((jb) => jb.setVolume(140));
    await t.press((jb) => jb.seek(-3));
    expect(fake.server).toMatchObject({ volume: 100, seekPosition: 0 });
  });
  it("says so when a change could not be saved", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = open(["a", "b"]);
    fake.down = true;
    await t.press((jb) => jb.shuffle());
    expect(titles()).toBe("a b");
    expect(t.jb().toast?.text).toMatch(/could not|couldn’t|try again/i);
    quiet.mockRestore();
  });
});
