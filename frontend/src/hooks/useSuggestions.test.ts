/**
 * The bot's list of songs to like, as the page holds it: what is asked for and
 * when, what goes from it at once, and what the bot is told was looked at. The
 * bot is a stand-in at the network, so that its answers are read as they come.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MapSong } from "../lib/songMap";
import type { MusicHistoryEntry } from "../types";
import { useSeen, useSuggestions } from "./useSuggestions";

const NOW = 1_800_000_000_000;
const MADE = NOW / 1000 - 3600;
const access = { url: "https://bot.example/control/members", serverId: "42", token: "a".repeat(64) };
const row = (id: number, heard = 0) => ({ id, because: 100, heard });

/** Songs 1 … 20 and the played song 100, which is most like song 20. */
const songs: MapSong[] = [...Array.from({ length: 20 }, (_, i) => i + 1), 100].map((id) => ({
  track: { id, title: `Song ${id}`, artist: "x", origin: "growth", state: "ready", addedAt: 0, url: `u${id}` },
  x: 0, y: 0, region: 0,
  closest: id === 100 ? [{ index: 19, similarity: 90, sound: true }, { index: 18, similarity: 80, sound: true }] : [],
}));
const plays = new Map([[20, 5]]);
const heard = (id: number, minutesAgo: number) =>
  ({ id: `h${id}`, title: `Song ${id}`, artist: "x", url: `u${id}`, playCount: 1, addedAt: { toMillis: () => NOW - minutesAgo * 60_000 } }) as unknown as MusicHistoryEntry;

let list: unknown;
let status: number;
let seen: unknown[];
let asked: number;
let renewed: unknown[];
/** What the bot answers when it is asked for other songs. */
let others: unknown;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  list = { made: MADE, songs: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => row(id)) };
  status = 200;
  seen = [];
  asked = 0;
  renewed = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (options.method === "POST" && url.includes("/renew")) {
      expect(url).toBe(`${access.url}/suggestions/renew?guildId=42`);
      renewed.push(JSON.parse(String(options.body)));
      return new Response(JSON.stringify(await others), { status });
    }
    if (options.method === "POST") {
      expect(url).toBe(`${access.url}/suggestions/seen?guildId=42`);
      if (status === 200) seen.push(JSON.parse(String(options.body)));
      return new Response(JSON.stringify({ ok: true }), { status });
    }
    expect(url).toBe(`${access.url}/suggestions?guildId=42`);
    asked += 1;
    return new Response(JSON.stringify(await list), { status });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const wait = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const NONE: MusicHistoryEntry[] = [];
type Props = { played?: Map<number, number>; who?: typeof access | null; recent?: MusicHistoryEntry[]; waiting?: string[] };
const open = async (start: Props = {}) => {
  const hook = renderHook(
    ({ who = access, played = plays, recent = NONE, waiting }: Props) =>
      useSuggestions({ access: who, songs, plays: played, recent, waiting }),
    { initialProps: start },
  );
  await wait();
  return { ...hook, ids: () => hook.result.current.songs.map(({ index }) => songs[index].track.id) };
};

