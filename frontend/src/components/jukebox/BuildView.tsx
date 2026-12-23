import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronLeft, CircleDot, CircleX } from "lucide-react";
import {
  REVEAL_STEP_MS, buildSteps, buildTitle, isFinished, latestQuery, phaseSentence, statusLine, thoughtText,
} from "../../lib/aiBuild";
import { isLong } from "../../lib/jukebox";
import type { AiBuild } from "../../types";
import { Disc } from "./Disc";
import { still } from "./feel";
import { toneClass, type Rack } from "./parts";
import type { Listed } from "./playlistData";
import { useJukebox } from "./session";
import { Strips } from "./Strips";

/** The bot may bring many songs at once; they are printed one by one. */
function usePrinted(count: number): number {
  const [printed, setPrinted] = useState(count);
  useEffect(() => {
    if (printed >= count) return;
    const timer = setTimeout(() => setPrinted((n) => (still() ? count : n + 1)), still() ? 0 : REVEAL_STEP_MS);
    return () => clearTimeout(timer);
  }, [printed, count]);
  return Math.min(printed, count);
}

/** The blank strips fit without scrolling up to here, on a wide screen. */
const FIT = 16;

/**
 * A playlist being made: its blank strips are printed one by one. Once it is
 * done they are strips like all others, with codes that work.
 */
