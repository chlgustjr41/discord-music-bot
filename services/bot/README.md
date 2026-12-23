# jacky-bot

**What:** Discord-facing service — `j!` commands, voice, playback
orchestration, the control API, AI playlists and the song catalog. Zero recovery logic (guardian's job, ADR-0003).

**Status:** production.

**Run:** `pip install -e ".[dev]" && python -m jacky` · Tests: `pytest`

**Depends on:** Lavalink (REST/WS, env: LAVALINK_HOST/PORT/PASSWORD),
Firestore (source of truth), Discord gateway (DISCORD_TOKEN). Optional:
OpenAI (voice, AI playlists, describing songs), a volume for the catalog.
Every setting: `deploy/.env.example`.
Layout: `commands/` Discord handlers · `audio/` owned Lavalink client +
NodeProvider, finding the right recording · `api/` control API, Discord
sign-in, members-only data, model calls · `catalog/` the song catalog
([TRACK-CATALOG.md](../../docs/architecture/TRACK-CATALOG.md)) · `state/` Firestore repositories · `core/` wiring/lifecycle ·
`evals/` test set for the catalog's search (`make eval-search`).
