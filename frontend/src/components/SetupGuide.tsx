import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Bot,
  ExternalLink,
  Globe,
  Lock,
  Eye,
  MessageSquare,
  Link2,
  BookOpen,
  Headphones,
  Volume2,
} from "lucide-react";
import "./site.css";

const BOT_CLIENT_ID = import.meta.env.VITE_DISCORD_CLIENT_ID || "";

const FEATURES = [
  {
    icon: Headphones,
    title: "Music playback",
    desc: "Play from YouTube, SoundCloud, and more via Discord commands or the web dashboard.",
  },
  {
    icon: Globe,
    title: "Web dashboard",
    desc: "Real-time controls, queue management, search, and playlists — all from your browser.",
  },
  {
    icon: Volume2,
    title: "Local audio node",
    desc: "Run the audio engine on your own machine for lower latency. No port forwarding needed.",
  },
  {
    icon: BookOpen,
    title: "Playlists and history",
    desc: "Save playlists, view listening history, and track command activity per server.",
  },
];

const PERMISSIONS = [
  { icon: Eye, name: "View Channels", why: "See text and voice channels" },
  { icon: MessageSquare, name: "Send Messages", why: "Reply to commands with embeds" },
  { icon: Link2, name: "Embed Links", why: "Display rich embeds (now playing, queue, etc.)" },
  { icon: BookOpen, name: "Read Message History", why: "View past messages in context" },
  { icon: Headphones, name: "Connect", why: "Join voice channels" },
  { icon: Volume2, name: "Speak", why: "Stream audio in voice channels" },
];

const TROUBLESHOOTING = [
  {
    q: "The bot doesn't respond to commands",
    a: "Make sure you've activated the server (Step 2) and that the bot has View Channels and Send Messages permissions in the channel you're using.",
  },
  {
    q: "The bot can't join my voice channel",
    a: "The bot needs Connect and Speak permissions for that voice channel. For private voice channels, add the Jacky Music role to the channel's permissions.",
  },
  {
    q: "I can't find the Server ID option",
    a: "Enable Developer Mode: Discord Settings \u2192 App Settings \u2192 Advanced \u2192 Developer Mode. Then right-click the server name and select Copy Server ID.",
  },
  {
    q: "Session code says 'invalid or expired'",
    a: "Session codes expire when the bot leaves the voice channel. Use j!start or j!play to create a new session.",
  },
  {
    q: "Bot works in some channels but not others",
    a: "The bot can only see channels its role has access to. For private channels, explicitly add the Jacky Music role in the channel's permission settings.",
  },
];

