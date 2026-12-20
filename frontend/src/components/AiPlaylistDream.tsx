import { useEffect, useId, useState, type CSSProperties } from "react";
import { AlertTriangle, Check, Music, Sparkles, X } from "lucide-react";
import { useAiBuild } from "../hooks/useAiBuild";
import { safeArtworkUrl } from "../lib/artwork";
import {
  REVEAL_STEP_MS,
  TYPE_TICK_MS,
  TYPE_TICKS,
  fieldBubbles,
  isFinished,
  origins,
  phaseSentence,
  statusLine,
  thoughtText,
  typedSoFar,
} from "../lib/aiBuild";
import { OriginBadges } from "./AiOrigin";
import type { AiBuild } from "../types";

// Where the floating candidates sit, and how each one drifts. Six fixed
// slots in two loose columns: enough to read as a cloud of thoughts, few
// enough that every title stays legible. Negative delays start each drift
// mid-cycle so they never move in step.
const SLOTS: { left: string; top: string; dx: string; dy: string; dur: string; delay: string }[] = [
  { left: "1%", top: "0%", dx: "7px", dy: "-6px", dur: "6.5s", delay: "0s" },
  { left: "51%", top: "11%", dx: "-6px", dy: "8px", dur: "7.4s", delay: "-1.2s" },
  { left: "7%", top: "35%", dx: "8px", dy: "6px", dur: "5.8s", delay: "-2.5s" },
  { left: "52%", top: "46%", dx: "-8px", dy: "-7px", dur: "6.9s", delay: "-0.6s" },
  { left: "0%", top: "69%", dx: "6px", dy: "-8px", dur: "7.8s", delay: "-3.1s" },
  { left: "47%", top: "79%", dx: "-7px", dy: "6px", dur: "6.2s", delay: "-1.9s" },
];

const SHOWN_PICKS = 7;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * How many of `total` picks are on screen. The bot may deliver several at
 * once (a batch of lookups, or a whole playlist straight from the topic
 * pool); they are still dealt out one at a time so each can be seen landing.
 * With reduced motion they all appear at once.
 */
function useRevealed(total: number): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (count >= total) return;
    const instant = prefersReducedMotion();
    const timer = setTimeout(
      () => setCount((c) => (instant ? total : Math.min(total, c + 1))),
      instant ? 0 : REVEAL_STEP_MS,
    );
    return () => clearTimeout(timer);
  }, [count, total]);
  return Math.min(count, total);
}

/**
 * `target`, revealed a few characters at a time. The bot hands the model's
 * words on about once a second; typing each batch out is what makes it read
 * as writing rather than as a block that jumps. However much arrives, it is
 * on screen within TYPE_TICKS steps. With reduced motion it appears at once.
 */
function useTyped(target: string): string {
  const [typed, setTyped] = useState("");
  useEffect(() => {
    if (typed === target) return;
    const shown = typedSoFar(typed, target);
    const instant = prefersReducedMotion();
    const step = Math.max(1, Math.ceil((target.length - shown) / TYPE_TICKS));
    const timer = setTimeout(
      () => setTyped(instant ? target : target.slice(0, shown + step)),
      instant ? 0 : TYPE_TICK_MS,
    );
    return () => clearTimeout(timer);
  }, [typed, target]);
  return typed;
}

/**
 * What the model is writing while it searches: its own words, newest at the
 * bottom, older lines sliding up and out. Real text — it can be read with a
 * screen reader — but deliberately NOT a live region: it changes every
 * moment, and the build's phases are already announced once each.
 */
