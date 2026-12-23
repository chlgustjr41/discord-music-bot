import { useNavigate } from "react-router-dom";
import { AccountMenu } from "./AccountMenu";
import {
  Globe,
  List,
  BookOpen,
  Hash,
  ExternalLink,
  Bot,
  GitFork,
  Headphones,
} from "lucide-react";
import "./site.css";

const BOT_CLIENT_ID = import.meta.env.VITE_DISCORD_CLIENT_ID || "";
const BOT_INVITE_URL = BOT_CLIENT_ID
  ? `https://discord.com/oauth2/authorize?client_id=${BOT_CLIENT_ID}&permissions=3230720&scope=bot`
  : "https://discord.com/developers/applications";

const GITHUB_BOT = "https://github.com/chlgustjr41/discord-music-bot";

const FEATURES = [
  {
    icon: Headphones,
    title: "Rich music playback",
    desc: "Stream from YouTube and SoundCloud. Full controls with loop modes, volume, and skip.",
  },
  {
    icon: Globe,
    title: "Live web dashboard",
    desc: "Real-time browser controls — play, pause, skip, seek, and manage queues without leaving your browser.",
  },
  {
    icon: List,
    title: "Queue management",
    desc: "Drag-to-reorder your queue, remove tracks, and cycle through off, track, or queue loop modes.",
  },
  {
    icon: BookOpen,
    title: "Playlists and history",
    desc: "Save any queue as a named playlist. Import from YouTube playlist URLs or load from history.",
  },
  {
    icon: Hash,
    title: "Session codes",
    desc: "Every session generates a 6-character code. Share it to give anyone live access to the web dashboard.",
  },
];

const COMMANDS: [string, string][] = [
  ["j!play <query/URL>", "Play or queue a track"],
  ["j!start", "Join and start a web session"],
  ["j!pause", "Pause playback"],
  ["j!resume", "Resume playback"],
  ["j!skip", "Skip the current track"],
  ["j!stop", "Stop, clear the queue, and leave"],
  ["j!reset", "Fix silent playback, queue kept"],
  ["j!nowplaying", "Current track info"],
  ["j!volume <0–100>", "Set volume level"],
  ["j!loop", "Cycle: off → track → queue"],
  ["j!queue [page]", "Show paginated queue"],
  ["j!shuffle", "Shuffle the queue"],
  ["j!remove <pos>", "Remove track by position"],
  ["j!move <from> <to>", "Reorder a track"],
  ["j!playlist save <name>", "Save queue as playlist"],
  ["j!playlist load <name>", "Queue a saved playlist"],
  ["j!playlist list", "List all saved playlists"],
  ["j!playlist delete <name>", "Delete a saved playlist"],
  ["j!history", "Recent play sessions"],
  ["j!session", "Show session code + link"],
  ["j!status", "Check the bot and its audio"],
  ["j!unlink", "Revoke your Discord sign-ins"],
  ["j!help", "Show all commands"],
];

interface StepLink {
  label: string;
  href: string;
  external: boolean;
}

interface BotStep {
  title: string;
  desc: string;
  code?: string;
  cta?: StepLink;
}

const BOT_STEPS: BotStep[] = [
  {
    title: "Invite the bot",
    desc: "Click the invite button to add Jacky Music to your Discord server. Grant the required permissions when prompted.",
    cta: { label: "Invite to Discord", href: BOT_INVITE_URL, external: true },
  },
  {
    title: "Sign in and activate",
    desc: 'Open the web app, sign in with Google, then click "Activate Server" to link your Discord server.',
    cta: { label: "Activate Server", href: "/activate", external: false },
  },
  {
    title: "Play your first track",
    desc: "Join a voice channel and play any song. The bot generates a 6-character session code automatically.",
    code: "j!play lofi hip hop radio",
  },
  {
    title: "Open the dashboard",
    desc: "Run j!session to get your code, then enter it on the web app to open the real-time dashboard.",
    code: "j!session",
    cta: { label: "Enter Session Code", href: "/app", external: false },
  },
];

const TECH = ["Python 3.11", "discord.py", "Lavalink v4", "React 19", "Firebase", "Cloudflare"];

