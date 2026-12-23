import { memo, useId, type ReactNode } from "react";
import { safeArtworkUrl } from "../../lib/artwork";
import { hash } from "../../lib/jukebox";

/** What a record needs to know about its song. */
export interface DiscSong {
  title: string;
  artist: string;
  url: string;
  thumbnail?: string;
  /** The colour of its area on the map, 0 … 4; -1 when the map has no place for it. */
  tone: number;
  genre?: string;
}

// One print for each area colour: [label, light, dark]. Teal is kept for
// what is chosen or live, so no record wears it.
const PRINT: [string, string, string][] = [
  ["#b6b4dc", "#eeedf8", "#3f3e66"],
  ["#d92bbd", "#f3dcef", "#54184b"],
  ["#6c63ff", "#d3d0ff", "#2a2670"],
  ["#ffd93d", "#e2e0f0", "#33324f"],
  ["#ff6b6b", "#e2e0f0", "#2f2d52"],
];
const PLAIN: [string, string, string] = ["#6f7193", "#d6d5ea", "#2b2c44"];
// Only pairs that stay clean at 40px.
const ACCENTS = [
  ["#e2e0f0", "#ffd93d", "#6c63ff", "#ff6b6b"],
  ["#e2e0f0", "#ffd93d", "#6c63ff"],
  ["#e2e0f0", "#ffd93d", "#d92bbd"],
  ["#e2e0f0", "#6c63ff", "#d92bbd"],
  ["#e2e0f0", "#b6b4dc"],
];
const PLAIN_ACCENTS = ["#e2e0f0", "#b6b4dc"];
const TURN = Math.PI * 2;

/** Each song's own label, from its area, its genre and its name. */
function label(song: DiscSong, R: number): ReactNode {
  const id = hash(song.url || `${song.title}|${song.artist}`);
  const [base, light, dark] = PRINT[song.tone] ?? PLAIN;
  const accents = ACCENTS[song.tone] ?? PLAIN_ACCENTS;
  const accent = accents[(id * 5 + 1) % accents.length];
  const kind = (hash(song.genre || "x") + id) % 8;
  const c = 100;
  const point = (t: number, r: number) => `${c + r * Math.cos(t)} ${c + r * Math.sin(t)}`;
  const wedge = (a: number, b: number, r = R) => `M${c} ${c}L${point(a, r)}A${r} ${r} 0 0 1 ${point(b, r)}Z`;
  const art: ReactNode[] = (() => {
    switch (kind) {
      case 0:
        return [
          <rect key="a" x="0" y="100" width="200" height="100" fill={light} />,
          <rect key="b" x="0" y="95" width="200" height="7" fill={dark} />,
        ];
      case 1:
        return [0.86, 0.68, 0.5].map((k, i) => (
          <circle key={i} cx="100" cy="100" r={R * k} fill={[light, dark, accent][i]} />
        ));
      case 2:
        return Array.from({ length: 9 }, (_, i) => (
          <path key={i} d={wedge((i / 9) * TURN, ((i + 0.5) / 9) * TURN)} fill={light} />
        ));
      case 3:
        return song.tone > 2 || song.tone < 0
          ? [
              <rect key="a" x="0" y={100 - R * 0.6} width="200" height={R * 1.2} fill={light} />,
              <rect key="b" x="0" y={100 - R * 0.27} width="200" height={R * 0.54} fill={dark} />,
            ]
          : Array.from({ length: 7 }, (_, i) => (
              <rect key={i} x="0" y={100 - R + (i * R * 2) / 7} width="200" height={R / 7}
                fill={i % 2 ? dark : accent === "#ffd93d" ? light : accent} />
            ));
      case 4:
        return [1, 0.8, 0.6].map((k, i) => (
          <path key={i} d={`M${c - R * k} 100A${R * k} ${R * k} 0 0 1 ${c + R * k} 100Z`}
            fill={[light, dark, accent][i]} />
        ));
      case 5:
        return Array.from({ length: 10 }, (_, i) => (
          <circle key={i} cx={100 + R * 0.74 * Math.cos((i / 10) * TURN)}
            cy={100 + R * 0.74 * Math.sin((i / 10) * TURN)} r={R * 0.13} fill={i % 2 ? light : accent} />
        ));
      case 6:
        return [0, 0.5].map((k, i) => (
          <path key={i} d={wedge(k * TURN, (k + 0.25) * TURN)} fill={[dark, light][i]} />
        ));
      default:
        return [
          <circle key="a" cx={100 + R * 0.35} cy={100 - R * 0.35} r={R * 0.72} fill={light} />,
          <circle key="b" cx={100 + R * 0.5} cy={100 - R * 0.5} r={R * 0.42} fill={accent} />,
        ];
    }
  })();
  const turn = kind === 0 || kind === 3 || kind === 4 ? (id % 4) * 45 : (id * 47) % 360;
  return (
    <>
      <circle cx="100" cy="100" r={R} fill={base} />
      <g transform={`rotate(${turn} 100 100)`}>{art}</g>
    </>
  );
}

