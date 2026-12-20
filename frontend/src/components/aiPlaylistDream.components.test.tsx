/**
 * The AI playlist "dream" indicator. As with the other component tests, the
 * dashboard cannot be loaded without a live session, so the cloud is rendered
 * directly from the progress document the bot would have written.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiPlaylistDream, DreamCloud } from "./AiPlaylistDream";
import {
  NOTE_LINGER_MS,
  REVEAL_STEP_MS,
  TYPE_TICK_MS,
  TYPE_TICKS,
  visibleUntil,
} from "../lib/aiBuild";
import type { AiBuild } from "../types";

const live = vi.hoisted(() => ({ build: null as AiBuild | null }));
vi.mock("../hooks/useAiBuild", () => ({ useAiBuild: () => live.build }));

const song = (n: number) => ({ title: `Song ${n}`, artist: `Artist ${n}` });
const pick = (n: number) => ({
  ...song(n),
  thumbnail: `https://i.ytimg.com/vi/id${n}/mqdefault.jpg`,
});

function build(over: Partial<AiBuild> = {}): AiBuild {
  return {
    id: "b1",
    status: "picking",
    label: "kpop playlist",
    topic: "kpop",
    source: "web",
    requestedCount: 10,
    searched: true,
    basis: [],
    found: 60,
    candidates: Array.from({ length: 24 }, (_, i) => song(i + 1)),
    considering: [],
    picked: [],
    skipped: 0,
    name: "",
    queued: false,
    error: "",
    updatedAt: null,
    ...over,
  };
}

/** Let the typing take `steps` steps. One at a time: each step is scheduled
 *  by the render the one before it caused. */
function type(steps: number) {
  for (let i = 0; i < steps; i++) act(() => void vi.advanceTimersByTime(TYPE_TICK_MS));
}

const bubbleStates = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("[data-state]")).map(
    (el) => `${el.querySelector("p")?.textContent}:${el.getAttribute("data-state")}`,
  );

beforeEach(() => {
  vi.useFakeTimers();
  live.build = null;
});
afterEach(() => vi.useRealTimers());

