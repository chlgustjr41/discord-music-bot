/**
 * The AI playlist "dream" indicator. As with the other component tests, the
 * dashboard cannot be loaded without a live session, so the cloud is rendered
 * directly from the progress document the bot would have written.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiPlaylistDream, DreamCloud, DreamExpanded, DreamPill } from "./AiPlaylistDream";
import { NOTE_LINGER_MS, REVEAL_STEP_MS, STEP_REVEAL_MS, visibleUntil } from "../lib/aiBuild";
import type { AiBuild } from "../types";

// `keep` is what the panel asks of the hook while the large view is open.
const live = vi.hoisted(() => ({ build: null as AiBuild | null, keep: false }));
vi.mock("../hooks/useAiBuild", () => ({
  useAiBuild: (_serverId: string, keep = false) => {
    live.keep = keep;
    return live.build;
  },
}));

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

const step = (key: string, title: string, detail = "") => ({ key, title, detail });
const stepTitles = () =>
  Array.from(document.querySelectorAll("ol > li[class~='dream-in']")).map(
    (li) => li.querySelector("span.block")?.firstChild?.textContent,
  );

/** Pretend the user asked for reduced motion while `run` renders. */
function withReducedMotion(run: () => void) {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  try {
    run();
  } finally {
    window.matchMedia = original;
  }
}

const bubbleStates = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("[data-state]")).map(
    (el) => `${el.querySelector("p")?.textContent}:${el.getAttribute("data-state")}`,
  );

beforeEach(() => {
  vi.useFakeTimers();
  live.build = null;
  live.keep = false;
});
afterEach(() => vi.useRealTimers());

