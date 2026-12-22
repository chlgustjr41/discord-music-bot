"""POST /control/web-voice — the dashboard's Listen button.

Authorised by session code rather than a Discord token, so every way of
being refused is pinned here: wrong origin, wrong code, ended session,
deactivated server, and each of the limits that ration what it can spend.
"""

import pytest
from aiohttp.test_utils import TestClient, TestServer

from jacky.api import control
from jacky.audio.player import PlayerService
from tests.conftest import FakeSettings, FakeVoice
from tests.test_control_api import FakeInterpreter, FakeTranscriber

ORIGIN = "https://dash.test"
CODE = "ABC123"
WAV = b"RIFF" + b"\x00" * 64


@pytest.fixture
def transcriber():
    return FakeTranscriber()


async def _client(service, transcriber, *, daily=300, origins=(ORIGIN,)):
    from jacky.announce import Announcer
    from jacky.api.ratelimit import SlidingWindow
    from jacky.core.health import build_app
    from jacky.voice_control import VoiceIntentDispatcher

    app = build_app(service.bot, service)
    announcer = Announcer(service, service.bot)
    control.register_control_routes(
        app, bot=service.bot, service=service, token_store=None,
        limiter=SlidingWindow(limit=1000, window_s=60),
        transcriber=transcriber,
        voice_dispatcher=VoiceIntentDispatcher(service, service.repo, announcer),
        interpreter=FakeInterpreter(), announcer=announcer,
        web_origins=origins, web_voice_daily_limit=daily,
    )
    tc = TestClient(TestServer(app))
    await tc.start_server()
    return tc


@pytest.fixture
async def web(service, sid, transcriber):
    await service.repo.update_state(sid, {"sessionCode": CODE})
    tc = await _client(service, transcriber)
    yield tc
    await tc.close()


def post(tc, *, code=CODE, origin=ORIGIN, body=WAV, ip=None, query=""):
    headers = {"Content-Type": "audio/wav"}
    if code is not None:
        headers["X-Session-Code"] = code
    if origin is not None:
        headers["Origin"] = origin
    if ip is not None:
        headers["CF-Connecting-IP"] = ip
    return tc.post("/control/web-voice" + query, data=body, headers=headers)


async def test_a_valid_session_code_runs_the_spoken_command(web, service, sid, transcriber):
    transcriber.text = "pause"
    resp = await post(web, query="?language=ko")
    assert resp.status == 200
    body = await resp.json()
    assert body["ok"] is True and body["actions"][0]["action"] == "pause"
    # The browser is allowed to read the answer...
    assert resp.headers["Access-Control-Allow-Origin"] == ORIGIN
    assert resp.headers["Vary"] == "Origin"
    # ...the clip was transcribed in the language the button asked for...
    assert transcriber.calls == [WAV] and transcriber.languages == ["ko"]
    # ...and history says where the command came from.
    sid_, command, _args, user, source, transcript = service.repo.command_log[-1]
    assert (sid_, command, user, source, transcript) == (sid, "pause", "Web voice", "voice", "pause")


class _RecordingBuilder:
    def __init__(self):
        self.started = []

    def start(self, guild_id, action):
        self.started.append(action)
        return True, "Creating kpop playlist…"


@pytest.mark.parametrize("query, expected, model", [
    ("?effort=thorough&model=astra", "thorough", "astra"),
    ("?effort=quick&language=en&model=LUNA", "quick", "luna"),
    ("", "balanced", ""),
    ("?effort=ludicrous&model=gpt-6.3-astra", "balanced", ""),
])
async def test_the_chosen_effort_and_model_reach_the_playlist_build(
    service, sid, transcriber, query, expected, model
):
    """The dropdown's value rides in on the request and is stamped onto the
    create_playlist action — never taken from what the model said."""
    from jacky.announce import Announcer
    from jacky.api.ratelimit import SlidingWindow
    from jacky.api.voice_actions import Action
    from jacky.core.health import build_app
    from jacky.voice_control import VoiceIntentDispatcher

    await service.repo.update_state(sid, {"sessionCode": CODE})
    transcriber.text = "create a new kpop playlist of 30 songs"
    interpreter = FakeInterpreter()
    interpreter.actions = [
        Action("create_playlist", query="kpop", count=30, effort="thorough", model="astra"),
        Action("volume", delta=10),
    ]
    builder = _RecordingBuilder()
    announcer = Announcer(service, service.bot)
    app = build_app(service.bot, service)
    control.register_control_routes(
        app, bot=service.bot, service=service, token_store=None,
        limiter=SlidingWindow(limit=1000, window_s=60), transcriber=transcriber,
        voice_dispatcher=VoiceIntentDispatcher(service, service.repo, announcer, builder),
        interpreter=interpreter, announcer=announcer,
        web_origins=(ORIGIN,), web_voice_daily_limit=300,
    )
    tc = TestClient(TestServer(app))
    await tc.start_server()
    try:
        resp = await post(tc, query=query)
        assert resp.status == 200
        [action] = builder.started
        assert action.effort == expected
        assert action.model == model
        assert action.prompt == "create a new kpop playlist of 30 songs"
    finally:
        await tc.close()