function ThoughtStream({ topic, text }: { topic: string; text: string }) {
  const typed = useTyped(text);
  return (
    <div className="absolute inset-0 flex flex-col gap-2">
      {topic && (
        <p
          aria-hidden="true"
          className="max-w-[80%] shrink-0 self-center truncate rounded-full border border-primary/40 bg-primary/20 px-3 py-1 font-heading text-xs"
        >
          {topic}
        </p>
      )}
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-2xl border border-primary/30 bg-primary/10">
        <p className="absolute inset-x-3 bottom-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground">
          <span className="sr-only">What the AI is writing: </span>
          {typed}
          <span aria-hidden="true" className="dream-caret" />
        </p>
        {/* Older lines fade as they leave the top. Decoration only. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-7 rounded-t-2xl bg-gradient-to-b from-card to-transparent"
        />
      </div>
    </div>
  );
}

interface CloudProps {
  build: AiBuild;
  onHide: () => void;
}

/**
 * One build, drawn as a thought cloud. Everything in it is what the bot
 * reported: the songs floating are the candidates it is weighing, the glowing
 * ones are being looked up on YouTube right now, and each thumbnail in the
 * bottom row is a track it accepted.
 */
export function DreamCloud({ build, onHide }: CloudProps) {
  const titleId = useId();
  const picked = build.picked ?? [];
  const revealed = useRevealed(picked.length);
  const finished = isFinished(build);
  const settled = finished && revealed >= picked.length;

  const bubbles = settled ? [] : fieldBubbles(build, revealed + (build.skipped ?? 0));
  const shown = picked.slice(0, revealed);
  const latest = shown[shown.length - 1];
  const target = Math.max(build.requestedCount || 0, picked.length, 1);
  const waiting = bubbles.length === 0 && !settled;
  // Before there are candidates to float there is only the model at work:
  // show what it is writing, when the bot has passed any of it on.
  const thought = waiting ? thoughtText(build) : "";

  return (
    <section
      aria-labelledby={titleId}
      className="pointer-events-none fixed bottom-4 right-4 z-40 w-[min(21rem,calc(100vw-2rem))]"
    >
      <div className="dream-rise pointer-events-auto relative overflow-hidden rounded-[1.75rem] border border-primary/35 bg-card/95 p-4 shadow-[0_0_44px_rgba(108,99,255,0.28)] backdrop-blur">
        {/* Soft glows: decoration only. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -left-10 -top-12 h-36 w-36 rounded-full bg-primary/25 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-12 -right-8 h-32 w-32 rounded-full bg-accent/15 blur-3xl"
        />

        <div className="relative flex items-start gap-2">
          <Sparkles aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <p id={titleId} className="truncate font-heading text-sm font-semibold">
              {build.status === "done"
                ? "Dreamed up"
                : build.status === "failed"
                  ? "Couldn’t dream up"
                  : "Dreaming up"}{" "}
              {build.label || "a playlist"}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {statusLine(build, revealed)}
            </p>
          </div>
          <button
            type="button"
            onClick={onHide}
            aria-label="Hide playlist progress"
            className="-mr-2 -mt-2 flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        {/* Where the songs are coming from — a web search, an earlier one,
            the play history — labelled the moment the bot reports it. */}
        <OriginBadges origins={origins(build.basis)} className="relative mt-2" />

        {/* Announced on phase changes only — see phaseSentence. */}
        <p role="status" className="sr-only">
          {phaseSentence(build)}
        </p>

        {/* The thought field. Pure illustration of the list the status line
            and the counter already describe, so it is hidden from assistive
            technology rather than read out bubble by bubble. */}
        <div aria-hidden={settled || thought ? undefined : true} className="relative mt-3 h-44">
          {bubbles.map((b) => {
            const slot = SLOTS[b.slot];
            return (
              <div
                key={b.key}
                className="dream-drift absolute max-w-[48%]"
                style={
                  {
                    left: slot.left,
                    top: slot.top,
                    "--dream-dx": slot.dx,
                    "--dream-dy": slot.dy,
                    "--dream-dur": slot.dur,
                    "--dream-delay": slot.delay,
                  } as CSSProperties
                }
              >
                <div
                  data-state={b.state}
                  className={
                    b.state === "popped"
                      ? "dream-pop rounded-2xl border border-primary/30 bg-primary/15 px-2.5 py-1"
                      : b.state === "considering"
                        ? "dream-think rounded-2xl border border-accent bg-accent/15 px-2.5 py-1"
                        : "dream-in rounded-2xl border border-primary/30 bg-primary/15 px-2.5 py-1"
                  }
                >
                  <p className="truncate text-xs font-medium text-foreground">{b.title}</p>
                  {b.artist && (
                    <p className="truncate text-[10px] leading-tight text-muted-foreground">
                      {b.artist}
                    </p>
                  )}
                </div>
              </div>
            );
          })}

          {thought && <ThoughtStream topic={build.topic} text={thought} />}

          {waiting && !thought && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
              {build.topic && (
                <div className="dream-bob max-w-[80%] truncate rounded-full border border-primary/40 bg-primary/20 px-4 py-2 font-heading text-sm">
                  {build.topic}
                </div>
              )}
              <div className="flex gap-1.5">
                {[0, 1, 2].map((i) => (
                  <span
                    key={i}
                    className="dream-bob h-2 w-2 rounded-full bg-accent"
                    style={{ "--dream-delay": `${i * 0.25}s` } as CSSProperties}
                  />
                ))}
              </div>
            </div>
          )}

          {settled && (
            <div className="dream-in absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
              {build.status === "failed" ? (
                <AlertTriangle className="h-8 w-8 text-chart-3" />
              ) : (
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent text-accent-foreground">
                  <Check className="h-6 w-6" />
                </span>
              )}
              <p className="max-w-[90%] truncate font-heading text-base">
                {build.status === "failed" ? "No playlist this time" : build.name}
              </p>
              {/* The bubble's last word: the AI's own summary of how it
                  chose. Real text, so it is read out with the rest. */}
              {build.status === "done" && build.note && (
                <p className="line-clamp-4 max-w-[92%] text-xs italic text-muted-foreground">
                  “{build.note}”
                </p>
              )}
            </div>
          )}
        </div>

        {/* The playlist taking shape: newest pick on the right. */}
        <div className="relative mt-2 flex h-9 items-center gap-2">
          <div className="flex -space-x-2">
            {shown.slice(-SHOWN_PICKS).map((p, i) => {
              const index = Math.max(0, shown.length - SHOWN_PICKS) + i;
              const artwork = safeArtworkUrl(p.thumbnail);
              return artwork ? (
                <img
                  key={index}
                  src={artwork}
                  alt=""
                  className="dream-land h-8 w-8 rounded-full border-2 border-card object-cover"
                />
              ) : (
                <span
                  key={index}
                  aria-hidden="true"
                  className="dream-land flex h-8 w-8 items-center justify-center rounded-full border-2 border-card bg-muted"
                >
                  <Music className="h-3.5 w-3.5 text-muted-foreground" />
                </span>
              );
            })}
          </div>
          {latest && (
            <p key={shown.length} className="dream-land min-w-0 flex-1 truncate text-xs">
              <span aria-hidden="true" className="text-accent">+ </span>
              {latest.title}
            </p>
          )}
          <p className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
            <span className="sr-only">Songs picked: </span>
            {revealed} / {target}
          </p>
        </div>
        <div aria-hidden="true" className="relative mt-2 h-1 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-300"
            style={{ width: `${Math.min(100, (revealed / target) * 100)}%` }}
          />
        </div>
      </div>

      {/* The trail of a thought bubble, leading down to whoever is dreaming. */}
      <div aria-hidden="true" className="mt-1.5 flex items-end justify-end gap-1.5 pr-5">
        <span className="dream-bob h-4 w-4 rounded-full border border-primary/60 bg-card shadow-[0_0_12px_rgba(108,99,255,0.35)]" />
        <span
          className="dream-bob h-2.5 w-2.5 rounded-full border border-primary/60 bg-card shadow-[0_0_8px_rgba(108,99,255,0.35)]"
          style={{ "--dream-delay": "0.4s" } as CSSProperties}
        />
      </div>
    </section>
  );
}

/**
 * Floating indicator for the AI playlist being built for this server — shown
 * from the moment someone asks for one on the voice key until shortly after
 * it is saved. It never takes focus and can be hidden; hiding it does not
 * stop the build, and the next build shows it again.
 */
export function AiPlaylistDream({ serverId }: { serverId: string }) {
  const build = useAiBuild(serverId);
  const [hiddenId, setHiddenId] = useState<string | null>(null);
  if (!build || build.id === hiddenId) return null;
  // Keyed by build: a new build starts its reveal from zero.
  return <DreamCloud key={build.id} build={build} onHide={() => setHiddenId(build.id)} />;
}