describe("other songs", () => {
  it("take the place of the list at once, when somebody asks", async () => {
    list = { ...(list as object), renews: true };
    const { result, ids } = await open();
    others = { made: MADE + 60, songs: [row(9), row(10)], renews: true };
    let answer: unknown;
    await act(async () => void (answer = await result.current.renew?.()));
    expect(renewed).toEqual([{ made: MADE }]);
    expect(answer).toBe("new");
    expect(ids()).toEqual([9, 10]);
    // The same list again: there are no others.
    await act(async () => void (answer = await result.current.renew?.()));
    expect(answer).toBe("none");
    status = 503;
    await act(async () => void (answer = await result.current.renew?.()));
    expect(answer).toBe("failed");
    expect(ids()).toEqual([9, 10]);
  });

  describe("while the list is being fetched as well", () => {
    /** An answer that comes when the test says so. */
    const later = () => {
      let come: (answer: unknown) => void = () => {};
      const answer = new Promise((done) => (come = done));
      return { answer, come: (body: unknown) => act(async () => come(body)) };
    };
    const old = () => ({ made: MADE, songs: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => row(id)), renews: true });

    it("stay, when the old list comes after them", async () => {
      list = old();
      const { result, ids } = await open();
      const [fetched, renewal] = [later(), later()];
      others = renewal.answer;
      let answer: unknown;
      const asking = result.current.renew?.().then((a) => (answer = a));
      // The page asks on its own while the bot still looks for songs.
      list = fetched.answer;
      await wait(6 * 60_000);
      expect(asked).toBe(2);
      await renewal.come({ made: MADE + 60, songs: [row(9), row(10)], renews: true });
      await act(async () => void (await asking));
      expect(answer).toBe("new");
      expect(ids()).toEqual([9, 10]);
      await fetched.come(old());
      expect(ids()).toEqual([9, 10]);
    });

    it("give way to a newer list that was there first", async () => {
      list = old();
      const { result, ids } = await open();
      const renewal = later();
      others = renewal.answer;
      const asking = result.current.renew?.();
      list = { made: MADE + 90, songs: [row(3), row(4)], renews: true };
      await wait(6 * 60_000);
      expect(ids()).toEqual([3, 4]);
      await renewal.come({ made: MADE + 60, songs: [row(9), row(10)], renews: true });
      await act(async () => void (await asking));
      expect(ids()).toEqual([3, 4]);
    });

    it("are not shown to the next sign-in", async () => {
      list = old();
      const { result, ids, rerender } = await open();
      const renewal = later();
      others = renewal.answer;
      const asking = result.current.renew?.();
      rerender({ who: { ...access, token: "b".repeat(64) } });
      await wait();
      await renewal.come({ made: MADE + 60, songs: [row(9), row(10)], renews: true });
      await act(async () => void (await asking));
      expect(ids()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });
  });

  it("cannot be asked for from a bot that does not know that yet", async () => {
    expect((await open()).result.current.renew).toBeUndefined();
  });
});

describe("the bot's list", () => {
  it("is shown as it came, with what each song is like and when it was here last", async () => {
    list = { made: MADE, songs: [row(3), row(1, 1000), { id: 999, because: 100 }, { id: 2, because: 999 }, null] };
    const { result } = await open();
    // Songs that this page does not know (yet) are left out.
    expect(result.current.songs).toEqual([
      { index: 2, because: 20, heard: 0 }, { index: 0, because: 20, heard: 1_000_000 },
    ]);
    expect(result.current.ready).toBe(true);
  });

  it("is not guessed at before the bot has answered", async () => {
    const hook = renderHook(() => useSuggestions({ access, songs, plays, recent: NONE }));
    expect(hook.result.current).toMatchObject({ songs: [], ready: false });
    await wait();
    expect(hook.result.current.ready).toBe(true);
  });

  it("stays the same object while it is the same list, so that nothing moves", async () => {
    const { result } = await open();
    const before = result.current.songs;
    await wait(6 * 60_000);
    expect(asked).toBe(2);
    expect(result.current.songs).toBe(before);
  });

  it("is not asked for while nobody looks at the page, and at once when they are back", async () => {
    await open();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await wait(60 * 60_000);
    expect(asked).toBe(1);
    hidden.mockReturnValue(false);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(asked).toBe(2);
    hidden.mockRestore();
  });

  it("loses a song as soon as it is played, but not for a play from before", async () => {
    const { rerender, ids } = await open({ recent: [heard(2, 90)] });
    expect(ids()).toContain(2);
    rerender({ recent: [heard(2, 1)] });
    expect(ids()).toEqual([1, 3, 4, 5, 6, 7, 8]);
  });

  it("is asked for again when few are left, once for each song that goes", async () => {
    const { rerender } = await open({ waiting: ["u1", "u2"] });
    expect(asked).toBe(1);
    rerender({ waiting: ["u1", "u2", "u3"] });
    await wait();
    expect(asked).toBe(2);
    rerender({ waiting: ["u1", "u2", "u3"] });
    await wait();
    expect(asked).toBe(2);
  });

  it("is not asked for over and over when it was short from the start", async () => {
    list = { made: MADE, songs: [row(1), row(2)] };
    const { rerender } = await open();
    rerender({ waiting: [] });
    await wait(30_000);
    expect(asked).toBe(1);
  });

  it("says that the songs are resting when all of them were taken", async () => {
    for (const made of [MADE, 0]) {
      list = { made, songs: [] };
      expect((await open()).result.current).toMatchObject({ songs: [], ready: true, resting: true });
    }
  });

  it("is no rest when nothing was played yet", async () => {
    list = { made: 0, songs: [] };
    expect((await open({ played: new Map() })).result.current).toMatchObject({ songs: [], ready: true, resting: false });
  });

  it("goes with the sign-in", async () => {
    const { result, rerender } = await open();
    rerender({ who: null });
    expect(result.current).toMatchObject({ songs: [], ready: true });
  });

  it("outlives a request that failed", async () => {
    const { ids } = await open();
    status = 500;
    await wait(6 * 60_000);
    expect(asked).toBe(2);
    expect(ids()).toHaveLength(8);
  });
});

