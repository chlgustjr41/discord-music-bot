import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGAIN_MS, FREE_MS, GONE_MS, REST_MS, SEND_MS, fromWire, toWire, type Pointer } from "../../lib/pointers";
import { forgetPointers, hearPointer, hold, holderOf, holding, letGo, point, pointThrough, pointersNow, stir } from "./pointers";

const theirs = (over: Partial<Pointer> = {}): Pointer => ({ spot: "find/search", x: 0.5, y: 0.5, holds: true, moves: false, tab: "other", ...over });
let sent: Pointer[] = [];
const last = () => sent.at(-1);
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  pointThrough(async (p) => void sent.push(p), "b");
});
afterEach(() => {
  pointThrough(null);
  forgetPointers();
  vi.useRealTimers();
});

describe("what this page tells", () => {
  it("says nothing until something is pressed, and then only the latest", async () => {
    stir();
    await wait(1000);
    expect(sent).toHaveLength(0);
    for (const spot of ["tabs/a", "tabs/b", "tabs/c"]) point({ spot, x: 0, y: 0 });
    await wait(SEND_MS * 2);
    expect(sent.map((p) => p.spot)).toEqual(["tabs/a", "tabs/c"]);
  });
  it("tells that the mouse moves, and that it rests, but not where it goes", async () => {
    point({ spot: "tabs/a", x: 0, y: 0 });
    await wait(SEND_MS);
    for (let i = 0; i < 50; i++) {
      stir();
      await wait(100);
    }
    expect(last()?.moves).toBe(true);
    const before = sent.length;
    expect(before).toBeLessThanOrEqual(2);
    await wait(REST_MS + SEND_MS);
    expect(last()?.moves).toBe(false);
    expect(sent).toHaveLength(before + 1);
  });
  it("holds a field while one types, and lets go of it by itself", async () => {
    hold("find/search");
    expect(holding()).toBe(true);
    for (let i = 0; i < 12; i++) {
      await wait(1000);
      hold("find/search");
    }
    // Said again now and then, or the others would take it for a closed page.
    expect(sent.length).toBeGreaterThanOrEqual(Math.floor(12_000 / AGAIN_MS));
    await wait(FREE_MS + SEND_MS);
    expect(holding()).toBe(false);
    expect(last()?.holds).toBe(false);
  });
  it("lets go of the field when something else is pressed", async () => {
    hold("find/search");
    point({ spot: "tabs/a", x: 0, y: 0 });
    await wait(SEND_MS * 2);
    expect(last()).toMatchObject({ spot: "tabs/a", holds: false });
  });
  it("stays quiet where it is not allowed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const refused = vi.fn(async () => Promise.reject(new Error("no")));
    pointThrough(refused, "b");
    point({ spot: "tabs/x", x: 0, y: 0 });
    await wait(SEND_MS);
    point({ spot: "tabs/y", x: 0, y: 0 });
    await wait(SEND_MS * 4);
    expect(refused).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe("what it hears of the others", () => {
  it("knows who is in a field, whichever part of the page it is in", () => {
    hearPointer("a", theirs());
    expect(holderOf("search")).toBe("a");
    expect(holderOf("map")).toBe("");
    hearPointer("a", theirs({ holds: false }));
    expect(holderOf("search")).toBe("");
  });
  it("gives a field that two took at once to one of them, on both pages", () => {
    hold("find/search");
    hearPointer("a", theirs());
    hearPointer("c", theirs());
    // This page is b's: a was first by name, c was not.
    expect(holderOf("search")).toBe("a");
    hearPointer("a", null);
    expect(holderOf("search")).toBe("");
    letGo();
    expect(holderOf("search")).toBe("c");
  });
  it("frees a field whose page was closed", async () => {
    hearPointer("a", theirs());
    await wait(GONE_MS + 1);
    expect(holderOf("search")).toBe("");
    expect(pointersNow().get("a")).toMatchObject({ spot: "find/search", holds: false });
  });
  it("takes what was there before it for a place, and not for a hold", () => {
    hearPointer("a", theirs(), true);
    expect(holderOf("search")).toBe("");
    expect(pointersNow().has("a")).toBe(true);
  });
  it("does not show the reader to themselves", () => {
    hearPointer("b", theirs());
    expect(pointersNow().size).toBe(0);
  });
});

describe("the documents", () => {
  it("come back as they went", () => expect(fromWire(toWire(theirs({ x: 0.25 })))).toEqual(theirs({ x: 0.25 })));
  it.each([undefined, {}, { spot: "Blueming – IU", tab: "x" }, { spot: "a".repeat(65), tab: "x" }, { spot: "tabs/a" }])("refuses %j", (data) =>
    expect(fromWire(data)).toBeNull());
  it("are cut to size", () => {
    expect(fromWire({ spot: "tabs/a", tab: "x", x: 7, y: "z", holds: 1 })).toEqual({ spot: "tabs/a", tab: "x", x: 1, y: 0.5, holds: false, moves: false });
    expect(toWire(theirs({ spot: "Words!" })).spot).toBe("");
  });
});
