"""Environment-driven settings. Fail fast on missing required vars (crash-only)."""

import os
from dataclasses import dataclass


def _on(value: str | None) -> bool:
    """A switch that is on unless it is set to an off word."""
    return (value or "1").strip().lower() not in ("0", "false", "no", "off")


def _entries(value: str | None) -> tuple:
    """A comma- or newline-separated setting as its distinct entries."""
    out: list[str] = []
    for part in (value or "").replace("\n", ",").split(","):
        entry = " ".join(part.split())
        if entry and entry not in out:
            out.append(entry)
    return tuple(out)


def _tier_models(env) -> dict:
    """tier -> model id for the tiers on offer, cheapest first.

    AI_PLAYLIST_MODEL_TIERS picks which tiers the dashboard may choose
    (default: all four; an empty-looking value such as "none" offers none).
    OPENAI_MODEL_<TIER> overrides the model a tier stands for; otherwise it
    is the latest version of that family (LATEST_MODELS).
    """
    from jacky.api.playlist_curator import LATEST_MODELS
    from jacky.api.voice_actions import MODEL_TIERS

    raw = env.get("AI_PLAYLIST_MODEL_TIERS")
    wanted = (
        {t.strip().lower() for t in raw.split(",")} if raw and raw.strip()
        else set(MODEL_TIERS)
    )
    return {
        tier: (env.get(f"OPENAI_MODEL_{tier.upper()}") or LATEST_MODELS[tier]).strip()
        for tier in MODEL_TIERS
        if tier in wanted
    }


@dataclass(frozen=True)
class Settings:
    discord_token: str
    lavalink_host: str
    lavalink_port: int
    lavalink_password: str
    firebase_credentials: str
    firestore_database: str
    web_app_url: str
    health_port: int
    guardian_status_url: str
    idle_timeout_seconds: int
    empty_channel_timeout_seconds: int
    discord_client_id: str
    discord_client_secret: str
    public_control_url: str
    openai_api_key: str
    openai_stt_model: str
    openai_intent_model: str
    openai_playlist_model: str
    ai_playlist_daily_searches: int
    web_voice_daily_limit: int
    # tier name -> model id, for the tiers the dashboard may choose from.
    ai_playlist_models: dict
    # Where the track catalog's SQLite file lives. "" runs without one.
    catalog_path: str = ""
    # The embeddings model the catalog describes songs and requests with.
    openai_embedding_model: str = "text-embedding-3-small"
    # Ask the catalog before paying for a web search (CATALOG_FIRST=0: off).
    catalog_first: bool = True
    # The catalog growing on its own (jacky/catalog/grow.py).
    catalog_grow_playlists: tuple = ()
    catalog_grow_keywords: tuple = ()
    catalog_grow_interval_hours: int = 168
    catalog_grow_daily_searches: int = 2
    catalog_find_links: bool = True

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            discord_token=os.environ["DISCORD_TOKEN"],
            lavalink_host=os.environ["LAVALINK_HOST"],
            lavalink_port=int(os.environ["LAVALINK_PORT"]),
            lavalink_password=os.environ["LAVALINK_PASSWORD"],
            firebase_credentials=os.environ["FIREBASE_SERVICE_ACCOUNT_KEY"],
            firestore_database=os.environ.get("FIRESTORE_DATABASE", "discord-music-bot"),
            web_app_url=os.environ.get("WEB_APP_URL", "http://localhost:5173").rstrip("/"),
            health_port=int(os.environ.get("HEALTH_PORT", "8080")),
            guardian_status_url=os.environ.get(
                "GUARDIAN_STATUS_URL", "http://guardian:8081/status"
            ),
            idle_timeout_seconds=int(os.environ.get("IDLE_TIMEOUT_SECONDS", "300")),
            empty_channel_timeout_seconds=int(
                os.environ.get("EMPTY_CHANNEL_TIMEOUT_SECONDS", "120")
            ),
            discord_client_id=os.environ.get("DISCORD_CLIENT_ID", ""),
            discord_client_secret=os.environ.get("DISCORD_CLIENT_SECRET", ""),
            # `or` (not a .get default): compose passes optional vars through
            # as ${VAR:-}, which SETS them to an empty string, so a .get
            # default never fires. An empty base silently produced the
            # relative redirect_uri "/control/auth/callback", which Discord
            # rejects — every sign-in would fail.
            public_control_url=(
                os.environ.get("PUBLIC_CONTROL_URL")
                or "https://control.jacky-music-bot.com"
            ).rstrip("/"),
            openai_api_key=os.environ.get("OPENAI_API_KEY", ""),
            # `or` (not a .get default): compose passes ${VAR:-} as an empty
            # string, so a .get default would never fire.
            openai_stt_model=(
                os.environ.get("OPENAI_STT_MODEL") or "gpt-4o-mini-transcribe"
            ),
            openai_intent_model=(
                os.environ.get("OPENAI_INTENT_MODEL") or "gpt-4o-mini"
            ),
            openai_playlist_model=(
                os.environ.get("OPENAI_PLAYLIST_MODEL") or "gpt-4o-mini"
            ),
            # Paid web searches per server per UTC day. 0 turns web-searched
            # playlists off while leaving the free history ones working.
            ai_playlist_daily_searches=max(
                0, int(os.environ.get("AI_PLAYLIST_DAILY_SEARCHES") or "20")
            ),
            # Voice requests the dashboard's Listen button may make per
            # server per UTC day. 0 turns the button off (the Stream Deck
            # key is unaffected).
            web_voice_daily_limit=max(
                0, int(os.environ.get("WEB_VOICE_DAILY_LIMIT") or "300")
            ),
            ai_playlist_models=_tier_models(os.environ),
            catalog_path=(os.environ.get("CATALOG_PATH") or "").strip(),
            openai_embedding_model=(
                os.environ.get("OPENAI_EMBEDDING_MODEL") or "text-embedding-3-small"
            ),
            catalog_first=_on(os.environ.get("CATALOG_FIRST")),
            catalog_grow_playlists=_entries(os.environ.get("CATALOG_GROW_PLAYLISTS")),
            catalog_grow_keywords=_entries(os.environ.get("CATALOG_GROW_KEYWORDS")),
            catalog_grow_interval_hours=max(
                24, int(os.environ.get("CATALOG_GROW_INTERVAL_HOURS") or "168")
            ),
            catalog_grow_daily_searches=max(
                0, int(os.environ.get("CATALOG_GROW_DAILY_SEARCHES") or "2")
            ),
            catalog_find_links=_on(os.environ.get("CATALOG_FIND_LINKS")),
        )

    @property
    def lavalink_url(self) -> str:
        return f"http://{self.lavalink_host}:{self.lavalink_port}"
