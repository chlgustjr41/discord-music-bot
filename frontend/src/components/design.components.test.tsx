/**
 * The dashboard's three designs: the title turns from each to the next and
 * round again, and the session is not touched by it.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
// The button in the title of each design; a press goes to the next one.
const side = () => screen.findByRole("button", { name: /Change the design$/ });
const jukebox = () => screen.findByRole("button", { name: "Radio" });
const original = () => screen.findByRole("button", { name: "New design" });
const html = document.documentElement;

// Loaded ahead: on a busy machine, preparing its many files for the first
// time can take longer than a test waits for a button.
beforeAll(async () => {
  await Promise.all([import("./jukebox/Jukebox"), import("./OriginalDashboard")]);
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
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName(/^Rooftop Radio, voice channel Lounge/);
  });

  describe.each(["side", "jukebox"])("in the %s design", (design) => {
    const mark = () => document.querySelector("h1 .name-mark");
    const ICON = "https://cdn.discordapp.com/icons/1/abc.png?size=1024";
    beforeEach(() => localStorage.setItem("jacky:design", design));
    afterEach(() => void vi.useRealTimers());

    it("marks the server with its icon and the channel with Discord's sign, as they turn", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      fake.state = { ...fake.state, serverIcon: ICON };
      open();
      await waitFor(() => expect(mark()).toHaveClass("server"));
      expect(mark()?.parentElement).toHaveTextContent("Rooftop");
      expect(mark()?.querySelector("img")).toHaveAttribute("src", "https://cdn.discordapp.com/icons/1/abc.png?size=128");
      await act(async () => {}); // the clock starts once the design is up
      act(() => void vi.advanceTimersByTime(7100));
      expect(mark()).toHaveClass("channel");
      expect(mark()?.parentElement).toHaveTextContent("Lounge");
      expect(mark()?.querySelector("svg")).toBeInTheDocument();
    });

    it("has the server's first letter when there is no icon, or it does not load", async () => {
      fake.state = { ...fake.state, serverIcon: ICON };
      open();
      await waitFor(() => expect(mark()?.querySelector("img")).toBeInTheDocument());
      fireEvent.error(mark()!.querySelector("img")!);
      expect(mark()?.querySelector("img")).toBeNull();
      expect(mark()).toHaveTextContent(/^R$/);
    });
  });

  it("is Jacky Radio while no name is known", () => {
    fake.state = { ...fake.state, serverName: "", voiceChannelName: "" };
    open();
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName(/^Jacky Radio/);
  });
});

describe("turning to the next design", () => {
  it("goes round all three, leaving the session alone and nothing of a design behind", async () => {
    open();
    expect(html).toHaveClass("sd-open");
    fireEvent.click(await side());
    expect(await jukebox()).toHaveFocus();
    expect(html).not.toHaveClass("sd-open");
    expect(html.style.fontSize).toBe("");
    expect(html.dataset.look).toBeUndefined();

    fireEvent.click(await jukebox());
    expect(await original()).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Radio" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Rooftop" })).toBeInTheDocument();
    expect(html).toHaveClass("original");

    fireEvent.click(await original());
    expect(await side()).toHaveFocus();
    expect(html).not.toHaveClass("original");
    expect(html).toHaveClass("sd-open");
    expect(fake.updateDoc).not.toHaveBeenCalled();
  });

  it("is remembered for the next visit", async () => {
    const first = open();
    fireEvent.click(await side());
    fireEvent.click(await jukebox());
    await original();
    first.unmount();
    const second = open();
    fireEvent.click(await original());
    await side();
    second.unmount();
    open();
    expect(await side()).toBeInTheDocument();
  });

  it("starts with the first design when the one kept is not known", async () => {
    localStorage.setItem("jacky:design", "marble");
    open();
    expect(await side()).toBeInTheDocument();
  });

  it("uses the browser's own turning where there is one", async () => {
    const start = vi.fn((change: () => void) => {
      expect(html.dataset.turn).toBe("jukebox");
      change();
      return { ready: Promise.reject(new Error("skipped")), finished: Promise.resolve() };
    });
    Object.assign(document, { startViewTransition: start });
    try {
      open();
      fireEvent.click(await side());
      await jukebox();
      expect(start).toHaveBeenCalledOnce();
      await waitFor(() => expect(html.dataset.turn).toBeUndefined());
    } finally {
      delete (document as { startViewTransition?: unknown }).startViewTransition;
    }
  });
});