describe("DreamCloud", () => {
  it("shows what the model is writing while it searches, instead of a blank wait", () => {
    const searching = build({ status: "searching", candidates: [] });
    const { container, rerender } = render(<DreamCloud build={searching} onHide={() => {}} />);
    // Nothing from the model yet: the plain waiting state.
    expect(screen.queryByText(/What the AI is writing/)).not.toBeInTheDocument();
    expect(container.querySelector(".dream-caret")).toBeNull();

    const words = "Looking for this year’s charts\n• K-pop";
    rerender(<DreamCloud build={{ ...searching, thinking: words }} onHide={() => {}} />);
    const stream = screen.getByText(/What the AI is writing/).parentElement!;
    // Typed out, not dropped in: only part of it is there after a moment…
    type(3);
    expect(stream.textContent).not.toContain("K-pop");
    expect(stream.textContent).toContain("Loo");
    // …and all of it within the time one batch is given.
    type(TYPE_TICKS + 5);
    expect(stream.textContent).toContain(words);
    // Real text that can be read, but not announced as it changes.
    expect(stream.closest("[aria-hidden='true']")).toBeNull();
    expect(stream.closest("[aria-live], [role='status']")).toBeNull();
  });

  it("goes on typing when more of the model's words arrive", () => {
    const searching = build({ status: "searching", candidates: [], thinking: "First line" });
    const { rerender } = render(<DreamCloud build={searching} onHide={() => {}} />);
    type(TYPE_TICKS + 5);
    rerender(
      <DreamCloud build={{ ...searching, thinking: "First line\n1. Searched Melon" }} onHide={() => {}} />,
    );
    const stream = screen.getByText(/What the AI is writing/).parentElement!;
    expect(stream.textContent).toContain("First line");
    type(TYPE_TICKS + 5);
    expect(stream.textContent).toContain("1. Searched Melon");
  });

  it("puts the candidates back in place of the model's words once there are some", () => {
    const { container } = render(
      <DreamCloud build={build({ thinking: "Looking for charts" })} onHide={() => {}} />,
    );
    expect(screen.queryByText(/What the AI is writing/)).not.toBeInTheDocument();
    expect(bubbleStates(container).length).toBe(6);
  });

  it("shows the model's words at once when motion is reduced", () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    try {
      const searching = build({ status: "searching", candidates: [], thinking: "All of it" });
      render(<DreamCloud build={searching} onHide={() => {}} />);
      act(() => void vi.advanceTimersByTime(1));
      expect(screen.getByText(/What the AI is writing/).parentElement!.textContent).toContain(
        "All of it",
      );
    } finally {
      window.matchMedia = original;
    }
  });

  it("names the build and floats the candidates being weighed", () => {
    const { container } = render(<DreamCloud build={build()} onHide={() => {}} />);
    expect(screen.getByText("Dreaming up kpop playlist")).toBeInTheDocument();
    expect(bubbleStates(container)).toEqual(
      [1, 2, 3, 4, 5, 6].map((n) => `Song ${n}:floating`),
    );
    expect(screen.getByText("0 / 10")).toBeInTheDocument();
  });

  it("labels where the songs come from as soon as the bot says", () => {
    const { rerender } = render(<DreamCloud build={build()} onHide={() => {}} />);
    expect(screen.queryByText("Web search")).not.toBeInTheDocument();
    expect(screen.queryByText("Play history")).not.toBeInTheDocument();

    rerender(<DreamCloud build={build({ basis: ["history"] })} onHide={() => {}} />);
    expect(screen.getByText("Play history")).toBeInTheDocument();

    rerender(<DreamCloud build={build({ basis: ["history", "web"] })} onHide={() => {}} />);
    expect(screen.getByText("Play history")).toBeInTheDocument();
    expect(screen.getByText("Web search")).toBeInTheDocument();

    // Songs reused from an earlier search are never presented as a new one.
    rerender(<DreamCloud build={build({ basis: ["pool"] })} onHide={() => {}} />);
    expect(screen.getByText("Earlier web search")).toBeInTheDocument();
    expect(screen.queryByText("Web search")).not.toBeInTheDocument();
  });

  it("highlights the songs being looked up and says so", () => {
    const { container } = render(
      <DreamCloud build={build({ considering: [song(1), song(2)] })} onHide={() => {}} />,
    );
    expect(bubbleStates(container).slice(0, 3)).toEqual([
      "Song 1:considering",
      "Song 2:considering",
      "Song 3:floating",
    ]);
    expect(screen.getByText("Checking “Song 1” on YouTube…")).toBeInTheDocument();
  });

  it("deals picks out one at a time, however many arrive together", () => {
    const { container } = render(
      <DreamCloud build={build({ picked: [pick(1), pick(2), pick(3)] })} onHide={() => {}} />,
    );
    expect(screen.getByText("0 / 10")).toBeInTheDocument();
    expect(container.querySelectorAll("img")).toHaveLength(0);

    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    expect(screen.getByText("1 / 10")).toBeInTheDocument();
    expect(container.querySelectorAll("img")).toHaveLength(1);
    // The first candidate has had its turn: it pops, and a new one floats in.
    expect(bubbleStates(container)[0]).toBe("Song 1:popped");
    expect(bubbleStates(container)).toContain("Song 7:floating");

    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    expect(screen.getByText("3 / 10")).toBeInTheDocument();
    expect(container.querySelectorAll("img")).toHaveLength(3);
  });

  it("counts skipped candidates as decided too", () => {
    const { container } = render(
      <DreamCloud build={build({ skipped: 2 })} onHide={() => {}} />,
    );
    expect(bubbleStates(container).slice(0, 3)).toEqual([
      "Song 1:popped",
      "Song 2:popped",
      "Song 3:floating",
    ]);
  });

  it("only requests artwork from allowed hosts", () => {
    const evil = { ...song(1), thumbnail: "https://evil.example/track.gif" };
    const { container } = render(
      <DreamCloud build={build({ picked: [evil] })} onHide={() => {}} />,
    );
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    expect(screen.getByText("1 / 10")).toBeInTheDocument();
    expect(container.querySelectorAll("img")).toHaveLength(0);
  });

  it("shows the search phase before any candidate exists", () => {
    const { container } = render(
      <DreamCloud build={build({ status: "searching", candidates: [] })} onHide={() => {}} />,
    );
    expect(screen.getByText("Searching the web for “kpop”…")).toBeInTheDocument();
    expect(bubbleStates(container)).toEqual([]);
    expect(screen.getByRole("status")).toHaveTextContent("Searching the web for kpop.");
  });

  it("settles on the saved playlist once every pick has landed", () => {
    const done = build({
      status: "done",
      name: "kpop",
      queued: true,
      picked: [pick(1), pick(2)],
    });
    const { container } = render(<DreamCloud build={done} onHide={() => {}} />);
    // Not announced as finished on screen while songs are still arriving.
    expect(screen.getByText("Adding songs…")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    expect(screen.getByText("Saved as “kpop” — added to the queue")).toBeInTheDocument();
    expect(screen.getByText("Dreamed up kpop playlist")).toBeInTheDocument();
    expect(bubbleStates(container)).toEqual([]);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Playlist kpop is ready: 2 songs, added to the queue.",
    );
  });

  it("ends with the AI's note, and stays up long enough to read it", () => {
    const done = build({
      status: "done",
      name: "kpop",
      queued: true,
      picked: [pick(1)],
      note: "Chosen from the Melon and Billboard K-pop charts.",
    });
    render(<DreamCloud build={done} onHide={() => {}} />);
    // Not before the last pick has landed.
    expect(screen.queryByText(/Chosen from the Melon/)).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    expect(
      screen.getByText("“Chosen from the Melon and Billboard K-pop charts.”"),
    ).toBeInTheDocument();
    expect(visibleUntil(done, 0) - visibleUntil({ ...done, note: "" }, 0)).toBe(NOTE_LINGER_MS);
  });

  it("shows no note for a failed build or while still working", () => {
    const note = "Chosen from charts.";
    const { rerender } = render(<DreamCloud build={build({ note })} onHide={() => {}} />);
    expect(screen.queryByText(/Chosen from charts/)).not.toBeInTheDocument();
    rerender(<DreamCloud build={build({ status: "failed", note, error: "x" })} onHide={() => {}} />);
    expect(screen.queryByText(/Chosen from charts/)).not.toBeInTheDocument();
  });

  it("reports a failure with the bot's own phrase", () => {
    render(
      <DreamCloud
        build={build({ status: "failed", error: "the daily AI search limit has been reached." })}
        onHide={() => {}}
      />,
    );
    expect(
      screen.getByText("Couldn't finish: the daily AI search limit has been reached."),
    ).toBeInTheDocument();
    expect(screen.getByText("No playlist this time")).toBeInTheDocument();
  });

  it("keeps the announcement coarse: one status region that ignores per-song churn", () => {
    const { rerender } = render(<DreamCloud build={build()} onHide={() => {}} />);
    const before = screen.getByRole("status").textContent;
    rerender(
      <DreamCloud
        build={build({ considering: [song(4)], picked: [pick(1), pick(2)], skipped: 1 })}
        onHide={() => {}}
      />,
    );
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS * 3));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe(before);
  });

  it("shows every pick at once when the user prefers reduced motion", () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      render(
        <DreamCloud build={build({ picked: [pick(1), pick(2), pick(3)] })} onHide={() => {}} />,
      );
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByText("3 / 10")).toBeInTheDocument();
    } finally {
      window.matchMedia = original;
    }
  });

  it("has a labelled, keyboard-reachable hide button", () => {
    const onHide = vi.fn();
    render(<DreamCloud build={build()} onHide={onHide} />);
    const hide = screen.getByRole("button", { name: "Hide playlist progress" });
    hide.focus();
    expect(hide).toHaveFocus();
    fireEvent.click(hide);
    expect(onHide).toHaveBeenCalledOnce();
    // The region is named by its visible title, which exists.
    const region = screen.getByRole("region", { name: "Dreaming up kpop playlist" });
    expect(region).toBeInTheDocument();
  });
});

