import type { CSSProperties } from "react";
import { Check, CircleDot, CircleX, ListMusic, Maximize2, Minus, Plus, Sparkles, X } from "lucide-react";
import { useRevealed } from "../../hooks/useAiBuild";
import {
  buildSteps, buildTitle, heardLine, latestQuery, phaseSentence, statusLine, thoughtText,
} from "../../lib/aiBuild";
import { many } from "../../lib/jukebox";
import type { AiBuild } from "../../types";
import { Dialog } from "../jukebox/kit";
import { useJukebox } from "../jukebox/session";
import { useSide } from "./context";
import { Tally } from "./How";
import { Button, IconButton, Picture } from "./kit";
import { cx } from "./tools";
import type { Maker } from "./useMaker";

/** Pictures in a row on the card: the newest songs. */
const SHELF = 12;

/** A playlist being made: a pill, a card, or the whole story. */
export function MakerPanel({ maker }: { maker: Maker }) {
  return maker.build && <Panel key={maker.build.id} maker={maker} build={maker.build} />;
}

function Panel({ maker: { size, resize, hide }, build: b }: { maker: Maker; build: AiBuild }) {
  const jb = useJukebox();
  const side = useSide();
  const picks = b.picked ?? [];
  // The bot brings many songs at once; here one takes its place at a time.
  const count = useRevealed(picks.length);
  const picked = picks.slice(0, count);
  const failed = b.status === "failed";
  const ended = b.status === "done";
  // The last songs are still being put in when the bot is done already.
  const done = ended && count === picks.length;
  const over = done || failed;
  const target = Math.max(b.requestedCount || 0, picks.length, 1);
  const title = (ended && b.name) || buildTitle(b);
  const made = ended ? side.lists.find((l) => l.ai && l.name === b.name) : undefined;
  const name = <b>{done ? `${title} is ready` : failed ? `“${title}” could not be made` : `Making “${title}”`}</b>;
  const Icon = done ? Check : failed ? CircleX : Sparkles;
  const doing = done
    ? `${b.shortfall ? `${count} of ${many(b.requestedCount, "song")}` : many(count, "song")}${b.queued ? ", added to the queue" : ""}`
    : failed ? b.error || "Something went wrong." : statusLine(b, count);

  if (size === "pill") {
    return (
      <button type="button" className={cx("maker pill", done && "done")} onClick={() => resize("card")}>
        <Icon aria-hidden="true" size={24} />{name}<span>{over ? (failed ? "See why" : "See it") : `${count} of ${target}`}</span>
      </button>
    );
  }
  const head = (big: boolean) => (
    <header>
      <Icon aria-hidden="true" size={28} />
      <div>{name}<span>{doing}</span></div>
      {!big && <IconButton icon={Maximize2} tip="See how it is made" onClick={() => resize("full")} />}
      {big ? <Button icon={X} onClick={() => resize("card")}>Close</Button>
        : over ? <IconButton icon={X} tip="Close" onClick={hide} />
        : <IconButton icon={Minus} tip="Make it small" onClick={() => resize("pill")} />}
    </header>
  );
  const bar = (
    <div className="so-far">
      <progress max={target} value={count} aria-label="Songs picked" /><span>{count} of {target}</span>
    </div>
  );
  const bits = (
    <div className="line-up">
      {!b.queued && (
        <Button kind="strong" icon={Plus} disabled={!made}
          onClick={() => {
            if (made) jb.addTracks(made.tracks, "end", title);
            hide();
          }}>
          Add all to the queue
        </Button>
      )}
      <Button icon={ListMusic} disabled={!made}
        onClick={() => {
          hide();
          if (made) side.go(`list:${made.id}`);
        }}>
        Open the playlist
      </Button>
    </div>
  );
  const slots = Math.min(target, SHELF);
  const shown = picked.slice(-slots);
  return (
    <>
      <p className="sr" role="status">{phaseSentence(b)}</p>
      {size === "card" && (
        <section className={cx("maker", done && "done", failed && "failed")} aria-label="Playlist being made">
          {head(false)}
          {!failed && (
            <ol className="shelf" style={{ "--n": slots } as CSSProperties} aria-hidden="true">
              {Array.from({ length: slots }, (_, i) => (
                <li key={shown[i] ? `${shown[i].title} ${shown[i].artist}` : i} className={cx(shown[i] && "in", i === shown.length && !over && "next")}>
                  {shown[i] && <Picture song={jb.songOf(shown[i])} />}
                </li>
              ))}
            </ol>
          )}
          {done ? bits : !failed && bar}
        </section>
      )}
      <Dialog open={size === "full"} onClose={() => size === "full" && resize("card")} label="Playlist being made" className="box wide maker-full">
        {head(true)}
        {!over && bar}
        <Story build={b} count={count} over={over} />
        {done && <footer>{bits}</footer>}
      </Dialog>
    </>
  );
}

