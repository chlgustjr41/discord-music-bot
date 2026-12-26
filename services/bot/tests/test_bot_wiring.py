"""setup_hook wiring: the voice feature must not ship dark.

`register_control_routes(interpreter=None)` degrades every voice request to the
fallback grammar parser — silently, and invisibly from the outside. That is
exactly how the LLM interpreter shipped disabled, so it gets a test.

JackyBot.__init__ opens Firebase, so these build the instance through a thin
subclass that skips it and stubs the heavy collaborators setup_hook constructs.
"""

from types import SimpleNamespace
from typing import Any

import pytest

import jacky.api.auth_routes as auth_routes_mod
import jacky.api.control as control_mod
import jacky.core.bot as bot_mod
from jacky.config import Settings

SETTINGS_BASE = dict(
    discord_token="tok",
    lavalink_host="lavalink",
    lavalink_port=2333,
    lavalink_password="pw",
    firebase_credentials="/run/secrets/firebase.json",
    firestore_database="db",
    web_app_url="http://localhost:5173",
    health_port=8080,
    guardian_status_url="http://guardian:8081/status",
    idle_timeout_seconds=300,
    empty_channel_timeout_seconds=120,
    discord_client_id="123",
    discord_client_secret="secret",
    public_control_url="https://control.example.com",
    openai_api_key="",
    openai_stt_model="gpt-4o-mini-transcribe",
    openai_intent_model="gpt-4o-mini",
    openai_playlist_model="gpt-4o-mini",
    ai_playlist_daily_searches=20,
    web_voice_daily_limit=300,
    ai_playlist_models={"luna": "gpt-6-luna", "astra": "gpt-6.3-astra"},
)


class _Stub:
    """Accepts any construction and any attribute assignment."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        pass

    def start(self) -> None:
        pass

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        return _Stub()

    def __getattr__(self, name: str) -> Any:
        return _Stub()


class _TestBot(bot_mod.JackyBot):
    # Shadows discord.Client.user, which needs a live connection state.
    user = SimpleNamespace(id=1)

    def __init__(self, settings: Settings) -> None:  # no super(): skips Firebase
        self.settings = settings
        self.repo = _Stub()
        self.catalog = None  # what open_catalog gives with no CATALOG_PATH
        self.http_session = None
        self.node = None
        self.service = None
        self.token_store = None
        self._health_runner = None


@pytest.fixture
def captured(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Neutralise setup_hook's heavy collaborators; capture control-route kwargs."""
    calls: dict[str, Any] = {}
    monkeypatch.setattr(bot_mod.aiohttp, "ClientSession", _Stub)
    monkeypatch.setattr(bot_mod, "LavalinkNode", _Stub)
    monkeypatch.setattr(bot_mod, "SingleNodeProvider", _Stub)
    monkeypatch.setattr(bot_mod, "PlayerService", _Stub)
    monkeypatch.setattr(bot_mod, "SummonWatcher", _Stub)
    monkeypatch.setattr(bot_mod, "EXTENSIONS", [])
    monkeypatch.setattr(bot_mod, "build_app", lambda *a, **k: _Stub())

    async def _no_health(*a: Any, **k: Any) -> Any:
        return None

    monkeypatch.setattr(bot_mod, "start_health_server", _no_health)
    monkeypatch.setattr(auth_routes_mod, "register_auth_routes", lambda *a, **k: None)
    monkeypatch.setattr(
        control_mod,
        "register_control_routes",
        lambda *a, **k: calls.update(k),
    )
    return calls


async def _run(settings_overrides: dict[str, Any]) -> None:
    bot = _TestBot(Settings(**{**SETTINGS_BASE, **settings_overrides}))
    await bot.setup_hook()


@pytest.mark.asyncio
async def test_openai_key_wires_a_real_interpreter(captured: dict[str, Any]) -> None:
    await _run({"openai_api_key": "sk-test"})

    assert captured["transcriber"] is not None
    assert captured["voice_dispatcher"] is not None
    interpreter = captured["interpreter"]
    assert interpreter is not None, "voice interpretation would silently fall back"
    assert interpreter.model == "gpt-4o-mini"
    # THE SAME Announcer instance reaches both consumers — the shared 10 s
    # window across voice and key posts is exactly this identity.
    assert captured["announcer"] is not None
    assert captured["voice_dispatcher"].announcer is captured["announcer"]


