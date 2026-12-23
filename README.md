# Jacky Music

Discord music bot with a companion web dashboard for real-time playlist
management. Users control playback from Discord (`j!` commands) or the web
app — both stay in sync through Firestore.

**Status: in production** on a home NAS since 2026-11-29 (v2, first released
2026-07-04 on a cloud VM). Current operational state:
[docs/STATUS.md](docs/STATUS.md).

## What it does

- **Plays music** in Discord voice from YouTube and SoundCloud, and looks for
  the song's own recording rather than a cover or a live clip.
- **Web dashboard** for the running session: queue, controls, search,
  playlists, leaderboard. No account needed, only the session code.
- **AI playlists** from a spoken request ("an upbeat K-pop playlist from the
  last two years"), by voice key or the dashboard's AI Listen button
  ([how](docs/architecture/AI-PLAYLISTS.md)).
- **A song catalog** that remembers which link is the right one, describes
  how songs sound, keeps each listener's 👍 / 👎, grows by itself, and draws a map of
  similar songs ([how](docs/architecture/TRACK-CATALOG.md)).
- **Hardware keys** for [Stream Deck](docs/streamdeck-control.md) and
  [Logitech MX Creative Console](docs/creative-console-control.md).

The AI features need an `OPENAI_API_KEY`; everything else works without one.

## Architecture

Crash-only Docker Compose services on one host, none of which publishes a port. State lives in
Firestore and small named volumes — never in containers — so **any
container can be killed at any instant** and the system converges back:
the bot rebuilds every live session from Firestore on startup and resumes
tracks at position.

```
                     Discord                YouTube
                        ▲                      ▲
                        │                      │ (poToken + OAuth + client order)
                    ┌───┴───┐   REST/WS   ┌────┴─────┐
                    │  bot  ├────────────►│ lavalink │◄─── poToken push
                    └───┬───┘             └────▲─────┘          │
       health ping      │        canary       │          ┌─────┴────────┐
      ┌───────────┐◄────┘◄────────────────────┘          │ token-minter │
      │ guardian  │                                      └─────▲────────┘
      └─────┬─────┘                                            │ mint
            ▼ restart / alert (Discord webhook)          ┌─────┴────────┐
   socket-proxy → Docker                                 │ pot-provider │
                                                         └──────────────┘
```

| Service | Role |
|---------|------|
| `services/bot` | Discord commands, voice, playback orchestration, the control API, AI playlists and the song catalog (one SQLite file, [ADR-0005](docs/architecture/decisions/0005-track-catalog.md)). Owns its Lavalink client (no wavelink, [ADR-0001](docs/architecture/decisions/0001-owned-lavalink-client.md)); stateless ([ADR-0003](docs/architecture/decisions/0003-crash-only-state.md)); zero watchdog code |
| `services/lavalink` | Audio engine. Plugin version templated from `.env` (drift impossible); layered YouTube auth: client ordering + poToken + OAuth |
| `services/token-minter` | Refreshes poToken/visitorData every 5.5h via pot-provider, pushes to Lavalink at runtime, persists for cold starts ([ADR-0004](docs/architecture/decisions/0004-bgutil-pot-provider.md)) |
| `pot-provider` | Stock bgutil sidecar that solves YouTube's BotGuard attestation |
| `services/guardian` | The supervisor: canary probe every 2 min → classify failures (playbooks F1–F10) → auto-restart through `socket-proxy` → Discord webhook alerts with the exact fix command |
| `socket-proxy` | Filtering proxy in front of the Docker socket: guardian may list and restart containers, and nothing else |
| `cipher` | yt-cipher sidecar: runs YouTube's player JavaScript to compute stream signatures, so player updates do not break playback |
| `cloudflared` | Outbound Cloudflare tunnel carrying the control API: hardware keys, AI Listen, and the dashboard's members-only sections (opt-in profile `control`) |

**Docs:** [Architecture](docs/architecture/ARCHITECTURE.md) ·
[Track catalog](docs/architecture/TRACK-CATALOG.md) ·
[AI playlists](docs/architecture/AI-PLAYLISTS.md) ·
[Runbook (F1–F10)](docs/operations/RUNBOOK.md) ·
[Deployment](docs/operations/DEPLOYMENT.md) ·
[NAS setup](docs/operations/NAS-SETUP.md) ·
[Dashboard deployment](PRODUCTION.md) ·
[Status](docs/STATUS.md) ·
[ADRs](docs/architecture/decisions/) ·
[Roadmap](docs/roadmap/FUTURE.md)

## Deployment

The contract on any Linux host with Docker:

```bash
git clone https://github.com/chlgustjr41/discord-music-bot.git && cd discord-music-bot
cp deploy/.env.example deploy/.env     # fill it — every variable documented inline
# place the Firebase service-account JSON at deploy/firebase-service-account.json
make up
```

Day-2 operations: `make help` lists everything —
`deploy` (pull + rebuild), `logs s=<svc>`, `restart s=<svc>`,
`reauth` (YouTube OAuth device flow, playbook F2), `test`, `lint`,
`lock` (re-pin the Python packages), `eval-search` (score the catalog's
search). The web dashboard is deployed separately: [PRODUCTION.md](PRODUCTION.md).

## Bot Commands

All commands use the `j!` prefix. A server must be activated once via the
web app (Google sign-in) before commands work.

| Playback | Queue | Playlists & Session |
|---|---|---|
| `j!play <query/URL>` — play or enqueue (YouTube/SoundCloud links only; playlist URLs expand) | `j!queue [page]` — show queue | `j!playlist save/load/delete <name>` |
| `j!pause` / `j!resume` | `j!remove <pos>` | `j!playlist list` |
| `j!skip` — next track | `j!move <from> <to>` | `j!history` — recent sessions |
| `j!stop` — disconnect, end session | `j!shuffle` | `j!session` — show dashboard code |
| `j!volume <0-100>` · `j!loop` — off→track→queue | | `j!start` — join voice, mint a session code |
| `j!nowplaying` · `j!reset` — rebuild the voice session, queue preserved | | `j!status` — bot and audio health |
| | | `j!unlink` — revoke your Stream Deck and dashboard sign-ins |

Local audio nodes (`j!localnode …`) are not part of v2 yet — see
[FUTURE.md](docs/roadmap/FUTURE.md); the `NodeProvider` seam for them
already exists.

## Web Dashboard

Joining voice generates a 6-character session code (also shown in the
bot's nickname). Anyone with the code can: see now-playing with live
progress and seek, control playback, search YouTube and queue tracks,
drag-to-reorder the queue, manage playlists, rate the playing track, give
voice commands, and view the music history and leaderboard.

Some sections are **for members of the Discord server only** and ask for a
Discord sign-in when opened: the catalog's songs, their map and the
suggestions drawn from them, the Command History, and the Log.

Queue and playback go through Firestore: the bot's snapshot listener
translates document changes into player actions. Voice commands and the
members-only sections ask the bot directly, through the tunnel, because
Firestore cannot check who is in a Discord server.

## Development

```bash
# Unit tests + lint for all three Python services
make test && make lint

# Single service, editable install
cd services/bot && pip install -e ".[dev]" && pytest

# Frontend (React + Vite)
cd frontend && npm install && npm run dev
npx tsc -b && npx vitest run

# Firestore rules, against the local emulator (needs Java)
cd firestore-tests && npm install && npm test
```

On every PR and every push to `master`, CI runs ruff, pytest, the image
builds, the dashboard's type-check and tests, and the Firestore rules tests.
Changes to `services/` or `deploy/` also get the Integration workflow, which
boots the audio stack and the guardian together (Lavalink start, token
injection, what the guardian may ask of Docker). Neither needs YouTube.

## Repository Structure

```
discord-music-bot/
├── services/            # v2 production services (see table above)
│   ├── bot/src/jacky/   #   audio/ (node, player, finding the right recording)
│   │                    #   api/ (control API, sign-in, members-only data, OpenAI)
│   │                    #   catalog/ (songs: store, describe, search, grow, map)
│   │                    #   state/ (repos, listeners) · commands/ (cogs) · core/ (wiring)
│   ├── bot/evals/       #   test set for the catalog's search
│   ├── guardian/src/guardian/  # probe / classify / act / alert / monitor / watcher
│   ├── token-minter/src/minter/
│   └── lavalink/        # application.yml.tmpl + entrypoint (env-templated)
├── deploy/              # docker-compose.yml + .env contract (secrets live on the host)
│   └── nas/             #   host firewall for a home server (docs/operations/NAS-SETUP.md)
├── streamdeck-plugin/   # Stream Deck keys (TypeScript)
├── creative-console-plugin/  # Logitech MX Creative Console keys (C#)
├── docs/                # architecture, ADRs, runbook, deployment, status, roadmap
├── frontend/            # React dashboard (Firebase Hosting)
├── firestore.rules      # What the dashboard may read and write
├── firestore-tests/     # Emulator tests for those rules
├── scripts/             # reauth-v2.sh (OAuth device flow), lock-deps.sh (pins)
└── bot/                 # LEGACY v1 — reference only; its compose file and deploy scripts are removed
```

## Firestore Data Model

```
discord-music-bot (database)
├── sessionCodes/{code}          # session code → server mapping
├── servers/{serverId}           # live playback state (the bot↔dashboard contract)
│   ├── sessionCode, currentTrack, queue[], isPlaying, isPaused
│   ├── loopMode, volume, voiceChannelId, textChannelId, seekPosition
│   ├── searchQuery → searchResults[] (dashboard search round-trip)
│   ├── trackFeedback (how many like the playing track)
│   ├── playlists/{name} · aiPlaylists/{name} · aiBuilds/ · musicHistory/
│   ├── history/ · dragStats/ · memberStats/ · growKeywords/ · catalogRuns/
│   └── commandHistory/          # no client access: the bot serves it to members
├── catalogStatus/{global|jobs}  # the catalog's size and schedule; names no song
├── presence/{code}/participants # who is looking at a dashboard
├── users/{uid}/pinnedServers    # "My Servers"
├── controlTokens/               # sign-ins, hashed; bot only
└── serverOwners/{serverId}      # activation records (isActive)
```

The songs themselves are not in Firestore: they live in the bot's catalog
file. `firestore.rules` is the authority on who may read and write what.

## License

Private project.
