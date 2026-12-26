import type { ReactNode } from "react";
import { Check, TriangleAlert, X } from "lucide-react";
import { tookText } from "../../lib/aiBuild";
import { ago } from "../../lib/jukebox";
import type { AiPlaylist } from "../../types";
import { askedFor, isShort } from "../jukebox/playlistData";
import {
  countsLine, logOf, lookedIn, madeWith, picks, skips, timeRows, toldSteps, type Judged, type Told,
} from "../jukebox/playlistRecord";
import { millisOf, useNow } from "../jukebox/session";
import { Button } from "./kit";
import { cx } from "./tools";

/** How an AI playlist was made, from the record the bot saved with it. */
export function How({ playlist: p, close }: { playlist: AiPlaylist; close: () => void }) {
  const now = useNow();
  const log = logOf(p);
  const made = millisOf(p.createdAt);
  const picked = picks(p);
  const left = skips(p);
  const steps = toldSteps(p);
  const times = timeRows(p);
  const summary = log.find((e) => e.kind === "understand")?.summary;
  // Only where the bot kept the songs it judged; an older record has a line instead.
  const looked = picked.length + left.length;
  const facts: [string, ReactNode][] = [
    ["Asked for", <>{askedFor(p)}{made > 0 && `, ${ago(made, now)}`}</>],
    ["Songs", countsLine(p)],
    ["Came out short", isShort(p) ? p.shortfall : ""],
    ["Looked in", lookedIn(p)],
    ["Made with", madeWith(p)],
  ];
  return (
    <>
      <header>
        <h2>How “{p.name}” was made</h2>
        <Button icon={X} onClick={close}>Close</Button>
      </header>
      <div className="body" data-scroll>
        {summary && <p>{summary}</p>}
        {looked > 0 && <Tally looked={looked} picked={picked.length} left={left.length} />}
        <dl className="pairs">
          {facts.filter(([, value]) => value).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
        </dl>
        <h3>Step by step</h3>
        {steps.length ? <ol className="steps">{steps.map((step, i) => <Step key={i} step={step} />)}</ol>
          : <p className="hint">The steps were not kept for this playlist.</p>}
        {left.length > 0 && <><h3>Some that were left out</h3><Songs of={left} /></>}
        {picked.length > 0 && (
          <details>
            <summary>Why each of the {picked.length} songs was picked</summary>
            <Songs of={picked} />
          </details>
        )}
        {times.length > 0 && (
          <details>
            <summary>How long each step took</summary>
            <table>
              <thead><tr><th scope="col">Step</th><th scope="col">Ran on</th><th scope="col">Time</th></tr></thead>
              <tbody>
                {times.map((row, i) => <tr key={i}><th scope="row">{row.step}</th><td>{row.ran}</td><td>{row.time}</td></tr>)}
              </tbody>
              {p.stats && <tfoot><tr><th scope="row" colSpan={2}>Total</th><td>{tookText(p.stats.seconds)}</td></tr></tfoot>}
            </table>
          </details>
        )}
      </div>
    </>
  );
}

export const Tally = ({ looked, picked, left }: { looked: number; picked: number; left: number }) => (
  <dl className="tally">
    <div><dd>{looked}</dd><dt>looked at</dt></div>
    <div><dd>{picked}</dd><dt>picked</dt></div>
    <div><dd>{left}</dd><dt>left out</dt></div>
  </dl>
);

function Step({ step: { text, warn, more, lists, note } }: { step: Told }) {
  const Icon = warn ? TriangleAlert : Check;
  const rich = more.length > 0 || lists.length > 0 || !!note;
  return (
    <li className={cx(warn && "warn")}>
      <Icon aria-hidden="true" size={24} />
      {rich ? (
        <details>
          <summary>{text}</summary>
          {more.map((line, i) => <p key={i}>{line}</p>)}
          {lists.map(({ title, lines, numbered }, i) => {
            const List = numbered ? "ol" : "ul";
            return (
              <div key={i}>
                {title && <p>{title}</p>}
                <List className="plain-list">{lines.map((line, n) => <li key={n}>{line}</li>)}</List>
              </div>
            );
          })}
          {note && <p>The AI’s note: <em>{note}</em></p>}
        </details>
      ) : <span>{text}</span>}
    </li>
  );
}

const Songs = ({ of }: { of: Judged[] }) => (
  <ul className="plain-list">
    {of.map(({ song, why, reason }, i) => (
      <li key={i}>
        <b>{song.title}</b>{song.artist && ` by ${song.artist}`}, {why.charAt(0).toLowerCase() + why.slice(1)}
        {reason && <small>Suggested because: {reason}</small>}
      </li>
    ))}
  </ul>
);