@pytest.mark.asyncio
async def test_intent_model_setting_reaches_the_interpreter(
    captured: dict[str, Any],
) -> None:
    await _run({"openai_api_key": "sk-test", "openai_intent_model": "gpt-4o"})
    assert captured["interpreter"].model == "gpt-4o"


@pytest.mark.asyncio
async def test_no_openai_key_leaves_voice_unwired(captured: dict[str, Any]) -> None:
    await _run({"openai_api_key": ""})
    assert captured["interpreter"] is None
    assert captured["transcriber"] is None
    # The announcer lives OUTSIDE the OpenAI guard: a voice-off bot still has
    # a working Post to Discord key.
    assert captured["announcer"] is not None


# ── the track catalog ────────────────────────────────────────────────────


async def _run_with_catalog(overrides: dict[str, Any]) -> _TestBot:
    from jacky.catalog import Catalog

    bot = _TestBot(Settings(**{**SETTINGS_BASE, **overrides}))
    bot.catalog = Catalog(":memory:")
    await bot.setup_hook()
    return bot


async def _jobs(bot: _TestBot) -> list[str]:
    worker = bot.catalog_worker
    names = list(worker.jobs) if worker else []
    if worker:
        await worker.stop()
    bot.catalog.close()
    return names


@pytest.mark.asyncio
async def test_a_catalog_and_a_key_wire_the_whole_of_it(captured: dict[str, Any]) -> None:
    from jacky.catalog.librarian import Librarian

    bot = await _run_with_catalog({
        "openai_api_key": "sk-test",
        "catalog_grow_playlists": ("https://www.youtube.com/playlist?list=x",),
        "catalog_grow_keywords": ("K-pop",),
    })
    # Playlists ask the catalog before the web...
    builder = captured["voice_dispatcher"].playlist_builder
    assert isinstance(builder.librarian, Librarian)
    assert builder.librarian.catalog is bot.catalog
    # ...and every background job has what it needs.
    assert await _jobs(bot) == [
        "describe", "grow-playlists", "grow-keywords", "find-links", "publish-status", "song-map",
    ]
    # Keywords people add on a dashboard reach the same grower the jobs run.
    assert bot.grow_keywords.worker is bot.catalog_worker
    # The members-only list reads the same catalog.
    assert captured["catalog_listing"].catalog is bot.catalog
    assert captured["catalog_map"] is bot.catalog_map
    assert bot.catalog_map.catalog is bot.catalog
    # So do the suggestions, which want songs from several areas of the map.
    assert captured["suggestions"].catalog is bot.catalog
    bot.catalog_map.regions = {1: 2}
    assert captured["suggestions"].areas() == {1: 2}
    # Each of the four can be asked for from a dashboard.
    assert list(bot.catalog_runs.jobs.runs) == [
        "grow-playlists", "grow-keywords", "find-links", "describe",
    ]


@pytest.mark.asyncio
async def test_without_a_key_the_catalog_still_finds_links_and_reads_charts(
    captured: dict[str, Any],
) -> None:
    bot = await _run_with_catalog({
        "openai_api_key": "",
        "catalog_grow_playlists": ("https://www.youtube.com/playlist?list=x",),
        "catalog_grow_keywords": ("K-pop",),      # needs a model: not run
    })
    assert await _jobs(bot) == [
        "grow-playlists", "find-links", "publish-status", "song-map",
    ]
    assert bot.grow_keywords.grower.keywords_enabled is False
    # What it cannot do, a dashboard is told it cannot ask for.
    offered = {n for n, job in bot.catalog_runs.jobs.jobs.items() if job["available"]}
    assert offered == {"grow-playlists", "find-links"}


@pytest.mark.asyncio
async def test_catalog_first_can_be_switched_off(captured: dict[str, Any]) -> None:
    bot = await _run_with_catalog({"openai_api_key": "sk-test", "catalog_first": False})
    assert captured["voice_dispatcher"].playlist_builder.librarian is None
    # With a key, keywords can be searched even though none is configured:
    # they may be added on a dashboard at any time.
    assert await _jobs(bot) == [
        "describe", "grow-keywords", "find-links", "publish-status", "song-map",
    ]


@pytest.mark.asyncio
async def test_no_catalog_means_no_background_work(captured: dict[str, Any]) -> None:
    bot = _TestBot(Settings(**{**SETTINGS_BASE, "openai_api_key": "sk-test"}))
    await bot.setup_hook()
    assert bot.catalog_worker is None
    assert captured["voice_dispatcher"].playlist_builder.librarian is None
