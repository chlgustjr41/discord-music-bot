import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  LoaderCircle,
  Maximize2,
  Minus,
  Music,
  Sparkles,
  X,
} from "lucide-react";
import { useAiBuild } from "../hooks/useAiBuild";
import { safeArtworkUrl } from "../lib/artwork";
import {
  REVEAL_STEP_MS,
  STEP_REVEAL_MS,
  buildSteps,
  buildTitle,
  fieldBubbles,
  heardLine,
  isFinished,
  origins,
  phaseSentence,
  statusLine,
  thoughtText,
} from "../lib/aiBuild";
import { OriginBadges } from "./AiOrigin";
import { VoicePrompt } from "./VoicePrompt";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { AiBuild, AiBuildStep } from "../types";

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
 * With reduced motion they all appear at once — and so they do when the
 * panel is reopened (`replay` false): what was already seen is not dealt
 * out a second time.
 */
function useRevealed(total: number, replay = true): number {
  const [count, setCount] = useState(replay ? 0 : total);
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
 * How many of `total` steps are on screen. Whatever is there when the panel
 * opens is shown at once; after that a new step appears no sooner than
 * STEP_REVEAL_MS after the one before, so that each can be read before the
 * next arrives. Once the build is over (`jump`) nothing is held back.
 */
function usePaced(total: number, jump: boolean): number {
  const [count, setCount] = useState(total);
  useEffect(() => {
    if (count >= total) return;
    const now = jump || prefersReducedMotion();
    // The first step has nothing before it to be read: no wait.
    const timer = setTimeout(
      () => setCount((c) => (now ? total : Math.min(total, c + 1))),
      now || count === 0 ? 0 : STEP_REVEAL_MS,
    );
    return () => clearTimeout(timer);
  }, [count, total, jump]);
  return Math.min(count, total);
}

/** The one sign for "this is being worked on", wherever the build shows it.
 *  Decoration: the words beside it carry the meaning. */
function Working({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <LoaderCircle
      aria-hidden="true"
      data-working=""
      className={`dream-spin shrink-0 text-accent ${className}`}
    />
  );
}

/**
 * The build as a list a person can follow: one line per point, the one
 * happening now with a turning spinner, the ones before it ticked, and — if
 * the build failed — the one it stopped at marked as such. A step that has more
 * behind it — the model's own words for that point — opens on request
 * ("Show more"); the whole row is the button, so it is easy to hit.
 *
 * Real text in a real list, but deliberately NOT a live region: the build's
 * phases are already announced once each (see phaseSentence).
 */
function StepList({
  steps,
  running,
  failed = false,
  large = false,
}: {
  steps: AiBuildStep[];
  running: boolean;
  failed?: boolean;
  large?: boolean;
}) {
  const baseId = useId();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <ol className="space-y-1">
      {steps.map((step, i) => {
        const last = i === steps.length - 1;
        const current = running && last;
        const stopped = failed && last;
        const shown = open.has(step.key);
        const detailId = `${baseId}-${i}`;
        const marker = current ? (
          <Working className="mt-1 h-4 w-4" />
        ) : stopped ? (
          <AlertTriangle aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-chart-3" />
        ) : (
          <Check aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-accent" />
        );
        const title = (
          <span className={current ? "block font-medium text-foreground" : "block text-foreground/80"}>
            {step.title}
            {current && <span className="sr-only"> (in progress)</span>}
            {stopped && <span className="sr-only"> (stopped here)</span>}
          </span>
        );
        return (
          <li
            key={step.key}
            aria-current={current ? "step" : undefined}
            className={large ? "dream-in text-sm" : "dream-in text-[13px] leading-snug"}
          >
            {step.detail ? (
              <>
                <button
                  type="button"
                  aria-expanded={shown}
                  aria-controls={detailId}
                  onClick={() => toggle(step.key)}
                  className="flex min-h-11 w-full items-start gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {marker}
                  <span className="min-w-0 flex-1">
                    {title}
                    <span className="mt-0.5 flex items-center gap-0.5 text-xs text-muted-foreground underline underline-offset-2">
                      {shown ? "Show less" : "Show more"}
                      <ChevronDown
                        aria-hidden="true"
                        className={`h-3 w-3 transition-transform ${shown ? "rotate-180" : ""}`}
                      />
                    </span>
                  </span>
                </button>
                <p
                  id={detailId}
                  hidden={!shown}
                  className="mb-1 ml-7 whitespace-pre-wrap break-words rounded-lg border border-primary/20 bg-primary/5 px-2 py-1.5 text-xs leading-relaxed text-muted-foreground"
                >
                  {step.detail}
                </p>
              </>
            ) : (
              <div className="flex min-h-7 items-start gap-2 px-1.5 py-1">
                {marker}
                <span className="min-w-0 flex-1">{title}</span>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

const verb = (build: AiBuild) =>
  build.status === "done"
    ? "Dreamed up"
    : build.status === "failed"
      ? "Couldn’t dream up"
      : "Dreaming up";

// Scrollbars that belong to the dark panel instead of the browser's default.
const quietScroll = "[scrollbar-color:var(--color-border)_transparent] [scrollbar-width:thin]";

const iconButton =
  "flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

interface CloudProps {
  build: AiBuild;
  // Open the large view; shrink to the pill (while the build runs); close
  // for good (once it is over).
  onExpand?: () => void;
  onMinimize?: () => void;
  onClose?: () => void;
  // False when the panel is being reopened from the pill: picks already
  // seen are shown, not dealt out again, and — the pill that had the focus
  // being gone — the focus moves here.
  replay?: boolean;
  // The expand button, for the large view to return the focus to.
  expandRef?: RefObject<HTMLButtonElement | null>;
}

/**
 * One build, drawn as a thought cloud. Everything in it is what the bot
 * reported: the songs floating are the candidates it is weighing, the glowing
 * ones are being looked up on YouTube right now, and each thumbnail in the
 * bottom row is a track it accepted.
 */
export function DreamCloud({
  build,
  onExpand = () => {},
  onMinimize = () => {},
  onClose = () => {},
  replay = true,
  expandRef,
}: CloudProps) {
  const titleId = useId();
  const stepsRef = useRef<HTMLDivElement>(null);
  const ownExpandRef = useRef<HTMLButtonElement>(null);
  const expandButton = expandRef ?? ownExpandRef;
  useEffect(() => {
    if (!replay) expandButton.current?.focus();
    // On arrival only: the panel never takes the focus while it is up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const picked = build.picked ?? [];
  const revealed = useRevealed(picked.length, replay);
  const finished = isFinished(build);
  const settled = finished && revealed >= picked.length;

  const allSteps = buildSteps(build);
  const steps = allSteps.slice(0, usePaced(allSteps.length, finished));
  // Once there are candidates the cloud shows them floating; before that —
  // the request being read, the catalog asked, the web searched — there is
  // only the build's own account of itself: its steps.
  const bubbles = settled ? [] : fieldBubbles(build, revealed + (build.skipped ?? 0));
  const shown = picked.slice(0, revealed);
  const latest = shown[shown.length - 1];
  const target = Math.max(build.requestedCount || 0, picked.length, 1);
  const waiting = bubbles.length === 0 && !settled;
  const following = waiting && steps.length > 0;

  // Keep the newest step in view as they arrive.
  useEffect(() => {
    const box = stepsRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [steps.length]);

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
            <p id={titleId} className="line-clamp-2 break-words font-heading text-sm font-semibold">
              {verb(build)} {buildTitle(build)}
            </p>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {!settled && build.status !== "failed" && <Working className="h-3 w-3" />}
              <span className="truncate">{statusLine(build, revealed)}</span>
            </p>
          </div>
          <div className="-mr-2 -mt-2 flex shrink-0">
            <button
              ref={expandButton}
              type="button"
              onClick={onExpand}
              aria-label="Expand playlist progress"
              className={iconButton}
            >
              <Maximize2 aria-hidden="true" className="h-4 w-4" />
            </button>
            {finished ? (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close playlist progress"
                className={iconButton}
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onMinimize}
                aria-label="Minimize playlist progress"
                className={iconButton}
              >
                <Minus aria-hidden="true" className="h-4 w-4" />
              </button>
            )}
          </div>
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
        {following && (
          <div
            ref={stepsRef}
            role="region"
            aria-label="Steps so far"
            tabIndex={0}
            className={`relative mt-3 max-h-[min(22rem,50vh)] min-h-44 overflow-y-auto rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${quietScroll}`}
          >
            <StepList steps={steps} running={!finished} failed={build.status === "failed"} />
          </div>
        )}
        <div
          aria-hidden={settled ? undefined : true}
          className={following ? "hidden" : "relative mt-3 h-44"}
        >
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

          {waiting && !following && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
              {build.topic && (
                <div className="dream-bob max-w-[80%] truncate rounded-full border border-primary/40 bg-primary/20 px-4 py-2 font-heading text-sm">
                  {build.topic}
                </div>
              )}
              <Working className="h-6 w-6" />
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
              {build.status === "done" && build.shortfall && (
                <p className="flex max-w-[92%] items-start gap-1 text-xs text-foreground">
                  <AlertTriangle
                    aria-hidden="true"
                    className="mt-0.5 h-3 w-3 shrink-0 text-chart-3"
                  />
                  <span className="line-clamp-3">
                    {build.picked.length} of {build.requestedCount} songs. {build.shortfall}
                  </span>
                </p>
              )}
              {build.status === "done" && build.note && !build.shortfall && (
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
 * The build, minimised: one small button that brings the panel back. While
 * the build runs it cannot be dismissed — only reopened — and once the
 * playlist is saved it goes away with the build. A finished one can also be
 * dismissed at once.
 */
export function DreamPill({
  build,
  onOpen,
  onDismiss,
}: {
  build: AiBuild;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const finished = isFinished(build);
  const picked = build.picked?.length ?? 0;
  const target = Math.max(build.requestedCount || 0, picked, 1);
  // The pill only ever appears because someone pressed "minimise": the
  // button they pressed is gone, so the focus goes to what replaced it.
  const openRef = useRef<HTMLButtonElement>(null);
  useEffect(() => openRef.current?.focus(), []);
  return (
    <div className="fixed bottom-4 right-4 z-40 flex max-w-[calc(100vw-2rem)] items-center gap-1">
      <button
        ref={openRef}
        type="button"
        onClick={onOpen}
        className="dream-rise flex min-h-11 min-w-0 items-center gap-2 rounded-full border border-primary/40 bg-card/95 px-4 text-sm shadow-[0_0_24px_rgba(108,99,255,0.28)] backdrop-blur transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {build.status === "failed" ? (
          <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0 text-chart-3" />
        ) : build.status === "done" ? (
          <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
        ) : (
          <Working />
        )}
        <span className="truncate font-heading">
          {verb(build)} {build.status === "done" ? build.name || buildTitle(build) : buildTitle(build)}
        </span>
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          <span className="sr-only">, </span>
          {picked} / {target}
          <span className="sr-only"> songs. Show playlist progress</span>
        </span>
      </button>
      {finished && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss playlist progress"
          className={`${iconButton} border border-primary/40 bg-card/95 backdrop-blur`}
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      )}
      {/* Announced on phase changes only — the same line the panel gives. */}
      <p role="status" className="sr-only">
        {phaseSentence(build)}
      </p>
    </div>
  );
}

/**
 * The build, large: a dialog over most of the window, for reading rather
 * than glancing — every step with what is behind it, the searches that ran,
 * and the playlist as it fills. Closing it returns to the small panel.
 */
export function DreamExpanded({
  open,
  build,
  onCollapse,
  onMinimize,
  returnTo,
}: {
  open: boolean;
  build: AiBuild;
  onCollapse: () => void;
  onMinimize: () => void;
  // Where the focus goes when it closes: the button that opened it.
  returnTo?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCollapse();
      }}
    >
      <DialogContent
        showCloseButton={false}
        finalFocus={returnTo}
        className="flex h-[min(46rem,calc(100dvh-2rem))] w-[min(64rem,calc(100vw-2rem))] max-w-none flex-col gap-3 p-5 sm:max-w-none"
      >
        <ExpandedBody build={build} onMinimize={onMinimize} />
      </DialogContent>
    </Dialog>
  );
}

function ExpandedBody({ build, onMinimize }: { build: AiBuild; onMinimize: () => void }) {
  const stepsId = useId();
  const songsId = useId();
  const finished = isFinished(build);
  const steps = buildSteps(build);
  const paced = steps.slice(0, usePaced(steps.length, finished));
  const picked = build.picked ?? [];
  const considering = build.considering ?? [];
  const target = Math.max(build.requestedCount || 0, picked.length, 1);
  const queries = Array.isArray(build.queries)
    ? build.queries.filter((q): q is string => typeof q === "string" && q.length > 0)
    : [];
  const heard = heardLine(build);
  const raw = thoughtText(build);
  const scroller = `min-h-0 flex-1 overflow-y-auto rounded-lg border border-primary/20 p-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${quietScroll}`;

  return (
    <>
      <DialogHeader className="pr-24">
        <DialogTitle className="flex items-center gap-2 text-lg leading-snug">
          <Sparkles aria-hidden="true" className="h-5 w-5 shrink-0 text-accent" />
          <span className="min-w-0 break-words">
            {verb(build)} {build.status === "done" ? build.name || buildTitle(build) : buildTitle(build)}
          </span>
        </DialogTitle>
        <DialogDescription>
          {(typeof build.summary === "string" && build.summary) || statusLine(build, picked.length)}
        </DialogDescription>
      </DialogHeader>
      <div className="absolute right-3 top-3 flex">
        {!finished && (
          <button
            type="button"
            onClick={onMinimize}
            aria-label="Minimize playlist progress"
            className={iconButton}
          >
            <Minus aria-hidden="true" className="h-4 w-4" />
          </button>
        )}
        <DialogClose
          render={
            <button type="button" aria-label="Close expanded view" className={iconButton} />
          }
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </DialogClose>
      </div>

      <VoicePrompt prompt={build.prompt} />
      {heard && <p className="text-xs text-foreground">{heard}</p>}
      <OriginBadges origins={origins(build.basis)} />
      <p role="status" className="sr-only">
        {phaseSentence(build)}
      </p>

      <div className="grid min-h-0 flex-1 gap-4 md:grid-cols-2">
        <section aria-labelledby={stepsId} className="flex min-h-0 flex-col gap-2">
          <h3 id={stepsId} className="font-heading text-sm font-semibold">
            What it is doing
          </h3>
          <div role="region" aria-labelledby={stepsId} tabIndex={0} className={scroller}>
            {paced.length > 0 ? (
              <StepList
                steps={paced}
                running={!finished}
                failed={build.status === "failed"}
                large
              />
            ) : (
              <p className="flex items-center gap-1.5 p-2 text-xs text-muted-foreground">
                {!finished && <Working className="h-3 w-3" />}
                <span>{statusLine(build, picked.length)}</span>
              </p>
            )}
            {queries.length > 0 && (
              <p className="mt-2 px-1.5 text-sm text-muted-foreground">
                Web searches so far: {queries.map((q) => `“${q}”`).join(", ")}
              </p>
            )}
            {raw && (
              <details className="mt-2 px-1.5 text-xs">
                <summary className="flex min-h-11 cursor-pointer items-center text-muted-foreground underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                  The model’s own words, unedited
                </summary>
                <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
                  {raw}
                </p>
              </details>
            )}
          </div>
        </section>

        <section aria-labelledby={songsId} className="flex min-h-0 flex-col gap-2">
          <h3 id={songsId} className="font-heading text-sm font-semibold">
            Songs picked: {picked.length} of {target}
          </h3>
          <div aria-hidden="true" className="h-1 shrink-0 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-300"
              style={{ width: `${Math.min(100, (picked.length / target) * 100)}%` }}
            />
          </div>
          <div role="region" aria-labelledby={songsId} tabIndex={0} className={scroller}>
            {picked.length === 0 ? (
              <p className="p-2 text-xs text-muted-foreground">No songs picked yet.</p>
            ) : (
              <ol className="space-y-1">
                {picked.map((p, i) => {
                  const artwork = safeArtworkUrl(p.thumbnail);
                  return (
                    <li key={i} className="flex items-center gap-2 text-sm">
                      {artwork ? (
                        <img src={artwork} alt="" className="h-8 w-8 shrink-0 rounded object-cover" />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-muted"
                        >
                          <Music className="h-3.5 w-3.5 text-muted-foreground" />
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-foreground">{p.title}</span>
                        {p.artist && (
                          <span className="block truncate text-muted-foreground">{p.artist}</span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
            {considering.length > 0 && (
              <p className="mt-2 flex items-start gap-1.5 px-1 text-xs text-muted-foreground">
                {!finished && <Working className="mt-0.5 h-3 w-3" />}
                <span>
                  Checking on YouTube now: {considering.map((c) => c.title).join(", ")}
                </span>
              </p>
            )}
            {(build.skipped ?? 0) > 0 && (
              <p className="mt-1 px-1 text-xs text-muted-foreground">
                {build.skipped} had no acceptable match.
              </p>
            )}
          </div>
        </section>
      </div>
    </>
  );
}

type Mode = "card" | "pill" | "expanded" | "closed";

/**
 * Floating indicator for the AI playlist being built for this server — shown
 * from the moment someone asks for one on the voice key until shortly after
 * it is saved. It never takes focus by itself.
 *
 * Three sizes. The CARD is how it appears. EXPANDED is a dialog over most of
 * the window, for following the build properly; closing it returns to the
 * card. Minimising gives a PILL: while a build is running the panel can be
 * made small but not made to go away, so a build is never lost sight of —
 * the pill leaves by itself once the playlist is saved. None of this stops
 * or changes the build, and the next build starts as a card again.
 */
export function AiPlaylistDream({ serverId }: { serverId: string }) {
  const [view, setView] = useState<{ id: string; mode: Mode } | null>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  // Held past its time while it is open in the large view: someone is
  // reading it.
  const build = useAiBuild(serverId, view?.mode === "expanded");
  if (!build) return null;
  const seen = view?.id === build.id;
  const mode: Mode = seen ? view.mode : "card";
  const go = (next: Mode) => setView({ id: build.id, mode: next });
  if (mode === "closed") return null;
  if (mode === "pill") {
    return <DreamPill build={build} onOpen={() => go("card")} onDismiss={() => go("closed")} />;
  }
  return (
    <>
      {/* Keyed by build: a new build starts its reveal from zero. The card
          stays mounted under the large view, so focus has its button to
          return to when that closes. */}
      <DreamCloud
        key={build.id}
        build={build}
        replay={!seen}
        expandRef={expandRef}
        onExpand={() => go("expanded")}
        onMinimize={() => go("pill")}
        onClose={() => go("closed")}
      />
      <DreamExpanded
        open={mode === "expanded"}
        build={build}
        returnTo={expandRef}
        onCollapse={() => go("card")}
        onMinimize={() => go("pill")}
      />
    </>
  );
}