export function SetupGuide() {
  const navigate = useNavigate();

  const botInviteUrl = BOT_CLIENT_ID
    ? `https://discord.com/oauth2/authorize?client_id=${BOT_CLIENT_ID}&permissions=3230720&scope=bot`
    : "";

  return (
    <div className="jb site">
      <header className="site-bar site-bar-doc">
        <button type="button" className="btn plain" onClick={() => navigate("/")}>
          <ArrowLeft size={18} aria-hidden="true" />
          Back
        </button>
      </header>

      <main className="site-doc">
        <div className="site-guide-head">
          <h1>
            <span className="site-wordmark">Jacky Music</span> Setup guide
          </h1>
          <p>
            A Discord music bot with a real-time web dashboard. Play music in your server and
            control it from your browser.
          </p>
        </div>

        {/* ───────── Features Overview ───────── */}
        <section className="site-part">
          <h2>Features</h2>
          <ul className="site-grid site-grid-wide">
            {FEATURES.map((f) => {
              const Icon = f.icon;
              return (
                <li key={f.title} className="site-card site-card-side">
                  <Icon size={20} className="site-card-icon" aria-hidden="true" />
                  <div>
                    <h3>{f.title}</h3>
                    <p>{f.desc}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        {/* ───────── Step 1: Invite the Bot ───────── */}
        <section className="site-part">
          <h2>
            <span className="site-num">1</span>
            Invite the bot to your server
          </h2>
          <p>
            Click the button below to add Jacky Music to your Discord server. You must have{" "}
            <strong>Manage Server</strong> permission on the server to invite bots.
          </p>
          {botInviteUrl && (
            <button
              type="button"
              className="btn main"
              onClick={() => window.open(botInviteUrl, "_blank")}
            >
              <Bot size={20} aria-hidden="true" />
              Add Jacky Music to Discord
              <ExternalLink size={16} aria-hidden="true" />
              <span className="sr">(opens in a new tab)</span>
            </button>
          )}

          <div className="site-well site-stack">
            <h3>Permissions and role</h3>
            <p className="soft">
              When you invite the bot, Discord will create a managed role named{" "}
              <code className="site-code">Jacky Music</code> with the following permissions:
            </p>
            <ul className="site-perms">
              {PERMISSIONS.map((perm) => {
                const Icon = perm.icon;
                return (
                  <li key={perm.name}>
                    <Icon size={18} aria-hidden="true" />
                    <div>
                      <p>{perm.name}</p>
                      <p>{perm.why}</p>
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="site-aside">
              <h4>
                <Lock size={18} aria-hidden="true" />
                Private channels
              </h4>
              <p>
                The bot can only see channels that its role has access to. If you want to use
                the bot in a <strong>private channel</strong>, you need to explicitly add the{" "}
                <code className="site-code">Jacky Music</code> role (or the bot user) to that
                channel's permission overrides. Go to{" "}
                <strong>Channel Settings &rarr; Permissions &rarr; Add members or roles</strong>{" "}
                and add the bot.
              </p>
            </div>
          </div>
        </section>

        {/* ───────── Step 2: Activate Your Server ───────── */}
        <section className="site-part">
          <h2>
            <span className="site-num">2</span>
            Activate your server
          </h2>
          <p>
            Before the bot responds to commands, you need to activate it for your server. This
            links your Discord server to the web dashboard.
          </p>
          <ol className="site-ol">
            <li>
              Sign in with Google on the{" "}
              <button type="button" onClick={() => navigate("/")} className="site-link">
                home page
              </button>
              .
            </li>
            <li>
              Click <strong>Activate Server</strong>.
            </li>
            <li>
              Enter your <strong>Discord Server ID</strong>.
              <p className="site-note" style={{ marginTop: 4 }}>
                To find it: open Discord &rarr; right-click your server name &rarr;{" "}
                <strong>Copy Server ID</strong>.
                <br />
                If you don't see this option, enable <strong>Developer Mode</strong> in
                Discord: Settings &rarr; App Settings &rarr; Advanced &rarr; Developer Mode.
              </p>
            </li>
            <li>
              Click <strong>Activate</strong> and you're done.
            </li>
          </ol>
        </section>

        {/* ───────── Step 3: Start Playing ───────── */}
        <section className="site-part">
          <h2>
            <span className="site-num">3</span>
            Start playing music
          </h2>
          <p>
            Join a voice channel in Discord, then type a command in any text channel the bot
            can see. All commands use the <code className="site-code">j!</code> prefix.
          </p>

          <div className="site-well site-stack">
            <h3>Quick start</h3>
            <ul className="site-quick">
              <CommandLine cmd="j!play lofi hip hop" desc="Search and play a song" />
              <CommandLine cmd="j!play https://youtube.com/watch?v=..." desc="Play a direct URL" />
              <CommandLine cmd="j!start" desc="Join voice and get a web dashboard session code" />
            </ul>
            <p className="soft">
              When the bot joins voice, it generates a <strong>6-character session code</strong>{" "}
              (e.g., <code className="site-code">A1B2C3</code>). Enter this code on the{" "}
              <button type="button" onClick={() => navigate("/")} className="site-link">
                home page
              </button>{" "}
              to open the web dashboard and control playback from your browser.
            </p>
          </div>
        </section>

        {/* ───────── Commands Reference ───────── */}
        <section className="site-part">
          <h2>Commands reference</h2>
          <p>
            Type <code className="site-code">j!help</code> in Discord to see all commands.
            Here's a full reference:
          </p>

          <div className="site-well site-tables">
            <CommandTable
              title="Playback"
              commands={[
                { cmd: "j!play <song>", aliases: "j!p", desc: "Play a song or add to queue (name or URL)" },
                { cmd: "j!start", aliases: "j!join", desc: "Join voice channel and get a web session code" },
                { cmd: "j!pause", desc: "Pause the current track" },
                { cmd: "j!resume", aliases: "j!unpause", desc: "Resume paused playback" },
                { cmd: "j!skip", aliases: "j!s", desc: "Skip to the next track" },
                { cmd: "j!stop", aliases: "j!leave, j!dc", desc: "Stop playback and leave voice" },
                { cmd: "j!volume <0-100>", aliases: "j!vol", desc: "Set playback volume" },
                { cmd: "j!loop", desc: "Cycle loop mode: off \u2192 track \u2192 queue" },
                { cmd: "j!nowplaying", aliases: "j!np", desc: "Show the currently playing track" },
              ]}
            />
            <CommandTable
              title="Queue"
              commands={[
                { cmd: "j!queue", aliases: "j!q", desc: "Show the current queue" },
                { cmd: "j!remove <position>", desc: "Remove a track by its position in the queue" },
                { cmd: "j!move <from> <to>", desc: "Move a track to a new position" },
                { cmd: "j!shuffle", desc: "Shuffle the queue" },
              ]}
            />
            <CommandTable
              title="Playlists"
              commands={[
                { cmd: "j!playlist save <name>", desc: "Save the current queue as a playlist" },
                { cmd: "j!playlist load <name>", desc: "Load a saved playlist into the queue" },
                { cmd: "j!playlist list", aliases: "j!pl ls", desc: "List all saved playlists" },
                { cmd: "j!playlist delete <name>", aliases: "j!pl del", desc: "Delete a saved playlist" },
              ]}
            />
            <CommandTable
              title="Other"
              commands={[
                { cmd: "j!session", desc: "Show the current web dashboard session code" },
                { cmd: "j!history", desc: "Show recent play sessions" },
                { cmd: "j!help", desc: "Show all available commands" },
              ]}
            />
          </div>
        </section>

        {/* ───────── Web Dashboard ───────── */}
        <section className="site-part">
          <h2>Web dashboard</h2>
          <p>
            The web dashboard at{" "}
            <a href="https://discord-bot-jacky-music.web.app/" className="site-link">
              discord-bot-jacky-music.web.app
            </a>{" "}
            lets you control the bot from any device with a browser. Everything syncs in real
            time — changes on the web are reflected in Discord instantly, and vice versa.
          </p>
          <p>From the dashboard you can:</p>
          <ul className="site-ul">
            <li>Play, pause, skip, seek, and adjust volume</li>
            <li>Search for songs and add them to the queue</li>
            <li>Reorder or remove queue items</li>
            <li>Save and load playlists</li>
            <li>View command history and listening history</li>
            <li>Connect or disconnect a local audio node</li>
          </ul>
        </section>

        {/* ───────── Local Audio Node ───────── */}
        <section className="site-part">
          <h2>Local audio node (optional)</h2>
          <p>
            By default, the bot uses a cloud-hosted audio engine. If you want lower latency,
            you can run the audio engine locally on your own machine. The bot stays in the
            cloud — only the audio processing runs locally, resulting in a shorter path to
            Discord's voice servers.
          </p>

          <div className="site-well site-stack">
            <h3>Setup</h3>
            <ol className="site-ol">
              <li>
                Install{" "}
                <a
                  href="https://docs.docker.com/get-docker/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="site-link"
                >
                  Docker Desktop
                </a>{" "}
                on your machine.
              </li>
              <li>
                Clone and run the setup script from{" "}
                <a
                  href="https://github.com/chlgustjr41/jacky-music-local"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="site-link"
                >
                  jacky-music-local
                </a>
                :
                <div className="site-stack">
                  <pre className="site-pre">
                    git clone https://github.com/chlgustjr41/jacky-music-local.git
                  </pre>
                  <pre className="site-pre">cd jacky-music-local && bash setup.sh</pre>
                  <p className="site-note">
                    On Windows PowerShell, use <code className="site-code">.\setup.ps1</code>{" "}
                    instead.
                  </p>
                </div>
              </li>
              <li>
                The script prints a tunnel URL and password. Connect via Discord or the web
                dashboard:
                <div className="site-stack">
                  <p className="soft">
                    <strong>Discord:</strong>{" "}
                    <code className="site-code">
                      j!localnode connect &lt;url&gt; &lt;password&gt;
                    </code>
                  </p>
                  <p className="soft">
                    <strong>Web dashboard:</strong> Click the{" "}
                    <span className="site-tag">Cloud</span> badge in the header and enter the
                    URL and password.
                  </p>
                </div>
              </li>
            </ol>
            <p className="soft">
              The local node auto-shuts down after 15 minutes of inactivity. If the connection
              drops, the bot automatically falls back to the cloud engine and will attempt to
              reconnect in the background. To permanently disconnect, use{" "}
              <code className="site-code">j!localnode disconnect</code> or the web dashboard.
            </p>
          </div>
        </section>

        {/* ───────── Troubleshooting ───────── */}
        <section className="site-part">
          <h2>Troubleshooting</h2>
          <dl className="site-well site-qa">
            {TROUBLESHOOTING.map((item) => (
              <div key={item.q}>
                <dt>{item.q}</dt>
                <dd>{item.a}</dd>
              </div>
            ))}
          </dl>
        </section>

        {/* Back button */}
        <div className="site-foot-act">
          <button type="button" className="btn" onClick={() => navigate("/")}>
            <ArrowLeft size={18} aria-hidden="true" />
            Back to Home
          </button>
        </div>
      </main>
    </div>
  );
}

/* ─── Helper components ─── */

function CommandLine({ cmd, desc }: { cmd: string; desc: string }) {
  return (
    <li>
      <code className="site-code">{cmd}</code>
      <span>{desc}</span>
    </li>
  );
}

function CommandTable({
  title,
  commands,
}: {
  title: string;
  commands: { cmd: string; aliases?: string; desc: string }[];
}) {
  // The roles restate what the elements already are: on a phone the rows are
  // laid out as a grid, and some browsers drop a table's meaning with its
  // `display`.
  return (
    <div>
      <h3>{title}</h3>
      <table className="site-table" role="table" aria-label={`${title} commands`}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">Command</th>
            <th role="columnheader" scope="col">Aliases</th>
            <th role="columnheader" scope="col">Description</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {commands.map((c) => (
            <tr key={c.cmd} role="row">
              <td role="cell">
                <code>{c.cmd}</code>
              </td>
              <td role="cell" className={c.aliases ? undefined : "site-table-none"}>
                {c.aliases || "\u2014"}
              </td>
              <td role="cell">{c.desc}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
