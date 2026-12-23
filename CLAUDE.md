# CLAUDE.md

## Project: Jacky Music (Discord Music Bot)

### Repository Structure
- `services/bot/` — Python Discord bot v2 (`src/jacky/`): owned Lavalink client, Firestore state, j! commands, control API (`api/`), song catalog (`catalog/`, docs/architecture/TRACK-CATALOG.md); `evals/` scores the catalog's search
- `services/guardian/` — supervisor: probe/classify/act/alert (playbooks F1–F10)
- `services/token-minter/` — poToken refresh via pot-provider sidecar (ADR-0004)
- `services/lavalink/` — templated Lavalink config
- `deploy/` — docker-compose.yml + .env contract; `deploy/nas/` — host firewall for the home NAS (docs/operations/NAS-SETUP.md)
- `streamdeck-plugin/` — Stream Deck plugin (TypeScript, @elgato/streamdeck): j! session control keys via the bot's /control API (docs/streamdeck-control.md)
- `creative-console-plugin/` — Logitech MX Creative Console plugin (C#, net8.0, Logi Actions SDK): same j! session controls via the bot's /control API (docs/creative-console-control.md)
- `docs/` — architecture, ADRs, runbook, deployment, roadmap
- `bot/` — LEGACY v1 bot (replaced in production 2026-07-04). Reference only: its compose file and deploy scripts are removed — do not run it
- `frontend/` — web dashboard (React, Firebase Hosting). `firestore.rules` governs what it may read and write; `firestore-tests/` holds the emulator tests for those rules

### Commands (v2)
- `make help` — list everything
- `make test` / `make lint` — pytest + ruff over services/
- `make up` / `make logs s=<svc>` / `make restart s=<svc>` — stack ops
- Spec: `docs/superpowers/specs/2026-07-02-stability-rewrite-design.md`

#### Frontend
```bash
cd frontend
npm install
npm run dev        # Vite dev server (port 5173)
npm run build      # Production build
npm run preview    # Preview production build
npx tsc -b && npx vitest run   # Type-check and tests (not in CI)
```

### Architecture
- Firestore is the single source of truth for playlist state
- Bot and web app both read/write the same Firestore documents
- Never put catalog songs or command history where a client can read them in Firestore: they are for members of the Discord server, and only the bot can check that (`api/members.py`, `/control/members/*`)
- Song knowledge lives in the bot's SQLite catalog, not in Firestore
- Bot uses firebase-admin SDK (service account)
- Web app uses Firebase JS SDK (client-side)
- Lavalink handles audio extraction and streaming to Discord voice
- Firebase Auth (Google login) gates server activation; Discord sign-in gates the members-only dashboard sections and the hardware keys

### Path Alias
`@/*` maps to `src/*` in the frontend.

### Environment Variables
v2 stack: see `deploy/.env.example` (every variable documented inline).
Frontend: `frontend/.env` (PRODUCTION.md). Legacy v1 bot: see root `.env.example`.

### Design & Plan
- Living docs: `docs/architecture/`, `docs/operations/`, `docs/STATUS.md` — update these with the code
- `docs/superpowers/` holds dated plans and specs: history, not maintained
- Design spec: `docs/superpowers/specs/2026-07-02-stability-rewrite-design.md`