describe("a bot without a list", () => {
  beforeEach(() => {
    status = 404;
  });

  it("leaves it to the page: the closest songs, never one that was played lately", async () => {
    const { result, ids, rerender } = await open();
    expect(ids()).toEqual([20, 19]);
    expect(result.current).toMatchObject({ ready: true, resting: false });
    rerender({ recent: [heard(20, 5000)] });
    expect(ids()).toEqual([19]);
  });

  it("is told nothing", async () => {
    const { result } = await open();
    status = 200;
    act(() => result.current.saw([19]));
    await wait();
    expect(seen).toEqual([]);
  });
});

describe("what was looked at", () => {
  it("is told to the bot once", async () => {
    const { result } = await open();
    act(() => result.current.saw([0, 1]));
    await wait();
    act(() => result.current.saw([0, 1, 2]));
    act(() => result.current.saw([0, 1, 2]));
    await wait();
    expect(seen).toEqual([{ made: MADE, songs: [1, 2] }, { made: MADE, songs: [3] }]);
  });

  it("is told again when that did not arrive", async () => {
    const { result } = await open();
    status = 500;
    act(() => result.current.saw([0]));
    await wait();
    status = 200;
    act(() => result.current.saw([0]));
    await wait();
    expect(seen).toEqual([{ made: MADE, songs: [1] }]);
  });

  describe("is what was on screen for a moment", () => {
    /** How much of the rows is on screen: of all of them, or of these. */
    let show: (much: number | boolean, which?: number[]) => void;
    beforeEach(() => {
      vi.stubGlobal("IntersectionObserver", class {
        rows: Element[] = [];
        constructor(tell: (entries: { target: Element; intersectionRatio: number }[]) => void) {
          show = (much, which) => tell(
            this.rows.filter((_, i) => !which || which.includes(i)).map((target) => ({ target, intersectionRatio: Number(much) })));
        }
        observe(row: Element) {
          this.rows.push(row);
        }
        disconnect() {}
      });
    });
    const look = (at: number[]) => {
      const saw = vi.fn();
      const box = document.createElement("ul");
      box.innerHTML = "<li></li>".repeat(3);
      const hook = renderHook(({ at }) => useSeen(at, saw), { initialProps: { at } });
      act(() => hook.result.current(box));
      return { saw, ...hook };
    };

    it("and not what one passed by", async () => {
      const { saw } = look([4, 5]);
      await wait(10_000);
      act(() => show(true));
      await wait(1_000);
      act(() => show(false));
      await wait(10_000);
      expect(saw).not.toHaveBeenCalled();
      act(() => show(true));
      await wait(2_000);
      expect(saw).toHaveBeenCalledExactlyOnceWith([4, 5]);
    });

    it("nor the songs further down, until one has scrolled to them", async () => {
      const { saw } = look([4, 5, 6]);
      act(() => show(true, [0]));
      act(() => show(0.2, [1]));
      await wait(1_000);
      act(() => show(0.6, [1]));
      await wait(1_000);
      expect(saw).toHaveBeenCalledExactlyOnceWith([4]);
      await wait(1_000);
      expect(saw).toHaveBeenLastCalledWith([5]);
      await wait(60_000);
      expect(saw).toHaveBeenCalledTimes(2);
    });

    it("nor what was open in a tab behind another", async () => {
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      const { saw } = look([4]);
      act(() => show(true));
      await wait(10_000);
      expect(saw).not.toHaveBeenCalled();
      hidden.mockReturnValue(false);
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await wait(2_000);
      expect(saw).toHaveBeenCalledOnce();
      hidden.mockRestore();
    });

    it("and the songs that joined since", async () => {
      const { saw, rerender } = look([4]);
      act(() => show(true));
      await wait(2_000);
      rerender({ at: [4, 9] });
      act(() => show(true));
      await wait(2_000);
      expect(saw).toHaveBeenLastCalledWith([4, 9]);
    });
  });
});
