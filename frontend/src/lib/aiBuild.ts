import type { AiBuild, AiBuildStep, AiOrigin } from "../types";

// How long a finished build stays on screen, beyond the time its picks take
// to finish appearing one by one.
export const DONE_LINGER_MS = 8_000;
export const FAILED_LINGER_MS = 12_000;
// Extra time on screen when the finished bubble ends with the AI's note,
// which is a sentence or two to read rather than a tick to glance at.
export const NOTE_LINGER_MS = 9_000;
// A build that has said nothing for this long is not running any more — the
// bot restarted mid-build, say. Without this the indicator would sit there
// forever, since nothing is left to write "failed".
export const ACTIVE_STALE_MS = 3 * 60_000;
// One pick appears per this many ms, however fast the bot delivered them.
export const REVEAL_STEP_MS = 240;
// Candidates floating at once, and how many just-decided ones are kept in the
// DOM to play their pop.
export const FIELD_SIZE = 6;
export const POPPING = 3;

// What each origin is called everywhere it is shown — the live cloud, the
// playlist row and the build record — so the three never disagree.
export const ORIGIN_LABEL: Record<AiOrigin, string> = {
  web: "Web search",
  pool: "Earlier web search",
  history: "Play history",
  catalog: "Song catalog",
};

const ORIGIN_PHRASE: Record<AiOrigin, string> = {
  web: "a new web search",
  pool: "an earlier web search",
  history: "your play history",
  catalog: "the song catalog",
};

/**
 * Where a build's songs came from, from the `basis` the bot recorded. For a
 * playlist saved before `basis` existed, only what its source guarantees is
 * claimed: a history playlist came from history; nothing is asserted about
 * whether a topic playlist searched the web or reused earlier results.
 */
export function origins(basis: unknown, source?: string): AiOrigin[] {
  if (Array.isArray(basis)) {
    return basis.filter(
      (b): b is AiOrigin => typeof b === "string" && Object.hasOwn(ORIGIN_LABEL, b),
    );
  }
  return source === "history_top" || source === "history_recent" ? ["history"] : [];
}

function originPhrase(basis: AiOrigin[]): string {
  const parts = basis.map((b) => ORIGIN_PHRASE[b]);
  return parts.length ? ` from ${parts.join(" and ")}` : "";
}