/* ── the record on the hero's deck ─────────────────────────────────────
   The dashboard's record, drawn once: grooves, a purple label with a
   pinwheel so the turning shows, and a paper ring that carries the name. */
const GROOVES = [95, 90, 86, 82, 78, 73, 69, 64, 60];
const at = (turn: number, r: number) =>
  `${(100 + r * Math.cos(turn * 2 * Math.PI)).toFixed(2)} ${(100 + r * Math.sin(turn * 2 * Math.PI)).toFixed(2)}`;
const PINWHEEL = Array.from(
  { length: 9 },
  (_, i) => `M100 100L${at(i / 9, 41)}A41 41 0 0 1 ${at((i + 0.5) / 9, 41)}Z`,
);

function Deck() {
  return (
    <div className="site-deck" aria-hidden="true">
      <svg className="site-deck-disc" viewBox="0 0 200 200">
        <defs>
          <path id="site-deck-over" d="M57 100a43 43 0 0 1 86 0" />
          <path id="site-deck-under" d="M50.5 100a49.5 49.5 0 0 0 99 0" />
        </defs>
        <circle cx="100" cy="100" r="100" fill="#07080b" />
        {GROOVES.map((r) => (
          <circle
            key={r}
            cx="100"
            cy="100"
            r={r}
            fill="none"
            stroke="#fff"
            strokeOpacity={r % 2 ? 0.13 : 0.07}
            strokeWidth="0.8"
          />
        ))}
        <circle cx="100" cy="100" r="53" fill="#e2e0f0" />
        <circle cx="100" cy="100" r="41" fill="#6c63ff" />
        {PINWHEEL.map((d) => (
          <path key={d} d={d} fill="#d3d0ff" />
        ))}
        <g
          fontFamily="'Barlow Condensed', sans-serif"
          fontWeight="600"
          fontSize="8.5"
          fill="#13151c"
          textAnchor="middle"
        >
          <text>
            <textPath href="#site-deck-over" startOffset="50%">
              Jacky Music
            </textPath>
          </text>
          <text>
            <textPath href="#site-deck-under" startOffset="50%">
              j!play
            </textPath>
          </text>
        </g>
        <circle cx="100" cy="100" r="15" fill="#13151c" />
        <path
          d="M100 100L100 86M100 100L112 107M100 100L88 107"
          stroke="#8c8cb0"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <circle cx="100" cy="100" r="3" fill="#13151c" />
      </svg>
      {/* What does not turn: the light on the vinyl, and the arm. */}
      <svg className="site-deck-arm" viewBox="0 0 200 200">
        <path
          d="M100 100L40.6 39.8A84 84 0 0 1 64.4 23.7ZM100 100L159.4 160.2A84 84 0 0 1 135.6 176.3Z"
          fill="#fff"
          opacity=".07"
        />
        <path d="M178 172L147 56" stroke="#e2e0f0" strokeWidth="3.5" strokeLinecap="round" />
        <path d="M149.6 65.7L144.9 48.3" stroke="#b6b4dc" strokeWidth="9" strokeLinecap="round" />
        <circle cx="178" cy="172" r="9" fill="#3b3d54" />
        <circle cx="178" cy="172" r="3.5" fill="#e2e0f0" />
      </svg>
    </div>
  );
}