async def test_preflight_is_answered_only_for_the_dashboard(web):
    ok = await web.options("/control/web-voice", headers={
        "Origin": ORIGIN, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-session-code",
    })
    assert ok.status == 204
    assert ok.headers["Access-Control-Allow-Origin"] == ORIGIN
    assert ok.headers["Access-Control-Allow-Methods"] == "POST"
    assert "X-Session-Code" in ok.headers["Access-Control-Allow-Headers"]

    other = await web.options("/control/web-voice", headers={"Origin": "https://evil.test"})
    assert other.status == 403
    assert "Access-Control-Allow-Origin" not in other.headers


@pytest.mark.parametrize("origin", [None, "https://evil.test", "https://dash.test.evil.test"])
async def test_other_origins_are_refused_before_anything_else(web, transcriber, origin):
    resp = await post(web, origin=origin)
    assert resp.status == 403
    assert "Access-Control-Allow-Origin" not in resp.headers
    assert transcriber.calls == []


@pytest.mark.parametrize("code", [None, "", "abc123", "ABC12", "ABC1234", "ABC 12", "../../x"])
async def test_a_malformed_code_is_refused_without_a_lookup(web, service, transcriber, code):
    reads = []
    real = service.repo.get_state

    async def counting(sid):
        reads.append(sid)
        return await real(sid)

    service.repo.get_state = counting
    resp = await post(web, code=code)
    assert resp.status == 401 and (await resp.json()) == {"error": "unauthorized"}
    assert reads == [] and transcriber.calls == []


async def test_a_wrong_code_is_refused_and_costs_nothing(web, transcriber):
    resp = await post(web, code="ZZZ999")
    assert resp.status == 401
    assert resp.headers["Access-Control-Allow-Origin"] == ORIGIN   # readable refusal
    assert transcriber.calls == []


async def test_an_ended_session_no_longer_honours_its_code(web, service, guild_id, transcriber):
    assert (await post(web)).status == 200
    service.bot.get_guild(guild_id).voice_client = None
    resp = await post(web)
    assert resp.status == 401 and len(transcriber.calls) == 1


async def test_a_new_session_does_not_honour_the_old_code_even_briefly(
    web, service, sid, guild_id, transcriber
):
    """The code is remembered for a minute — but only for the voice
    connection it was resolved against."""
    assert (await post(web)).status == 200
    service.bot.get_guild(guild_id).voice_client = FakeVoice()      # a new session
    await service.repo.update_state(sid, {"sessionCode": "NEW456"})
    assert (await post(web)).status == 401
    assert (await post(web, code="NEW456")).status == 200
    assert len(transcriber.calls) == 2


async def test_a_deactivated_server_is_cut_off_at_once(web, service, sid, transcriber):
    assert (await post(web)).status == 200
    service.repo.activated_overrides[sid] = False
    resp = await post(web)
    assert resp.status == 401 and len(transcriber.calls) == 1


async def test_a_session_is_rationed_per_minute(web, transcriber):
    limit = control.WEB_VOICE_PER_SESSION[0]
    for n in range(limit):
        assert (await post(web, ip=f"10.0.0.{n}")).status == 200
    resp = await post(web, ip="10.0.9.9")
    assert resp.status == 429 and (await resp.json()) == {"error": "rate-limited"}
    assert len(transcriber.calls) == limit