describe("AiPlaylistDream", () => {
  it("renders nothing when no build is in flight", () => {
    const { container } = render(<AiPlaylistDream serverId="1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("stays hidden for the build that was dismissed, and returns for the next", () => {
    live.build = build({ id: "b1" });
    const { rerender, container } = render(<AiPlaylistDream serverId="1" />);
    fireEvent.click(screen.getByRole("button", { name: "Hide playlist progress" }));
    expect(container).toBeEmptyDOMElement();

    live.build = build({ id: "b1", picked: [pick(1)] });
    rerender(<AiPlaylistDream serverId="1" />);
    expect(container).toBeEmptyDOMElement();

    live.build = build({ id: "b2", label: "rock playlist" });
    rerender(<AiPlaylistDream serverId="1" />);
    expect(screen.getByText("Dreaming up rock playlist")).toBeInTheDocument();
  });

  it("starts a new build's reveal from zero", () => {
    live.build = build({ id: "b1", picked: [pick(1), pick(2)] });
    const { rerender } = render(<AiPlaylistDream serverId="1" />);
    // One step per act: the next reveal is only scheduled after a re-render.
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    expect(screen.getByText("2 / 10")).toBeInTheDocument();

    live.build = build({ id: "b2", picked: [pick(3)] });
    rerender(<AiPlaylistDream serverId="1" />);
    expect(screen.getByText("0 / 10")).toBeInTheDocument();
  });
});
