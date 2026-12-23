import type { ReactNode } from "react";
import { Check, TriangleAlert, X } from "lucide-react";
import { tookText } from "../../lib/aiBuild";
import { ago } from "../../lib/jukebox";
import type { AiPlaylist } from "../../types";
import { Dialog } from "./kit";
import { askedFor, isShort } from "./playlistData";
import {
  countsLine, logOf, lookedIn, madeWith, picks, skips, timeRows, toldSteps, type Judged, type Told,
} from "./playlistRecord";
import { millisOf, useNow } from "./session";

/** How an AI playlist was made, from the record the bot saved with it. */
export function PlaylistHow({ playlist, open, close }: { playlist: AiPlaylist; open: boolean; close: () => void }) {
  return (
    <Dialog open={open} onClose={close} className="box" label={`How ${playlist.name} was made`}>
      <Record playlist={playlist} close={close} />
    </Dialog>
  );
}

function Record({ playlist: p, close }: { playlist: AiPlaylist; close: () => void }) {
  const now = useNow();
  const log = logOf(p);
  const made = millisOf(p.createdAt);
  const understood = log.find((e) => e.kind === "understand");
  const steps = toldSteps(p);
  const times = timeRows(p);
  const picked = picks(p);
  const left = skips(p);
  const facts: [string, ReactNode][] = [
    ["Asked for", <>{p.prompt?.trim() ? <strong>{askedFor(p)}</strong> : askedFor(p)}{made > 0 && `, ${ago(made, now)}`}</>],
    ["Songs", countsLine(p)],
    ["Came out short", isShort(p) ? p.shortfall : ""],
    ["Looked in", lookedIn(p)],
    ["Made with", madeWith(p)],
  ];
  return (
    <div className="boxin record-of" data-scroll>
      <header>
        <h2>How {p.name} was made</h2>
        <button type="button" className="ico" aria-label="Close" title="Close" onClick={close}>
          <X aria-hidden="true" size={20} />
        </button>
      </header>
      {understood?.summary && <p>{understood.summary}</p>}
      <dl>
        {facts.filter(([, value]) => value).map(([name, value]) => (
          <div key={name} className="pl-pair"><dt>{name}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {steps.length > 0 && <ol className="steps">{steps.map((step, i) => <Step key={i} step={step} />)}</ol>}
      {log.length === 0 && <p className="soft">The steps were not kept for this playlist.</p>}
      {left.length > 0 && (
        <dl>
          <div className="pl-pair">
            <dt>Left out</dt>
            <dd><ul className="pl-songs">{left.map((s, i) => <Song key={i} judged={s} />)}</ul></dd>
          </div>
        </dl>
      )}
      {picked.length > 0 && (
        <details>
          <summary>Why each of the {picked.length} songs was picked</summary>
          <ol className="pl-songs">{picked.map((s, i) => <Song key={i} judged={s} />)}</ol>
        </details>
      )}
      {times.length > 0 && (
        <details>
          <summary>How long each step took, and what it ran on</summary>
          <table>
            <thead><tr><th scope="col">Step</th><th scope="col">Ran on</th><th scope="col">Time</th></tr></thead>
            <tbody>
              {times.map((row, i) => (
                <tr key={i}><th scope="row">{row.step}</th><td>{row.ran}</td><td>{row.time}</td></tr>
              ))}
            </tbody>
            {p.stats && <tfoot><tr><th scope="row" colSpan={2}>Total</th><td>{tookText(p.stats.seconds)}</td></tr></tfoot>}
          </table>
        </details>
      )}
    </div>
  );
}

function Step({ step }: { step: Told }) {
  const Icon = step.warn ? TriangleAlert : Check;
  const rich = step.more.length > 0 || step.lists.length > 0 || !!step.note;
  return (
    <li>
      <Icon aria-hidden="true" size={18} className={step.warn ? "pl-warn" : undefined} />
      <div>
        <p>{step.text}</p>
        {rich && (
          <div className="pl-more">
            {step.more.map((line, i) => <p key={i}>{line}</p>)}
            {step.lists.map((list, i) => {
              const Tag = list.numbered ? "ol" : "ul";
              return (
                <div key={i}>
                  {list.title && <p>{list.title}</p>}
                  <Tag className="pl-lines">{list.lines.map((line, n) => <li key={n}>{line}</li>)}</Tag>
                </div>
              );
            })}
            {step.note && <p>The AI’s note: <em>{step.note}</em></p>}
          </div>
        )}
      </div>
    </li>
  );
}

const Song = ({ judged: { song, why, reason } }: { judged: Judged }) => (
  <li>
    <strong>{song.title}</strong>{song.artist && ` by ${song.artist}`}, {why.charAt(0).toLowerCase() + why.slice(1)}
    {reason && <small>Suggested because: {reason}</small>}
  </li>
);