export function LandingPage() {
  const navigate = useNavigate();

  const goTo = (href: string) => navigate(href);

  return (
    <div className="jb site">
      {/* ── NAV ── */}
      <header className="site-nav">
        <nav className="site-bar" aria-label="Main">
          <span className="site-wordmark">Jacky Music</span>

          <div className="site-nav-links">
            <a href="#features" className="site-nav-link">
              Features
            </a>
            <a href="#commands" className="site-nav-link">
              Commands
            </a>
            <a href="#setup" className="site-nav-link">
              Setup
            </a>
            <a
              href={BOT_INVITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn main"
            >
              <Bot size={18} aria-hidden="true" />
              Invite Bot
            </a>
            <AccountMenu />
          </div>
        </nav>
      </header>

      <main>
        {/* ── HERO ── */}
        <section className="site-wrap site-hero">
          <div>
            <h1>Jacky Music</h1>
            <p className="site-lead">A Discord music bot with a real-time web dashboard.</p>
            <p className="site-hero-more">
              Play music via commands or control everything from your browser, always in sync.
            </p>

            <div className="site-actions">
              <a
                href={BOT_INVITE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn main"
              >
                <Bot size={20} aria-hidden="true" />
                Invite the Bot
                <ExternalLink size={16} aria-hidden="true" />
                <span className="sr">(opens in a new tab)</span>
              </a>
              <button type="button" onClick={() => goTo("/app")} className="btn">
                Open Dashboard
              </button>
              <button type="button" onClick={() => goTo("/me")} className="btn">
                My Servers
              </button>
            </div>
          </div>
          <Deck />
        </section>

        {/* ── FEATURES ── */}
        <div className="site-wrap">
          <section id="features" className="site-section">
            <div className="site-section-head">
              <h2 className="site-h2">Everything for your server's music</h2>
            </div>

            <ul className="site-grid site-grid-wide">
              {FEATURES.map((f) => {
                const Icon = f.icon;
                return (
                  <li key={f.title} className="site-card">
                    <Icon size={22} className="site-card-icon" aria-hidden="true" />
                    <h3>{f.title}</h3>
                    <p>{f.desc}</p>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* ── COMMANDS ── */}
          <section id="commands" className="site-section">
            <div className="site-section-head">
              <h2 className="site-h2">
                All <code className="site-code">j!</code> commands
              </h2>
              <p className="site-sub">
                Every command uses the <code className="site-code">j!</code> prefix.
              </p>
            </div>

            <dl className="site-well site-cmds">
              {COMMANDS.map(([cmd, desc]) => (
                <div key={cmd} className="site-cmd">
                  <dt>{cmd}</dt>
                  <dd>{desc}</dd>
                </div>
              ))}
            </dl>
          </section>

          {/* ── SETUP: BOT INVITE ── */}
          <section id="setup" className="site-section">
            <div className="site-section-head">
              <h2 className="site-h2">Add Jacky Music to your server</h2>
              <p className="site-sub">
                Up and running in under 5 minutes. No config files or self-hosting required.
              </p>
            </div>

            <ol className="site-grid">
              {BOT_STEPS.map((step, i) => {
                const cta = step.cta;
                return (
                  <li key={step.title} className="site-card">
                    <span className="site-num" aria-hidden="true">
                      {i + 1}
                    </span>
                    <h3>
                      <span className="sr">Step {i + 1}: </span>
                      {step.title}
                    </h3>
                    <p>{step.desc}</p>
                    {step.code && <pre className="site-pre">{step.code}</pre>}
                    {cta &&
                      (cta.external ? (
                        <a
                          href={cta.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn"
                        >
                          {cta.label}
                          <ExternalLink size={16} aria-hidden="true" />
                          <span className="sr">(opens in a new tab)</span>
                        </a>
                      ) : (
                        <button type="button" onClick={() => goTo(cta.href)} className="btn">
                          {cta.label}
                        </button>
                      ))}
                  </li>
                );
              })}
            </ol>
          </section>
        </div>
      </main>

      {/* ── FOOTER ── */}
      <footer className="site-wrap">
        <div className="site-foot">
          <div className="site-foot-row">
            <strong className="site-foot-name">Jacky Music</strong>
            <ul className="site-tech" aria-label="Built with">
              {TECH.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>

          <div className="site-foot-row">
            <span>Private project by Jacob Choi</span>
            <div className="site-foot-links">
              <a
                href={GITHUB_BOT}
                target="_blank"
                rel="noopener noreferrer"
                className="site-foot-link"
              >
                <GitFork size={16} aria-hidden="true" />
                discord-music-bot
              </a>
              <button type="button" onClick={() => goTo("/app")} className="site-foot-link">
                Open Dashboard
              </button>
              <button type="button" onClick={() => goTo("/guide")} className="site-foot-link">
                Setup Guide
              </button>
              <a
                href={BOT_INVITE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="site-foot-link"
              >
                Invite Bot
              </a>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
