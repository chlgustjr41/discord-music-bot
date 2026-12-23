/**
 * The dashboard's two sides: "Radio" in the title turns to the original
 * design, "New design" turns back, and the session is not touched by either.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ state: {} as Record<string, unknown>, updateDoc: vi.fn(async () => {}) }));

vi.mock("../firebase", () => ({ db: {}, auth: {}, app: {} }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(), query: vi.fn(), orderBy: vi.fn(), limit: vi.fn(), where: vi.fn(), doc: vi.fn(),
  onSnapshot: () => () => {}, getDoc: async () => ({ exists: () => false, data: () => undefined }),
  getDocs: async () => ({ docs: [] }), setDoc: vi.fn(), addDoc: vi.fn(), deleteDoc: vi.fn(), updateDoc: fake.updateDoc,
  increment: vi.fn(), serverTimestamp: vi.fn(), writeBatch: vi.fn(), runTransaction: vi.fn(),
}));
vi.mock("firebase/auth", () => ({ onAuthStateChanged: () => () => {}, getAuth: vi.fn(), GoogleAuthProvider: vi.fn() }));
vi.mock("../hooks/useAuth", () => ({ useAuth: () => ({ user: null, loading: false, signInWithGoogle: vi.fn(), logout: vi.fn() }) }));
vi.mock("../hooks/usePresence", () => ({ usePresence: () => ({ participants: [], selfId: null }) }));
vi.mock("../hooks/useServerState", () => ({
  useServerState: () => ({ serverId: "s1", state: fake.state, error: null, loading: false, sessionExpired: false }),
}));

import { Dashboard } from "./Dashboard";

const open = () =>
  render(
    <MemoryRouter initialEntries={["/dashboard/ABC123"]}>
      <Routes>
        <Route path="/" element={<p>The home page</p>} />
        <Route path="/dashboard/:sessionCode" element={<Dashboard />} />
      </Routes>
    </MemoryRouter>,
  );
const radio = () => screen.findByRole("button", { name: "Radio" });
const back = () => screen.findByRole("button", { name: "New design" });

// Loaded ahead: on a busy machine, preparing its many files for the first
// time can take longer than a test waits for a button.
beforeAll(async () => {
  await import("./OriginalDashboard");
}, 30_000);

beforeEach(() => {
  localStorage.clear();
  fake.updateDoc.mockClear();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  Element.prototype.scrollIntoView ??= vi.fn();
  fake.state = {
    sessionCode: "ABC123", serverName: "Rooftop", voiceChannelName: "Lounge", voiceChannelId: "1",
    queue: [], currentTrack: null, isPaused: false, loopMode: "off", volume: 50,
  };
});

describe("the title", () => {
  it("begins with the logo, which leads to the home page", async () => {
    open();
    fireEvent.click(screen.getByRole("link", { name: "Jacky Music home page" }));
    expect(await screen.findByText("The home page")).toBeInTheDocument();
  });

  it("says both names to a screen reader, whichever is up", () => {
    open();
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName(/^Rooftop, Lounge\s*Radio$/);
  });

  it("is Jacky Radio while no name is known", () => {
    fake.state = { ...fake.state, serverName: "", voiceChannelName: "" };
    open();
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName("Jacky Radio");
  });
});

describe("turning over", () => {
  it("goes to the original design and back, leaving the session alone", async () => {
    open();
    fireEvent.click(await radio());
    expect(await back()).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Radio" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Rooftop" })).toBeInTheDocument();
    expect(document.documentElement).toHaveClass("original");

    fireEvent.click(await back());
    expect(await radio()).toHaveFocus();
    expect(document.documentElement).not.toHaveClass("original");
    expect(fake.updateDoc).not.toHaveBeenCalled();
  });

  it("is remembered for the next visit", async () => {
    const first = open();
    fireEvent.click(await radio());
    await back();
    first.unmount();
    const second = open();
    fireEvent.click(await back());
    await radio();
    second.unmount();
    open();
    expect(await radio()).toBeInTheDocument();
  });

  it("uses the browser's own turning where there is one", async () => {
    const start = vi.fn((change: () => void) => {
      expect(document.documentElement.dataset.turn).toBe("original");
      change();
      return { ready: Promise.reject(new Error("skipped")), finished: Promise.resolve() };
    });
    Object.assign(document, { startViewTransition: start });
    try {
      open();
      fireEvent.click(await radio());
      await back();
      expect(start).toHaveBeenCalledOnce();
      await waitFor(() => expect(document.documentElement.dataset.turn).toBeUndefined());
    } finally {
      delete (document as { startViewTransition?: unknown }).startViewTransition;
    }
  });
});