async def test_one_address_is_rationed_whatever_code_it_tries(web, transcriber):
    limit = control.WEB_VOICE_PER_IP[0]
    for _ in range(limit):
        assert (await post(web, code="ZZZ999", ip="203.0.113.7")).status == 401
    assert (await post(web, ip="203.0.113.7")).status == 429
    # Someone else, with the right code, is unaffected.
    assert (await post(web, ip="198.51.100.2")).status == 200


async def test_code_guessing_cannot_become_a_stream_of_firestore_reads(
    web, service, transcriber
):
    """Lookups for codes not already resolved are capped across ALL callers,
    and a session already in use keeps working through the flood."""
    assert (await post(web, ip="198.51.100.2")).status == 200       # resolved + remembered
    reads = []
    real = service.repo.get_state

    async def counting(sid):
        reads.append(sid)
        return await real(sid)

    service.repo.get_state = counting
    budget = control.WEB_VOICE_LOOKUPS[0]
    for n in range(budget + 25):
        resp = await post(web, code=f"G{n:05d}"[:6].upper(), ip=f"10.{n // 250}.{n % 250}.1")
        assert resp.status == 401
    assert len(reads) <= budget
    reads.clear()
    assert (await post(web, ip="198.51.100.3")).status == 200       # still served


async def test_the_daily_limit_bounds_what_a_session_can_spend(service, sid, transcriber):
    await service.repo.update_state(sid, {"sessionCode": CODE})
    tc = await _client(service, transcriber, daily=2)
    try:
        assert (await post(tc)).status == 200
        assert (await post(tc)).status == 200
        resp = await post(tc)
        assert resp.status == 429 and (await resp.json()) == {"error": "daily-limit"}
        assert len(transcriber.calls) == 2
    finally:
        await tc.close()


async def test_the_button_can_be_switched_off(service, sid, transcriber):
    await service.repo.update_state(sid, {"sessionCode": CODE})
    tc = await _client(service, transcriber, daily=0)
    try:
        resp = await post(tc)
        assert resp.status == 503 and (await resp.json()) == {"error": "voice-disabled"}
        assert transcriber.calls == []
    finally:
        await tc.close()


async def test_empty_and_oversized_clips_get_the_same_answers_as_the_key(web, transcriber):
    empty = await post(web, body=b"")
    assert empty.status == 400 and (await empty.json()) == {"error": "no-audio"}
    big = await post(web, body=b"x" * (control.VOICE_MAX_BYTES + 1))
    assert big.status == 413
    assert empty.headers["Access-Control-Allow-Origin"] == ORIGIN
    assert transcriber.calls == []


# ── where the dashboard learns the address ───────────────────────────────


class _Settings(FakeSettings):
    openai_api_key = "sk-test"
    web_voice_daily_limit = 300
    public_control_url = "https://control.test"


def test_the_address_is_published_only_when_the_button_can_work(service):
    service.settings = _Settings()
    assert service.web_voice_url() == "https://control.test/control/web-voice"
    service.settings.openai_api_key = ""
    assert service.web_voice_url() is None
    service.settings.openai_api_key = "sk-test"
    service.settings.web_voice_daily_limit = 0
    assert service.web_voice_url() is None
    service.settings = FakeSettings()           # settings that predate the feature
    assert service.web_voice_url() is None


def test_the_offered_model_tiers_are_published_with_the_address(service):
    service.settings = _Settings()
    service.settings.ai_playlist_models = {"luna": "gpt-6-luna", "astra": "gpt-6.3-astra"}
    assert service.web_voice_models() == ["luna", "astra"]
    service.settings.openai_api_key = ""          # no button, so nothing to offer
    assert service.web_voice_models() == []
    service.settings = _Settings()                # settings that predate the option
    assert service.web_voice_models() == []


async def test_a_new_session_publishes_the_address(service, sid, guild_id):
    assert isinstance(service, PlayerService)
    service.settings = _Settings()
    guild = service.bot.get_guild(guild_id)
    channel = guild.add_voice_channel(77)
    await service.begin_session(guild, channel)
    state = await service.repo.get_state(sid)
    assert state["webVoiceUrl"] == "https://control.test/control/web-voice"


def test_the_members_address_needs_a_discord_sign_in(service):
    service.settings = _Settings()
    service.settings.discord_client_id = "1"
    service.settings.discord_client_secret = "s"
    assert service.members_url() == "https://control.test/control/members"
    service.settings.discord_client_secret = ""
    assert service.members_url() is None
    service.settings = FakeSettings()
    assert service.members_url() is None