/** What the bot has done so far, and the songs it has. */
function Story({ build: b, count, over }: { build: AiBuild; count: number; over: boolean }) {
  const jb = useJukebox();
  const failed = b.status === "failed";
  const left = (b.skipped || 0) + (b.rejected || 0);
  const words = b.prompt?.trim() || b.topic?.trim();
  // An older bot tells no steps: then there is only what it does now.
  const steps = buildSteps(b);
  if (!steps.length) steps.push({ key: "now", title: statusLine(b, count), detail: "" });
  const searching = b.status === "starting" || b.status === "searching";
  const query = searching ? latestQuery(b) : "";
  const thought = searching ? thoughtText(b) : "";
  const heard = heardLine(b);
  const last = b.note || b.summary;
  const trying = over || b.status === "done" ? undefined : b.considering?.[0];
  const row = (song: { title: string; artist: string }, key: string, name: string, cls?: string) => (
    <li key={key} className={cx("song", cls)}>
      <Picture song={jb.songOf(song)} />
      <div className="name"><b>{name}</b><span>{song.artist}</span></div>
    </li>
  );
  return (
    <div className="halves" data-scroll>
      <section>
        {words && <p className="asked">You asked for “{words}”.</p>}
        {heard && <p className="asked">{heard}</p>}
        {count + left > 0 && <Tally looked={count + left} picked={count} left={left} />}
        <ol className="steps">
          {steps.map(({ key, title, detail }, i) => {
            const newest = i === steps.length - 1;
            const Icon = newest && failed ? CircleX : newest && !over ? CircleDot : Check;
            return (
              <li key={key} className={cx(newest && !over && "now", newest && failed && "warn")} aria-current={newest && !over ? "step" : undefined}>
                <Icon aria-hidden="true" size={24} />
                {detail ? <details open={newest}><summary>{title}</summary><p>{detail}</p></details> : <span>{title}</span>}
              </li>
            );
          })}
        </ol>
        {query && <p className="asked">Reading results for “{query}”</p>}
        {thought && (
          <div className="thought">
            <h3>The AI is thinking</h3>
            {/* The newest words are at the end, so it is the beginning that is cut off. */}
            <div><p>{thought}</p></div>
          </div>
        )}
        {over && b.shortfall && <p>It came out short. {b.shortfall}</p>}
        {over && !failed && last && <p className="asked">{last}</p>}
      </section>
      <section>
        <h3>{over ? "Songs" : "Songs so far"}</h3>
        {count > 0 || trying ? (
          <ol className="songs small">
            {b.picked.slice(0, count).map((s, i) => row(s, `${i} ${s.title}`, s.title))}
            {trying && row(trying, "trying", `Trying ${trying.title}`, "trying")}
          </ol>
        ) : <p className="hint">{failed ? "Nothing was saved." : "None yet."}</p>}
      </section>
    </div>
  );
}