describe("DreamCloud", () => {
  it("tells a search as steps to follow, not as the model's words streaming past", () => {
    const searching = build({ status: "searching", candidates: [] });
    const { rerender } = render(<DreamCloud build={searching} />);
    // Nothing reported yet: the plain waiting state.
    expect(screen.queryByRole("region", { name: "Steps so far" })).not.toBeInTheDocument();

    const steps = [
      step("request", "Popular K-pop songs.", "Heard: “create a kpop playlist”"),
      step("search", "Searching the web"),
    ];
    rerender(
      <DreamCloud build={{ ...searching, steps, thinking: "Looking for this year’s charts" }} />,
    );
    // The first is there at once, the second a moment later.
    act(() => void vi.advanceTimersByTime(1));
    expect(stepTitles()).toEqual(["Popular K-pop songs."]);
    act(() => void vi.advanceTimersByTime(STEP_REVEAL_MS));
    const list = screen.getByRole("region", { name: "Steps so far" });
    expect(stepTitles()).toEqual(["Popular K-pop songs.", "Searching the web"]);
    // The newest one is the one in progress; the ones before it are done.
    const items = list.querySelectorAll("li");
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(items[0]).not.toHaveAttribute("aria-current");
    // The model's raw words are not on the card at all.
    expect(screen.queryByText(/Looking for this year/)).not.toBeInTheDocument();
    // Readable, but not announced line by line.
    expect(list.closest("[aria-hidden='true']")).toBeNull();
    expect(list.closest("[aria-live], [role='status']")).toBeNull();
  });

  it("shows a spinner on the step being worked on, and only while it is", () => {
    const steps = [step("request", "Popular K-pop songs."), step("pick", "Finding songs")];
    const running = build({ status: "searching", candidates: [], steps });
    const show = (b: AiBuild) => (
      <DreamExpanded open build={b} onCollapse={() => {}} onMinimize={() => {}} />
    );
    const spinners = () =>
      Array.from(document.querySelectorAll("ol > li[class~='dream-in']")).map(
        (li) => li.querySelectorAll("[data-working].dream-spin").length,
      );
    const { rerender } = render(show(running));
    expect(spinners()).toEqual([0, 1]);
    // Failed: nothing turns any more, and the step it stopped at says so.
    rerender(show({ ...running, status: "failed", error: "YouTube isn't answering." }));
    expect(document.querySelector("[data-working]")).toBeNull();
    expect(screen.getAllByText("(stopped here)")).toHaveLength(1);
    rerender(show({ ...running, status: "done", name: "K-pop" }));
    expect(document.querySelector("[data-working]")).toBeNull();
    expect(screen.queryByText("(stopped here)")).toBeNull();
  });

  it("brings new steps in one at a time, however fast the bot reported them", () => {
    const searching = build({
      status: "searching",
      candidates: [],
      steps: [step("request", "Popular K-pop songs.")],
    });
    const { rerender } = render(<DreamCloud build={searching} />);
    // What is there when the panel opens is simply there.
    expect(stepTitles()).toEqual(["Popular K-pop songs."]);
    const three = [
      ...searching.steps!,
      step("search", "Searching the web"),
      step("m:0", "Planning the search", "Charts first."),
      step("m:1", "Searched the web for “melon chart 2026”"),
    ];
    rerender(<DreamCloud build={{ ...searching, steps: three }} />);
    expect(stepTitles()).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(STEP_REVEAL_MS));
    expect(stepTitles()).toHaveLength(2);
    act(() => void vi.advanceTimersByTime(STEP_REVEAL_MS));
    expect(stepTitles()).toEqual([
      "Popular K-pop songs.",
      "Searching the web",
      "Planning the search",
    ]);
    act(() => void vi.advanceTimersByTime(STEP_REVEAL_MS));
    expect(stepTitles()).toHaveLength(4);
  });

  it("keeps what is behind a step closed until asked for", () => {
    const searching = build({
      status: "searching",
      candidates: [],
      steps: [
        step("m:0", "Planning the search", "The user wants 2026 hits. Charts first."),
        step("search", "Searching the web"),
      ],
    });
    render(<DreamCloud build={searching} />);
    const more = screen.getByRole("button", { name: /Planning the search/ });
    expect(more).toHaveTextContent("Show more");
    expect(more).toHaveAttribute("aria-expanded", "false");
    // It controls an element that exists.
    const detail = document.getElementById(more.getAttribute("aria-controls")!)!;
    expect(detail).toHaveTextContent("The user wants 2026 hits. Charts first.");
    expect(detail).not.toBeVisible();

    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(more).toHaveTextContent("Show less");
    expect(detail).toBeVisible();
    fireEvent.click(more);
    expect(detail).not.toBeVisible();
    // A step with nothing behind it is not a button.
    expect(screen.queryByRole("button", { name: /Searching the web/ })).not.toBeInTheDocument();
  });

  it("puts the candidates in place of the steps once there are some", () => {
    const { container } = render(
      <DreamCloud build={build({ steps: [step("search", "Searched the web — 1 search")] })} />,
    );
    expect(screen.queryByRole("region", { name: "Steps so far" })).not.toBeInTheDocument();
    expect(bubbleStates(container).length).toBe(6);
  });

  it("shows every step at once when motion is reduced", () => {
    withReducedMotion(() => {
      const searching = build({ status: "searching", candidates: [], steps: [] });
      const { rerender } = render(<DreamCloud build={searching} />);
      rerender(
        <DreamCloud
          build={{ ...searching, steps: [step("a", "One"), step("b", "Two"), step("c", "Three")] }}
        />,
      );
      act(() => void vi.advanceTimersByTime(1));
      expect(stepTitles()).toEqual(["One", "Two", "Three"]);
    });
  });

  it("is titled by what the bot understood, and says what it heard", () => {
    const starting = build({
      status: "starting",
      candidates: [],
      label: "NewJeans Songs",
      title: "NewJeans Songs",
      topic: "NewJeans",
      heard: "new genes",
      steps: [step("request", "Understood “new genes” as NewJeans", "Songs by NewJeans.")],
    });
    render(<DreamCloud build={starting} />);
    expect(screen.getByRole("region", { name: "Dreaming up NewJeans Songs" })).toBeInTheDocument();
    expect(screen.getByText("Understood “new genes” as NewJeans…")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Heard “new genes” — understood as “NewJeans”. Creating NewJeans Songs.",
    );
  });

  it("names the build and floats the candidates being weighed", () => {
    const { container } = render(<DreamCloud build={build()} />);
    expect(screen.getByText("Dreaming up kpop playlist")).toBeInTheDocument();
    expect(bubbleStates(container)).toEqual(
      [1, 2, 3, 4, 5, 6].map((n) => `Song ${n}:floating`),
    );
    expect(screen.getByText("0 / 10")).toBeInTheDocument();
  });

  it("labels where the songs come from as soon as the bot says", () => {
    const { rerender } = render(<DreamCloud build={build()} />);
    expect(screen.queryByText("Web search")).not.toBeInTheDocument();
    expect(screen.queryByText("Play history")).not.toBeInTheDocument();

    rerender(<DreamCloud build={build({ basis: ["history"] })} />);
    expect(screen.getByText("Play history")).toBeInTheDocument();

    rerender(<DreamCloud build={build({ basis: ["history", "web"] })} />);
    expect(screen.getByText("Play history")).toBeInTheDocument();
    expect(screen.getByText("Web search")).toBeInTheDocument();

    // Songs reused from an earlier search are never presented as a new one.
    rerender(<DreamCloud build={build({ basis: ["pool"] })} />);
    expect(screen.getByText("Earlier web search")).toBeInTheDocument();
    expect(screen.queryByText("Web search")).not.toBeInTheDocument();
  });

  it("highlights the songs being looked up and says so", () => {
    const { container } = render(
      <DreamCloud build={build({ considering: [song(1), song(2)] })} />,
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
      <DreamCloud build={build({ picked: [pick(1), pick(2), pick(3)] })} />,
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
      <DreamCloud build={build({ skipped: 2 })} />,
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
      <DreamCloud build={build({ picked: [evil] })} />,
    );
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    expect(screen.getByText("1 / 10")).toBeInTheDocument();
    expect(container.querySelectorAll("img")).toHaveLength(0);
  });

  it("shows the search phase before any candidate exists", () => {
    const { container } = render(
      <DreamCloud build={build({ status: "searching", candidates: [] })} />,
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
    const { container } = render(<DreamCloud build={done} />);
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
    render(<DreamCloud build={done} />);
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
    const { rerender } = render(<DreamCloud build={build({ note })} />);
    expect(screen.queryByText(/Chosen from charts/)).not.toBeInTheDocument();
    rerender(<DreamCloud build={build({ status: "failed", note, error: "x" })} />);
    expect(screen.queryByText(/Chosen from charts/)).not.toBeInTheDocument();
  });

  it("reports a failure with the bot's own phrase", () => {
    render(
      <DreamCloud
        build={build({ status: "failed", error: "the daily AI search limit has been reached." })}
      />,
    );
    expect(
      screen.getByText("Couldn't finish: the daily AI search limit has been reached."),
    ).toBeInTheDocument();
    expect(screen.getByText("No playlist this time")).toBeInTheDocument();
  });

  it("keeps the announcement coarse: one status region that ignores per-song churn", () => {
    const { rerender } = render(<DreamCloud build={build()} />);
    const before = screen.getByRole("status").textContent;
    rerender(
      <DreamCloud
        build={build({ considering: [song(4)], picked: [pick(1), pick(2)], skipped: 1 })}
      />,
    );
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS * 3));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe(before);
  });

  it("shows every pick at once when the user prefers reduced motion", () => {
    withReducedMotion(() => {
      render(<DreamCloud build={build({ picked: [pick(1), pick(2), pick(3)] })} />);
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByText("3 / 10")).toBeInTheDocument();
    });
  });

  it("can be made larger or smaller while it works, but only closed once it is over", () => {
    const onExpand = vi.fn();
    const onMinimize = vi.fn();
    const onClose = vi.fn();
    const handlers = { onExpand, onMinimize, onClose };
    const { rerender } = render(<DreamCloud build={build()} {...handlers} />);
    const expand = screen.getByRole("button", { name: "Expand playlist progress" });
    expand.focus();
    expect(expand).toHaveFocus();
    fireEvent.click(expand);
    fireEvent.click(screen.getByRole("button", { name: "Minimize playlist progress" }));
    expect(onExpand).toHaveBeenCalledOnce();
    expect(onMinimize).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Close playlist progress" })).not.toBeInTheDocument();
    // The region is named by its visible title, which exists.
    expect(screen.getByRole("region", { name: "Dreaming up kpop playlist" })).toBeInTheDocument();

    rerender(<DreamCloud build={build({ status: "failed", error: "x" })} {...handlers} />);
    expect(screen.queryByRole("button", { name: "Minimize playlist progress" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close playlist progress" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("DreamPill", () => {
  it("is one button that says what is being made and how far along it is", () => {
    const onOpen = vi.fn();
    render(
      <DreamPill
        build={build({ title: "K-pop Hits", picked: [pick(1), pick(2)], requestedCount: 30 })}
        onOpen={onOpen}
        onDismiss={() => {}}
      />,
    );
    const open = screen.getByRole("button");
    expect(open).toHaveAccessibleName("Dreaming up K-pop Hits , 2 / 30 songs. Show playlist progress");
    // It replaced the button that was pressed, so it has the focus.
    expect(open).toHaveFocus();
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledOnce();
    // Phase changes are still announced while it is small.
    expect(screen.getByRole("status")).toHaveTextContent("Picking songs for K-pop Hits");
  });

  it("can only be dismissed once the build is over", () => {
    const onDismiss = vi.fn();
    const props = { onOpen: () => {}, onDismiss };
    const { rerender } = render(<DreamPill build={build()} {...props} />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    rerender(
      <DreamPill build={build({ status: "failed", error: "the song search failed." })} {...props} />,
    );
    expect(screen.getByText("Couldn’t dream up kpop playlist")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss playlist progress" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

describe("DreamExpanded", () => {
  const working = build({
    status: "picking",
    title: "NewJeans Songs",
    topic: "NewJeans",
    heard: "new genes",
    summary: "Songs by NewJeans.",
    queries: ["newjeans discography"],
    thinking: "Raw words of the model",
    steps: [
      step("request", "Understood “new genes” as NewJeans", "Songs by NewJeans."),
      step("pick", "Finding each song on YouTube", "2 of 10 found."),
    ],
    picked: [pick(1), pick(2)],
    considering: [song(3)],
    skipped: 1,
  });

  it("is a named dialog with the whole build in it", () => {
    render(<DreamExpanded open build={working} onCollapse={() => {}} onMinimize={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "Dreaming up NewJeans Songs" });
    expect(dialog).toHaveAccessibleDescription("Songs by NewJeans.");
    expect(screen.getByText("Heard “new genes” — understood as “NewJeans”")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "What it is doing" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Songs picked: 2 of 10" })).toBeInTheDocument();
    expect(stepTitles()).toEqual([
      "Understood “new genes” as NewJeans",
      "Finding each song on YouTube",
    ]);
    expect(screen.getByText("Web searches so far: “newjeans discography”")).toBeInTheDocument();
    expect(screen.getByText("Song 1")).toBeInTheDocument();
    expect(screen.getByText("Checking on YouTube now: Song 3")).toBeInTheDocument();
    expect(screen.getByText("1 had no acceptable match.")).toBeInTheDocument();
    // The raw words are there for whoever wants them, folded away.
    const raw = screen.getByText("Raw words of the model");
    expect(raw.closest("details")).not.toHaveAttribute("open");
    // Artwork is decoration beside the title.
    expect(dialog.querySelectorAll("img[alt='']")).toHaveLength(2);
  });

  it("closes back to the panel on Escape or its close button, and can be minimised", () => {
    const onCollapse = vi.fn();
    const onMinimize = vi.fn();
    render(<DreamExpanded open build={working} onCollapse={onCollapse} onMinimize={onMinimize} />);
    fireEvent.click(screen.getByRole("button", { name: "Close expanded view" }));
    expect(onCollapse).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCollapse).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Minimize playlist progress" }));
    expect(onMinimize).toHaveBeenCalledOnce();
  });

  it("offers no minimise once the build is over, and is not there when closed", () => {
    const done = { ...working, status: "done" as const, name: "NewJeans Songs" };
    const { rerender } = render(
      <DreamExpanded open build={done} onCollapse={() => {}} onMinimize={() => {}} />,
    );
    expect(screen.getByRole("dialog", { name: "Dreamed up NewJeans Songs" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Minimize playlist progress" })).not.toBeInTheDocument();
    rerender(<DreamExpanded open={false} build={done} onCollapse={() => {}} onMinimize={() => {}} />);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("AiPlaylistDream", () => {
  it("renders nothing when no build is in flight", () => {
    const { container } = render(<AiPlaylistDream serverId="1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("minimises to a pill while a build runs, and comes back from it", () => {
    live.build = build({ id: "b1", title: "K-pop Hits", picked: [pick(1), pick(2)] });
    const { rerender } = render(<AiPlaylistDream serverId="1" />);
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    act(() => vi.advanceTimersByTime(REVEAL_STEP_MS));
    fireEvent.click(screen.getByRole("button", { name: "Minimize playlist progress" }));
    // The card is gone; the build is still in sight, and cannot be dismissed.
    expect(screen.queryByRole("region", { name: /Dreaming up/ })).not.toBeInTheDocument();
    const pill = screen.getByRole("button", { name: /Dreaming up K-pop Hits/ });
    expect(screen.getAllByRole("button")).toHaveLength(1);

    // It follows the build while small.
    live.build = build({ id: "b1", title: "K-pop Hits", picked: [pick(1), pick(2), pick(3)] });
    rerender(<AiPlaylistDream serverId="1" />);
    expect(pill).toHaveTextContent("3 / 10");

    fireEvent.click(pill);
    expect(screen.getByRole("region", { name: "Dreaming up K-pop Hits" })).toBeInTheDocument();
    // Reopened, not replayed: the picks already made are all there, and the
    // focus is on the card instead of nowhere.
    expect(screen.getByText("3 / 10")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand playlist progress" })).toHaveFocus();
  });

  it("removes the pill when the build is over and its time is up", () => {
    live.build = build({ id: "b1" });
    const { rerender, container } = render(<AiPlaylistDream serverId="1" />);
    fireEvent.click(screen.getByRole("button", { name: "Minimize playlist progress" }));
    live.build = build({ id: "b1", status: "done", name: "kpop", picked: [pick(1)] });
    rerender(<AiPlaylistDream serverId="1" />);
    expect(screen.getByRole("button", { name: /Dreamed up kpop/ })).toBeInTheDocument();
    // The hook stops returning a finished build after its linger.
    live.build = null;
    rerender(<AiPlaylistDream serverId="1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("stays closed for a finished build that was closed, and returns for the next", () => {
    live.build = build({ id: "b1", status: "failed", error: "x" });
    const { rerender, container } = render(<AiPlaylistDream serverId="1" />);
    fireEvent.click(screen.getByRole("button", { name: "Close playlist progress" }));
    expect(container).toBeEmptyDOMElement();
    rerender(<AiPlaylistDream serverId="1" />);
    expect(container).toBeEmptyDOMElement();

    live.build = build({ id: "b2", label: "rock playlist" });
    rerender(<AiPlaylistDream serverId="1" />);
    expect(screen.getByText("Dreaming up rock playlist")).toBeInTheDocument();
  });

  it("a failed build's pill can be dismissed", () => {
    live.build = build({ id: "b1" });
    const { rerender, container } = render(<AiPlaylistDream serverId="1" />);
    fireEvent.click(screen.getByRole("button", { name: "Minimize playlist progress" }));
    live.build = build({ id: "b1", status: "failed", error: "the song search failed." });
    rerender(<AiPlaylistDream serverId="1" />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss playlist progress" }));
    expect(container).toBeEmptyDOMElement();
  });

  it("opens the large view over the card and returns to the card when it closes", async () => {
    live.build = build({ id: "b1", title: "K-pop Hits" });
    const { rerender } = render(<AiPlaylistDream serverId="1" />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(live.keep).toBe(false);
    const expand = screen.getByRole("button", { name: "Expand playlist progress" });
    expand.focus();
    fireEvent.click(expand);
    await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
    const dialog = screen.getByRole("dialog", { name: "Dreaming up K-pop Hits" });
    // The focus is inside the dialog, and the build is held while it is read.
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(live.keep).toBe(true);

    // It goes on following the build.
    live.build = build({ id: "b1", title: "K-pop Hits", picked: [pick(1)] });
    rerender(<AiPlaylistDream serverId="1" />);
    expect(screen.getByRole("heading", { name: "Songs picked: 1 of 10" })).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(live.keep).toBe(false);
    // Back on the card, with the focus on the button that opened it.
    expect(screen.getByRole("region", { name: "Dreaming up K-pop Hits" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand playlist progress" })).toHaveFocus();
  });

  it("minimising from the large view gives the pill", () => {
    live.build = build({ id: "b1" });
    render(<AiPlaylistDream serverId="1" />);
    fireEvent.click(screen.getByRole("button", { name: "Expand playlist progress" }));
    act(() => void vi.advanceTimersByTime(500));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      Array.from(dialog.querySelectorAll("button")).find(
        (b) => b.getAttribute("aria-label") === "Minimize playlist progress",
      )!,
    );
    act(() => void vi.advanceTimersByTime(1_000));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Dreaming up kpop playlist/ })).toHaveFocus();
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
