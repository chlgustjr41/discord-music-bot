import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AFTER_MS, LOST_MS, SEND_MS, STILL_MS, type DiscMove, type Signal } from "../../lib/hands";
import {
  dialNow, discNow, fileGuest, finishGuest, forgetGuests, guestsNow, hear, share, tellThrough, unshare,
} from "./live";

const disc = (over: Partial<DiscMove> = {}): DiscMove => ({
  kind: "disc", zone: "record", x: 0, y: 0, to: 0, from: -1, song: { title: "one", artist: "", url: "u", thumbnail: "" }, ...over,
});
const from = (over: Partial<Signal> = {}, tab = "theirs"): Signal => ({ ...disc(), tab, turn: 1, done: false, ...over }) as Signal;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** What went out; each takes as long as it is told to. */
let out: (Signal | null)[] = [];
let slow = 0;
const values = () => out.map((s) => (s?.kind === "dial" ? s.value : s));

beforeEach(async () => {
  vi.useFakeTimers();
  out = [];
  slow = 0;
  tellThrough((signal) => {
    out.push(signal);
    return new Promise((done) => setTimeout(done, slow));
  });
  await pass(SEND_MS);
});
afterEach(() => {
  tellThrough(null);
  forgetGuests();
  vi.useRealTimers();
});

describe("what this page tells", () => {
  it("sends the latest only, not every step", async () => {
    for (let value = 0; value <= 50; value++) {
      share({ kind: "dial", value });
      await pass(10);
    }
    await pass(SEND_MS);
    expect(out.length).toBeLessThanOrEqual(5);
    expect(values().at(-1)).toBe(50);
  });
  it("has one message under way at a time, however slow the line", async () => {
    slow = 1000;
    for (let value = 0; value < 10; value++) {
      share({ kind: "dial", value });
      await pass(SEND_MS);
    }
    expect(out.length).toBe(2);
    await pass(1000);
    expect(values()).toEqual([0, 5, 9]);
  });
  it("tells the end at once, and takes it away later", async () => {
    share({ kind: "dial", value: 1 });
    await pass(1);
    share({ kind: "dial", value: 2 }, true);
    await pass(1);
    expect(out.at(-1)).toMatchObject({ value: 2, done: true });
    await pass(AFTER_MS);
    expect(out.at(-1)).toBeNull();
  });
  it("says so while a hand rests, and nothing more afterwards", async () => {
    share(disc());
    await pass(STILL_MS * 2 + 50);
    expect(out.length).toBe(3);
    unshare();
    await pass(STILL_MS * 3);
    expect(out.length).toBe(4);
    expect(out.at(-1)).toBeNull();
  });
  it("counts each movement", async () => {
    share({ kind: "dial", value: 1 });
    await pass(SEND_MS);
    share({ kind: "dial", value: 2 }, true);
    await pass(SEND_MS);
    share({ kind: "dial", value: 3 });
    await pass(SEND_MS);
    const [a, b, c] = out as Signal[];
    expect(b.turn).toBe(a.turn);
    expect(c.turn).toBe(a.turn + 1);
  });
  it("stays quiet where it is not allowed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const no = vi.fn(() => Promise.reject(new Error("permission-denied")));
    tellThrough(no);
    for (let value = 0; value < 5; value++) {
      share({ kind: "dial", value });
      await pass(SEND_MS);
    }
    expect(no).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
  it("takes it along when the page is left", async () => {
    share(disc());
    await pass(1);
    tellThrough(null);
    expect(out.at(-1)).toBeNull();
  });
});

describe("what it hears of the others", () => {
  it("follows a hand, but not its own", async () => {
    share({ kind: "dial", value: 9 });
    await pass(1);
    hear("me", out[0]);
    expect(guestsNow()).toHaveLength(0);
    hear("milo", from({ kind: "dial", value: 70 } as Partial<Signal>));
    expect(dialNow()).toBe(70);
    hear("milo", null);
    expect(dialNow()).toBeNull();
  });
  it("lets a record that was taken back fade", async () => {
    hear("milo", from());
    hear("milo", null);
    expect(discNow()?.gone).toBe(true);
    await pass(400);
    expect(discNow()).toBeNull();
  });
  it("drops a hand that is not heard of any more", async () => {
    hear("milo", from());
    await pass(LOST_MS - 1);
    expect(discNow()?.gone).toBe(false);
    await pass(500);
    expect(discNow()).toBeNull();
  });
  it("keeps to the end what was let go, whatever arrives late", () => {
    hear("milo", from({ done: true }));
    hear("milo", from({ x: 0.5 } as Partial<Signal>));
    expect(discNow()?.signal).toMatchObject({ done: true, x: 0 });
    hear("milo", null);
    expect(discNow()?.gone).toBe(false);
    fileGuest(discNow()!);
    expect(discNow()?.filed).toBe(true);
    finishGuest(discNow()!);
    expect(discNow()).toBeNull();
    // Heard once more, it does not land twice; the next one does.
    hear("milo", from({ done: true }));
    expect(discNow()).toBeNull();
    hear("milo", from({ turn: 2 }));
    expect(discNow()).not.toBeNull();
  });
});
