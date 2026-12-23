/**
 * The sign-out policy, and the one place it can quietly stop being true.
 *
 * The pure functions say how long a browser may sit idle. The hook is where
 * that promise is kept or broken: a limit that only counts while a tab is
 * open is not a limit, so most of these tests are about a session that
 * Firebase restores on page load after the browser was away.
 *
 * Firebase auth is mocked: the assertion is whether signOut is called, and
 * when — not what Firebase does with it.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signOut } from "firebase/auth";
import { useAuth } from "../hooks/useAuth";
import { idleVerdict, useIdleSignOut } from "./idleSignOut";
import {
  IDLE_LIMIT_MS,
  REMEMBERED_LIMIT_MS,
  describeIdleLimit,
  idleLimitMs,
  isLoginRemembered,
  setLoginRemembered,
  useRememberLogin,
} from "./rememberLogin";

const fake = vi.hoisted(() => ({
  listeners: new Set<(user: unknown) => void>(),
}));

vi.mock("../firebase", () => ({ auth: {}, googleProvider: {} }));
vi.mock("sonner", () => ({
  toast: { info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("firebase/auth", () => ({
  onAuthStateChanged: vi.fn((_auth: unknown, cb: (user: unknown) => void) => {
    fake.listeners.add(cb);
    return () => fake.listeners.delete(cb);
  }),
  signInWithPopup: vi.fn(async () => {}),
  signOut: vi.fn(async () => {
    for (const cb of [...fake.listeners]) cb(null);
  }),
}));

const STAMP_KEY = "jacky:lastActivity";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = new Date("2026-12-02T12:00:00Z").getTime();
const user = { uid: "u1" };

/** Firebase reporting its auth state, as it does once on every page load. */
function emitAuth(u: unknown) {
  act(() => {
    for (const cb of [...fake.listeners]) cb(u);
  });
}

/** Let `ms` pass with no interaction, then let the watchdog look at the clock. */
async function idleFor(ms: number) {
  await act(async () => {
    vi.setSystemTime(Date.now() + ms);
    await vi.advanceTimersByTimeAsync(15_000);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  localStorage.clear();
  fake.listeners.clear();
  vi.mocked(signOut).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the limit a browser is held to", () => {
  it("is 30 minutes unless the browser was remembered", () => {
    expect(idleLimitMs()).toBe(IDLE_LIMIT_MS);
    expect(IDLE_LIMIT_MS).toBe(30 * MINUTE);
  });

  it("is 30 days once remembered", () => {
    setLoginRemembered(true);
    expect(isLoginRemembered()).toBe(true);
    expect(idleLimitMs()).toBe(REMEMBERED_LIMIT_MS);
    expect(REMEMBERED_LIMIT_MS).toBe(30 * DAY);
  });

  it("goes back to 30 minutes when the choice is withdrawn", () => {
    setLoginRemembered(true);
    setLoginRemembered(false);
    expect(isLoginRemembered()).toBe(false);
    expect(idleLimitMs()).toBe(IDLE_LIMIT_MS);
  });

  it("is described in the unit a person would use", () => {
    expect(describeIdleLimit(IDLE_LIMIT_MS)).toBe("30 minutes");
    expect(describeIdleLimit(REMEMBERED_LIMIT_MS)).toBe("30 days");
  });

  it("warns in the last minute and expires at the limit, whatever the limit", () => {
    const limit = REMEMBERED_LIMIT_MS;
    expect(idleVerdict(0, limit - 2 * MINUTE, limit)).toBe("active");
    expect(idleVerdict(0, limit - MINUTE / 2, limit)).toBe("warn");
    expect(idleVerdict(0, limit, limit)).toBe("expired");
  });
});

describe("useRememberLogin", () => {
  it("re-renders every holder when the choice changes", () => {
    const a = renderHook(() => useRememberLogin());
    const b = renderHook(() => useRememberLogin());
    expect(a.result.current[0]).toBe(false);

    act(() => a.result.current[1](true));

    expect(a.result.current[0]).toBe(true);
    expect(b.result.current[0]).toBe(true);
  });
});

describe("useIdleSignOut", () => {
  it("signs out a browser that was not remembered after 30 idle minutes", async () => {
    renderHook(() => useIdleSignOut());
    emitAuth(user);

    await idleFor(29 * MINUTE - 30_000);
    expect(signOut).not.toHaveBeenCalled();

    await idleFor(2 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("leaves a remembered browser signed in through 29 idle days, not 30", async () => {
    setLoginRemembered(true);
    renderHook(() => useIdleSignOut());
    emitAuth(user);

    await idleFor(29 * DAY);
    expect(signOut).not.toHaveBeenCalled();

    await idleFor(DAY);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("applies a choice made while already signed in, without a reload", async () => {
    renderHook(() => useIdleSignOut());
    emitAuth(user);

    act(() => setLoginRemembered(true));
    await idleFor(2 * 60 * MINUTE);

    expect(signOut).not.toHaveBeenCalled();
  });

  it("counts activity as the start of a new window", async () => {
    renderHook(() => useIdleSignOut());
    emitAuth(user);

    await idleFor(20 * MINUTE);
    act(() => {
      window.dispatchEvent(new Event("pointerdown"));
    });
    await idleFor(20 * MINUTE);

    expect(signOut).not.toHaveBeenCalled();
  });

  describe("a session restored on page load", () => {
    it("is ended if it sat unused past 30 minutes and was not remembered", async () => {
      localStorage.setItem(STAMP_KEY, String(START - 2 * 60 * MINUTE));
      renderHook(() => useIdleSignOut());

      emitAuth(user);
      await act(async () => {});

      expect(signOut).toHaveBeenCalledTimes(1);
    });

    it("survives days away when remembered, and arriving restarts the window", async () => {
      setLoginRemembered(true);
      localStorage.setItem(STAMP_KEY, String(START - 12 * DAY));
      renderHook(() => useIdleSignOut());

      emitAuth(user);
      await act(async () => {});

      expect(signOut).not.toHaveBeenCalled();
      expect(Number(localStorage.getItem(STAMP_KEY))).toBe(START);
    });

    it("is ended after 30 days away even when remembered", async () => {
      setLoginRemembered(true);
      localStorage.setItem(STAMP_KEY, String(START - 31 * DAY));
      renderHook(() => useIdleSignOut());

      emitAuth(user);
      await act(async () => {});

      expect(signOut).toHaveBeenCalledTimes(1);
      // An idle sign-out is not a decision to stop trusting the browser.
      expect(isLoginRemembered()).toBe(true);
    });
  });

  it("does not hold a stale stamp against the next sign-in", async () => {
    localStorage.setItem(STAMP_KEY, String(START - 5 * DAY));
    renderHook(() => useIdleSignOut());

    emitAuth(null); // page loaded signed out: the stamp belongs to no one
    expect(localStorage.getItem(STAMP_KEY)).toBeNull();

    emitAuth(user);
    await idleFor(10 * MINUTE);

    expect(signOut).not.toHaveBeenCalled();
  });
});

describe("signing out by hand", () => {
  it("withdraws the remember-me choice with it", async () => {
    setLoginRemembered(true);
    const { result } = renderHook(() => useAuth());

    await act(async () => {
      await result.current.logout();
    });

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(isLoginRemembered()).toBe(false);
  });
});
