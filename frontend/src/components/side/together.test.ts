import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/identity", () => ({ ANONYMOUS_NAME: "Somebody" }));

import { CALM_MS, QUIET_MS, commonOf } from "./together";
import { keepFor } from "./tools";

const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("something everybody has in common", () => {
  const sent: string[] = [];
  let common: ReturnType<typeof commonOf<string>>;
  beforeEach(() => {
    vi.useFakeTimers();
    sent.length = 0;
    common = commonOf(() => "", 250);
    common.plug(async (value) => void sent.push(value));
  });
  afterEach(() => vi.useRealTimers());

  it("tells the others only the latest, and not at every letter", async () => {
    for (const text of ["n", "ni", "nig"]) common.say(text);
    expect(sent).toEqual(["n"]);
    await later(250);
    expect(sent).toEqual(["n", "nig"]);
    await later(5000);
    expect(sent).toHaveLength(2);
  });
  it("sends one at a time", async () => {
    let done = () => {};
    common.plug((value) => new Promise((yes) => {
      sent.push(value);
      done = yes;
    }));
    common.say("a");
    common.say("ab");
    await later(1000);
    expect(sent).toEqual(["a"]);
    done();
    await later(0);
    expect(sent).toEqual(["a", "ab"]);
  });
  it("shows whose doing it is, and for how long they are at it", async () => {
    common.hear("night", "u2");
    expect(common.now()).toEqual({ value: "night", by: "u2", live: true });
    await later(CALM_MS);
    expect(common.now()).toEqual({ value: "night", by: "u2", live: false });
    common.say("nights");
    expect(common.now()).toEqual({ value: "nights", by: "", live: false });
  });
  it("does not change words under one's own fingers, but after", async () => {
    common.say("a");
    common.hear("theirs", "u2");
    expect(common.now().value).toBe("a");
    await later(QUIET_MS);
    expect(common.now()).toMatchObject({ value: "theirs", by: "u2" });
  });
  it("forgets what others said before its own words arrived", async () => {
    common.say("a");
    common.hear("theirs", "u2");
    common.echo();
    await later(QUIET_MS * 2);
    expect(common.now().value).toBe("a");
  });
  it("is the page's own without a connection, and after one that is refused", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const refuse = vi.fn().mockRejectedValue(new Error("no"));
    common.plug(refuse);
    common.say("a");
    await later(1000);
    common.say("ab");
    await later(1000);
    expect(refuse).toHaveBeenCalledTimes(1);
    expect(common.now().value).toBe("ab");
    common.hear("b", "u2");
    common.plug(null);
    expect(common.now()).toEqual({ value: "b", by: "", live: false });
    warn.mockRestore();
  });
  it("starts from nothing on another session", () => {
    common.hear("night", "u2");
    keepFor("another");
    expect(common.now()).toEqual({ value: "", by: "", live: false });
  });
});