/** "8.4 s", or "1 min 12 s" from a minute up. */
export function tookText(seconds: number): string {
  if (seconds < 59.95) return `${Number(seconds.toFixed(1))} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

export const isFinished = (b: AiBuild) => b.status === "done" || b.status === "failed";

// A new step appears no sooner than this after the one before it, however
// fast the bot reported them: each is a line to read, not a flicker.
export const STEP_REVEAL_MS = 1_400;
const STEPS_SHOWN_MAX = 24;

/** The build's steps, oldest first — only well-formed ones the bot wrote. */
export function buildSteps(build: AiBuild): AiBuildStep[] {
  if (!Array.isArray(build.steps)) return [];
  const steps: AiBuildStep[] = [];
  for (const raw of build.steps as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const { key, title, detail } = raw as Record<string, unknown>;
    if (typeof title !== "string" || !title.trim()) continue;
    steps.push({
      key: typeof key === "string" && key ? key : `step-${steps.length}`,
      title: title.trim(),
      detail: typeof detail === "string" ? detail.trim() : "",
    });
  }
  return steps.slice(-STEPS_SHOWN_MAX);
}

/** What the playlist is called while it is made: its title once the bot
 *  has read the request, the spoken label before that. */
export function buildTitle(build: AiBuild): string {
  const title = typeof build.title === "string" ? build.title.trim() : "";
  return title || build.label || "a playlist";
}

/** "Heard X — understood as Y", when the bot corrected a misheard name. */
export function heardLine(build: AiBuild): string {
  const heard = typeof build.heard === "string" ? build.heard.trim() : "";
  return heard && build.topic && heard !== build.topic
    ? `Heard “${heard}” — understood as “${build.topic}”`
    : "";
}

/** The model's words so far, or "" — nothing else is ever shown as them. */
export function thoughtText(build: AiBuild): string {
  return typeof build.thinking === "string" ? build.thinking.trim() : "";
}

/** The newest web search the model has finished, or "". */
export function latestQuery(build: AiBuild): string {
  const queries = Array.isArray(build.queries) ? build.queries : [];
  const last = queries[queries.length - 1];
  return typeof last === "string" ? last : "";
}

export function updatedAtMs(build: AiBuild): number | null {
  const ts = build.updatedAt;
  if (ts && typeof ts === "object" && "toMillis" in ts) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  // A server timestamp the client has not heard back about yet.
  return null;
}

/** Until when (epoch ms) a build last seen at `seenAt` should stay visible. */
export function visibleUntil(build: AiBuild, seenAt: number): number {
  if (build.status === "failed") return seenAt + FAILED_LINGER_MS;
  if (build.status === "done") {
    return (
      seenAt +
      (build.picked?.length ?? 0) * REVEAL_STEP_MS +
      DONE_LINGER_MS +
      (build.note ? NOTE_LINGER_MS : 0)
    );
  }
  return seenAt + ACTIVE_STALE_MS;
}

/**
 * The line read out to screen readers. Deliberately coarse: it changes when
 * the build moves to a new phase, never per song, so a 30-song build is a
 * handful of announcements rather than thirty.
 */
export function phaseSentence(build: AiBuild): string {
  // A title is a name ("K-pop Hits"); a label is a description ("kpop
  // playlist") and reads with an article.
  const titled = typeof build.title === "string" && build.title.trim();
  const what = titled ? buildTitle(build) : `the ${build.label || "playlist"}`;
  switch (build.status) {
    case "searching":
      return build.topic
        ? `Searching the web for ${build.topic}.`
        : "Searching the web for songs.";
    case "picking":
      if (build.source === "history_top") return "Collecting your most played songs.";
      if (build.source === "history_recent") return "Collecting your recently played songs.";
      return `Picking songs for ${what}${originPhrase(origins(build.basis))}.`;
    case "done": {
      const n = build.picked?.length ?? 0;
      const where = build.queued ? "added to the queue" : "saved";
      const songs = build.shortfall ? `${n} of ${build.requestedCount} songs` : `${n} songs`;
      const short = build.shortfall ? ` It came out short. ${build.shortfall}` : "";
      return `Playlist ${build.name || what} is ready: ${songs}, ${where}.${short}`;
    }
    case "failed":
      return `Could not create ${what}: ${build.error || "something went wrong."}`;
    default: {
      const heard = heardLine(build);
      return heard ? `${heard}. Creating ${what}.` : `Creating ${what}.`;
    }
  }
}

/** The visible status line: the phase, plus what is being looked up now. */
export function statusLine(build: AiBuild, revealed: number): string {
  switch (build.status) {
    case "searching": {
      // Once the model has run a search, say which — it is the truer line.
      const query = latestQuery(build);
      if (query) return `Reading results for “${query}”…`;
      return build.topic ? `Searching the web for “${build.topic}”…` : "Searching the web…";
    }
    case "picking": {
      const now = build.considering?.[0];
      if (now?.title) return `Checking “${now.title}” on YouTube…`;
      if (build.source === "history_top") return "Collecting your most played…";
      if (build.source === "history_recent") return "Collecting your recently played…";
      return "Choosing songs…";
    }
    case "done":
      // Still dealing the picks out: say so rather than announcing the end
      // while songs are visibly arriving.
      if (revealed < (build.picked?.length ?? 0)) return "Adding songs…";
      return build.queued
        ? `Saved as “${build.name}” — added to the queue`
        : `Saved as “${build.name}”`;
    case "failed":
      return `Couldn't finish: ${build.error || "something went wrong."}`;
    default: {
      // Before anything is searched for, the only thing happening is the
      // newest step: reading the request, checking the catalog.
      // A step titled by a whole sentence is a description of the playlist,
      // not something being done: it is not a status.
      const steps = buildSteps(build);
      const doing = steps.length ? steps[steps.length - 1].title : "";
      return doing && !/[.。!?]$/.test(doing) ? `${doing}…` : "Getting started…";
    }
  }
}

export interface FieldBubble {
  key: string;
  title: string;
  artist: string;
  slot: number;
  state: "floating" | "considering" | "popped";
}

/**
 * Which candidates float in the cloud right now.
 *
 * `candidates` arrives in the order the bot considers them, so the first
 * `decided` of them (picked or skipped so far) have had their turn. Those
 * leave; the next few float; the ones the bot says it is looking up at this
 * moment are marked. A candidate keeps its slot for as long as it is shown,
 * so bubbles do not jump about as the window slides.
 */
export function fieldBubbles(build: AiBuild, decided: number): FieldBubble[] {
  const candidates = build.candidates ?? [];
  const done = Math.max(0, Math.min(decided, candidates.length));
  const considering = new Set(
    (build.considering ?? []).map((c) => `${c.title}\u0000${c.artist}`),
  );
  const out: FieldBubble[] = [];
  for (let i = Math.max(0, done - POPPING); i < Math.min(candidates.length, done + FIELD_SIZE); i++) {
    const c = candidates[i];
    const id = `${c.title}\u0000${c.artist}`;
    out.push({
      key: `${i}:${id}`,
      title: c.title,
      artist: c.artist,
      slot: i % FIELD_SIZE,
      state: i < done ? "popped" : considering.has(id) ? "considering" : "floating",
    });
  }
  return out;
}
