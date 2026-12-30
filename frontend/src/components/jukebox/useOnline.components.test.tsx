import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ state: {} as Record<string, unknown>, asked: [] as string[], refuse: false }));
vi.mock("../../firebase", () => ({ db: {} }));
vi.mock("../../lib/social", () => ({ bumpMemberStat: vi.fn() }));
vi.mock("firebase/firestore", () => ({
  doc: vi.fn(),
  updateDoc: async (_ref: unknown, data: Record<string, unknown>) => {
    fake.asked.push(data.searchQuery as string);
    if (fake.refuse) throw new Error("no");
    fake.state = { ...fake.state, ...data };
  },
}));
vi.mock("./session", () => ({ useJukebox: () => ({ serverId: "s1", state: fake.state }) }));

import { useOnline } from "./useOnline";

const song = (title: string) => ({ title, artist: "", url: title, thumbnail: "", duration: 1 });
let hook: ReturnType<typeof renderHook<ReturnType<typeof useOnline>, { q: string; mine: boolean }>>;
const open = (q: string, mine = true) => (hook = renderHook((p: { q: string; mine: boolean }) => useOnline(p.q, p.mine), { initialProps: { q, mine } }));
const wait = async (ms: number, q: string, mine = true) => {
  await act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  hook.rerender({ q, mine });
};
/** The document changes: somebody asks, or the bot answers. */
const change = (data: Record<string, unknown>, q: string, mine = true) => {
  fake.state = { ...fake.state, ...data };
  hook.rerender({ q, mine });
};
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(fake, { state: { searchQuery: "", searchResults: [song("old")] }, asked: [], refuse: false });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("asks the bot once the words rest, and shows its answer", async () => {
  open("night");
  await wait(600, "night");
  expect(fake.asked).toEqual(["night"]);
  expect(hook.result.current.status).toBe("searching");
  change({ searchQuery: "", searchResults: [song("a")] }, "night");
  expect(hook.result.current).toMatchObject({ status: "done", results: [{ title: "a" }] });
  await wait(10000, "night");
  expect(fake.asked).toHaveLength(1);
});
it("listens to the answer for somebody else's words, without asking", async () => {
  open("night", false);
  change({ searchQuery: "night", searchResults: [] }, "night", false);
  await wait(1000, "night", false);
  change({ searchQuery: "", searchResults: [song("a")] }, "night", false);
  expect(hook.result.current).toMatchObject({ status: "done", results: [{ title: "a" }] });
  await wait(10000, "night", false);
  expect(fake.asked).toEqual([]);
});
it("asks itself when nobody does", async () => {
  open("night", false);
  await wait(3600, "night", false);
  expect(fake.asked).toEqual(["night"]);
});
it("does not take the answer to other words, and asks again", async () => {
  open("night");
  await wait(600, "night");
  change({ searchQuery: "jazz" }, "night");
  change({ searchQuery: "", searchResults: [song("jazz")] }, "night");
  expect(hook.result.current.status).toBe("searching");
  await wait(600, "night");
  await wait(600, "night");
  expect(fake.asked).toEqual(["night", "night"]);
  change({ searchQuery: "", searchResults: [song("a")] }, "night");
  expect(hook.result.current).toMatchObject({ status: "done", results: [{ title: "a" }] });
});
it("says so when it may not ask", async () => {
  fake.refuse = true;
  open("night");
  await wait(600, "night");
  expect(hook.result.current.status).toBe("failed");
});