interface Props {
  song: DiscSong;
  size?: number | string;
  /** The record on the player: grooves, and the song's name round the label. */
  big?: boolean;
  /** Show the song's own picture across the record instead of the label. */
  picture?: boolean;
}

/**
 * A record. Decoration only: whatever it stands beside names the song. Small
 * ones show mostly label, so that they can be told apart at 40px.
 */
export const Disc = memo(function Disc({ song, size = 40, big, picture }: Props) {
  const id = "d" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const art = picture ? safeArtworkUrl(song.thumbnail) : null;
  if (art) {
    return (
      <svg width={size} height={size} viewBox="0 0 200 200" aria-hidden="true">
        <defs><clipPath id={id}><circle cx="100" cy="100" r="95" /></clipPath></defs>
        <circle cx="100" cy="100" r="100" fill="#07080b" />
        <image href={art} x="5" y="5" width="190" height="190" preserveAspectRatio="xMidYMid slice"
          clipPath={`url(#${id})`} />
        {[92, 86, 80, 74, 68, 62, 56, 50, 44, 38, 32].map((r) => (
          <circle key={r} cx="100" cy="100" r={r} fill="none" stroke="#07080b" strokeOpacity=".28" strokeWidth="1" />
        ))}
        <circle cx="100" cy="100" r="15" fill="#e2e0f0" />
        <circle cx="100" cy="100" r="5" fill="#13151c" />
      </svg>
    );
  }
  const R = big ? 52 : 74;
  return (
    <svg width={size} height={size} viewBox="0 0 200 200" aria-hidden="true">
      <defs>
        <clipPath id={id}><circle cx="100" cy="100" r={R} /></clipPath>
        {big && <path id={`${id}t`} d="M57 100a43 43 0 0 1 86 0" />}
        {big && <path id={`${id}b`} d="M50.5 100a49.5 49.5 0 0 0 99 0" />}
      </defs>
      <circle cx="100" cy="100" r="100" fill="#07080b" />
      {(big ? [95, 90, 86, 82, 78, 73, 69, 64, 60] : [92, 84]).map((r) => (
        <circle key={r} cx="100" cy="100" r={r} fill="none" stroke="#fff"
          strokeOpacity={r % 2 ? 0.13 : 0.07} strokeWidth={big ? 0.8 : 2.5} />
      ))}
      <g clipPath={`url(#${id})`}>
        {label(song, R)}
        {big && <circle cx="100" cy="100" r="47" fill="none" stroke="#e2e0f0" strokeWidth="13" />}
        {big && <circle cx="100" cy="100" r="40.5" fill="none" stroke="#13151c" strokeWidth=".8" />}
      </g>
      {big && (
        <g fontFamily="Barlow Condensed, Noto Sans KR, Noto Sans JP" fontWeight="600" fill="#13151c"
          textAnchor="middle" fontSize="8.5">
          <text><textPath href={`#${id}t`} startOffset="50%">{song.title.slice(0, 32)}</textPath></text>
          <text><textPath href={`#${id}b`} startOffset="50%">{song.artist.slice(0, 32)}</textPath></text>
        </g>
      )}
      <circle cx="100" cy="100" r={big ? 15 : 13} fill="#13151c" />
      {big && <path d="M100 100L100 86M100 100L112 107M100 100L88 107" stroke="#8c8cb0" strokeWidth="5" strokeLinecap="round" />}
      {big && <circle cx="100" cy="100" r="3" fill="#13151c" />}
    </svg>
  );
});