export function BuildView({ build, made, back, openMade, phone, cols }: {
  build: AiBuild;
  /** The finished playlist, once it has arrived. */
  made?: Listed;
  back: () => void;
  openMade: () => void;
  phone: boolean;
  cols: number;
}) {
  const jb = useJukebox();
  const [page, setPage] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const picks = build.picked ?? [];
  const printed = usePrinted(picks.length);
  const failed = build.status === "failed";
  const ended = build.status === "done";
  // The last strips are still being printed when the bot is done already.
  const done = ended && printed === picks.length;
  const name = (ended && build.name) || buildTitle(build);
  const target = Math.max(build.requestedCount || 0, picks.length, 1);
  const left = (build.skipped || 0) + (build.rejected || 0);
  const trying = failed || ended ? [] : (build.considering ?? []);
  const tall = target > FIT;
  const words = build.prompt?.trim() || build.topic?.trim();
  const rack: Rack | null = done && made ? { id: "list", key: `made${build.id}`, label: name, items: made.tracks.map((t) => ({ song: jb.songOf(t) })) } : null;

  // In a long list the strip just printed is brought into sight.
  const slots = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!tall || phone || !printed) return;
    slots.current?.children[printed - 1]?.scrollIntoView?.({ block: "nearest", behavior: still() ? "auto" : "smooth" });
  }, [printed, tall, phone]);

  return (
    <div className="panel">
      <p className="sr-only" role="status">{phaseSentence(build)}</p>
      <div className="opened">
        <button type="button" className="ico" aria-label="Back to all playlists" title="Back to all playlists" onClick={back}>
          <ChevronLeft aria-hidden="true" size={20} />
        </button>
        <div>
          <h2 className="cut">{done || failed ? name : `Making ${name}`}</h2>
          <p className="who">
            {done ? (build.queued ? "Ready, and added to the queue. " : "Ready. ") : failed ? "Could not be made. " : ""}{words && `Asked for “${words}”`}
          </p>
        </div>
        {done ? (
          <>
            {!build.queued && (
              <button type="button" className="btn main" disabled={!made} onClick={() => made && jb.addTracks(made.tracks, "end", name)}>
                Add all to queue
              </button>
            )}
            <button type="button" className={"btn" + (build.queued ? " main" : "")} disabled={!made} onClick={openMade}>Open the playlist</button>
          </>
        ) : !failed && <button type="button" className="btn" onClick={back}>Leave it running</button>}
      </div>
      <div className={"build placein" + (done ? " done" : "")}>
        {failed ? (
          <div className="empty">
            <h3>Nothing was saved</h3>
            <p>{build.error || "Something went wrong."}</p>
            <button type="button" className="btn" onClick={back}>Back to all playlists</button>
          </div>
        ) : rack ? (
          <div className="printed">
            <Strips rack={rack} cols={Math.min(cols, 2)} page={page} setPage={setPage} phone={phone} choosing={choosing} setChoosing={setChoosing} />
          </div>
        ) : (
          <div ref={slots} className={"slots" + (tall ? " pl-tall" : "")} role="list" aria-label="Songs picked" data-scroll={tall && !phone ? "" : undefined}
            style={{ "--rows": Math.max(6, Math.ceil(target / 2)) } as CSSProperties}>
            {Array.from({ length: ended ? printed : target }, (_, i) => {
              const pick = i < printed ? picks[i] : undefined;
              if (!pick) {
                const next = trying[i - printed];
                return <div role="listitem" className="hole" key={`h${i}`}><span className="cut">{next ? `Trying ${next.title}` : ""}</span></div>;
              }
              const song = jb.songOf(pick);
              return (
                <div role="listitem" className={`strip in ${toneClass(song)}`} key={i}>
                  <Disc song={song} size={42} />
                  <span className="words">
                    <span className={"song cut" + (isLong(pick.title) ? " long" : "")}>{pick.title}</span>
                    <span className="artist cut">{pick.artist}</span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
        <Tale build={build} printed={printed} target={target} left={left} done={done} />
      </div>
    </div>
  );
}

/** Beside the strips: how far it is, and what has been done so far. */
function Tale({ build, printed, target, left, done }: {
  build: AiBuild;
  printed: number;
  target: number;
  left: number;
  done: boolean;
}) {
  const failed = build.status === "failed";
  const running = !done && !failed;
  // An older bot tells no steps: then there is only what it does now.
  const steps = buildSteps(build);
  if (!steps.length) steps.push({ key: "now", title: statusLine(build, printed), detail: "" });
  const searching = build.status === "starting" || build.status === "searching";
  const query = searching ? latestQuery(build) : "";
  const thought = searching ? thoughtText(build) : "";
  const heard = build.heard?.trim();
  const last = build.note || build.summary;
  return (
    <div className="tale" data-scroll="">
      {!failed && (
        <div className={"bar" + (running && !printed ? " pl-busy" : "")} role="progressbar" aria-label="Songs picked"
          aria-valuemin={0} aria-valuenow={printed} aria-valuemax={target}>
          <i style={{ width: `${done ? 100 : (printed / target) * 100}%` }} />
        </div>
      )}
      {(!failed || printed + left > 0) && (
        <div className="tally">
          <span><b>{printed + left}</b>considered</span>
          <span><b>{printed}</b>picked</span>
          <span><b>{left}</b>left out</span>
        </div>
      )}
      {heard && build.topic && heard !== build.topic && (
        <p className="soft">Heard “{heard}”, understood as “{build.topic}”.</p>
      )}
      <ol className="steps">
        {steps.map((step, i) => {
          const now = !isFinished(build) && i === steps.length - 1;
          const Icon = now ? CircleDot : failed && i === steps.length - 1 ? CircleX : Check;
          return (
            <li key={step.key} aria-current={now ? "step" : undefined}>
              <Icon aria-hidden="true" size={18} className={Icon === CircleX ? "pl-warn" : undefined} />
              {step.detail ? (
                <details><summary>{step.title}</summary><p className="soft">{step.detail}</p></details>
              ) : <span>{step.title}</span>}
            </li>
          );
        })}
      </ol>
      {query && <p className="soft">Reading results for “{query}”</p>}
      {thought && (
        <div className="pl-thought">
          <strong>The AI is thinking</strong>
          {/* The newest words are at the end, so it is the beginning that is cut off. */}
          <div><p className="soft">{thought}</p></div>
        </div>
      )}
      {done && build.shortfall && <p className="pl-short">Came out short. {build.shortfall}</p>}
      {done && last && <p className="soft" style={{ marginTop: 8 }}>{last}</p>}
    </div>
  );
}
