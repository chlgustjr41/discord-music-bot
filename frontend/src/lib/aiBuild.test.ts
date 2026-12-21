import { describe, expect, it } from "vitest";
import {
  ACTIVE_STALE_MS,
  DONE_LINGER_MS,
  FAILED_LINGER_MS,
  FIELD_SIZE,
  ORIGIN_LABEL,
  REVEAL_STEP_MS,
  buildSteps,
  buildTitle,
  fieldBubbles,
  heardLine,
  latestQuery,
  origins,
  thoughtText,
  phaseSentence,
  statusLine,
  updatedAtMs,
  visibleUntil,
} from "./aiBuild";
import type { AiBuild, AiBuildStep } from "../types";

const song = (n: number) => ({ title: `Song ${n}`, artist: `Artist ${n}` });

function build(over: Partial<AiBuild> = {}): AiBuild {
  return {
    id: "1",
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

describe("fieldBubbles", () => {
  it("floats the first few candidates before anything is decided", () => {
    const bubbles = fieldBubbles(build(), 0);
    expect(bubbles.map((b) => b.title)).toEqual(
      Array.from({ length: FIELD_SIZE }, (_, i) => `Song ${i + 1}`),
    );
    expect(new Set(bubbles.map((b) => b.state))).toEqual(new Set(["floating"]));
    expect(new Set(bubbles.map((b) => b.slot)).size).toBe(FIELD_SIZE);
  });

  it("marks exactly the songs the bot says it is looking up", () => {
    const bubbles = fieldBubbles(build({ considering: [song(2), song(3)] }), 0);
    expect(bubbles.filter((b) => b.state === "considering").map((b) => b.title)).toEqual([
      "Song 2",
      "Song 3",
    ]);
  });

  it("pops decided candidates and slides the next ones in, keeping slots", () => {
    const before = fieldBubbles(build(), 0);
    const after = fieldBubbles(build(), 4);
    // Songs 1-4 have had their turn; the last three of them are still in the
    // DOM to play their pop, and six undecided ones float.
    expect(after.filter((b) => b.state === "popped").map((b) => b.title)).toEqual([
      "Song 2",
      "Song 3",
      "Song 4",
    ]);
    expect(after.filter((b) => b.state === "floating").map((b) => b.title)).toEqual(
      [5, 6, 7, 8, 9, 10].map((n) => `Song ${n}`),
    );
    // A bubble that is on screen in both frames has not moved.
    for (const b of after) {
      const was = before.find((x) => x.key === b.key);
      if (was) expect(b.slot).toBe(was.slot);
    }
  });

  it("empties once every listed candidate is decided, and survives bad input", () => {
    const all = fieldBubbles(build(), 24);
    expect(all.every((b) => b.state === "popped")).toBe(true);
    expect(fieldBubbles(build(), 999).length).toBe(all.length);
    expect(fieldBubbles(build({ candidates: [] }), 3)).toEqual([]);
    expect(fieldBubbles({ ...build(), candidates: undefined } as unknown as AiBuild, 0)).toEqual(
      [],
    );
  });
});

describe("visibleUntil", () => {
  const picked = Array.from({ length: 10 }, (_, i) => ({ ...song(i), thumbnail: "" }));

  it("gives a finished build time to deal out its picks, then a pause", () => {
    expect(visibleUntil(build({ status: "done", picked }), 1000)).toBe(
      1000 + 10 * REVEAL_STEP_MS + DONE_LINGER_MS,
    );
    expect(visibleUntil(build({ status: "failed" }), 1000)).toBe(1000 + FAILED_LINGER_MS);
  });

  it("stops showing a build that went quiet without finishing", () => {
    expect(visibleUntil(build({ status: "picking" }), 1000)).toBe(1000 + ACTIVE_STALE_MS);
    expect(visibleUntil(build({ status: "searching" }), 1000)).toBe(1000 + ACTIVE_STALE_MS);
  });
});

describe("text", () => {
  it("reads a Firestore timestamp, and a pending one as unknown", () => {
    expect(updatedAtMs(build({ updatedAt: { toMillis: () => 42 } }))).toBe(42);
    expect(updatedAtMs(build({ updatedAt: null }))).toBeNull();
  });

  it("announces phases, not individual songs", () => {
    // Same sentence however many songs have been picked or are being checked.
    const quiet = phaseSentence(build());
    const busy = phaseSentence(
      build({ considering: [song(1)], picked: [{ ...song(2), thumbnail: "" }] }),
    );
    expect(busy).toBe(quiet);
    expect(phaseSentence(build({ status: "searching" }))).toBe("Searching the web for kpop.");
    expect(phaseSentence(build({ status: "done", name: "kpop", queued: true }))).toMatch(
      /Playlist kpop is ready: 0 songs, added to the queue\./,
    );
    expect(
      phaseSentence(build({ status: "failed", error: "the song search failed. Try again." })),
    ).toBe("Could not create the kpop playlist: the song search failed. Try again.");
  });

  it("says where the songs come from, and claims nothing it was not told", () => {
    expect(phaseSentence(build({ basis: ["web"] }))).toBe(
      "Picking songs for the kpop playlist from a new web search.",
    );
    expect(phaseSentence(build({ basis: ["pool"] }))).toBe(
      "Picking songs for the kpop playlist from an earlier web search.",
    );
    expect(phaseSentence(build({ basis: ["history", "web"] }))).toBe(
      "Picking songs for the kpop playlist from your play history and a new web search.",
    );
    expect(origins(["web", "nonsense", 3, "history"])).toEqual(["web", "history"]);
    // A playlist saved before the record existed.
    expect(origins(undefined, "history_top")).toEqual(["history"]);
    expect(origins(undefined, "web")).toEqual([]);
    expect(ORIGIN_LABEL.pool).toBe("Earlier web search");
    expect(origins(["catalog", "web", "toString"])).toEqual(["catalog", "web"]);
    expect(ORIGIN_LABEL.catalog).toBe("Song catalog");
  });

  it("shows what is being checked right now, and does not finish early", () => {
    expect(statusLine(build({ considering: [song(7)] }), 0)).toBe("Checking “Song 7” on YouTube…");
    expect(statusLine(build({ source: "history_top", candidates: [] }), 0)).toBe(
      "Collecting your most played…",
    );
    const done = build({
      status: "done",
      name: "kpop",
      queued: true,
      picked: [{ ...song(1), thumbnail: "" }, { ...song(2), thumbnail: "" }],
    });
    expect(statusLine(done, 1)).toBe("Adding songs…");
    expect(statusLine(done, 2)).toBe("Saved as “kpop” — added to the queue");
  });
});

describe("the model's words while it searches", () => {
  it("names the newest finished search in the status line", () => {
    const searching = build({ status: "searching", candidates: [] });
    expect(statusLine(searching, 0)).toBe("Searching the web for “kpop”…");
    expect(
      statusLine({ ...searching, queries: ["kpop 2026", "melon chart 2026"] }, 0),
    ).toBe("Reading results for “melon chart 2026”…");
    expect(latestQuery({ ...searching, queries: "x" as unknown as string[] })).toBe("");
  });

  it("is only ever a string the bot wrote", () => {
    expect(thoughtText(build())).toBe("");
    expect(thoughtText(build({ thinking: "  Looking at charts\n" }))).toBe("Looking at charts");
    expect(thoughtText(build({ thinking: 5 as unknown as string }))).toBe("");
  });

  it("reads the steps the bot wrote and nothing else", () => {
    expect(buildSteps(build())).toEqual([]);
    expect(buildSteps(build({ steps: "x" as unknown as AiBuildStep[] }))).toEqual([]);
    const steps = [
      { key: "request", title: " Popular K-pop songs. ", detail: " Heard: “kpop” " },
      null,
      { key: "", title: "Searching the web" },
      { key: "x", title: "   ", detail: "no title" },
      { key: "y", title: 5 },
    ] as unknown as AiBuildStep[];
    expect(buildSteps(build({ steps }))).toEqual([
      { key: "request", title: "Popular K-pop songs.", detail: "Heard: “kpop”" },
      { key: "step-1", title: "Searching the web", detail: "" },
    ]);
    const many = Array.from({ length: 40 }, (_, i) => ({ key: `k${i}`, title: `T${i}`, detail: "" }));
    const kept = buildSteps(build({ steps: many }));
    expect(kept).toHaveLength(24);
    expect(kept[23].title).toBe("T39");
  });

  it("is titled by the bot's reading once there is one", () => {
    expect(buildTitle(build())).toBe("kpop playlist");
    expect(buildTitle(build({ title: " K-pop Hits " }))).toBe("K-pop Hits");
    expect(buildTitle(build({ title: 5 as unknown as string, label: "" }))).toBe("a playlist");
  });

  it("says what was heard only when it was corrected", () => {
    expect(heardLine(build())).toBe("");
    expect(heardLine(build({ heard: "kpop" }))).toBe("");
    expect(heardLine(build({ heard: "new genes", topic: "NewJeans" }))).toBe(
      "Heard “new genes” — understood as “NewJeans”",
    );
  });

  it("names the newest step while nothing is searched for yet", () => {
    const starting = build({ status: "starting" });
    expect(statusLine(starting, 0)).toBe("Getting started…");
    expect(
      statusLine({ ...starting, steps: [{ key: "a", title: "Understanding the request", detail: "" }] }, 0),
    ).toBe("Understanding the request…");
    // A sentence about the playlist is not something being done.
    expect(
      statusLine({ ...starting, steps: [{ key: "request", title: "Popular K-pop songs.", detail: "" }] }, 0),
    ).toBe("Getting started…");
  });
});
