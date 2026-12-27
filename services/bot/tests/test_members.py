"""/control/members — the dashboard's members-only sections. Mostly about who
is refused: everything here used to be readable by anyone."""

import datetime

import pytest
from aiohttp.test_utils import TestClient, TestServer

from jacky.api import control, members
from jacky.api.members import RENEWS
from jacky.api.tokens import SCOPE_DASHBOARD, TokenStore
from jacky.catalog import Catalog
from jacky.feedback import FeedbackHandler
from tests.conftest import FakeGuild, FakeMember
from tests.test_control_api import (  # noqa: F401 — autouse fixture
    _recognize_fake_member_lookup_errors,
)

ORIGIN = "https://dash.test"
USER = 42


class Listing:
    def __init__(self):
        self.value = ("t1", '{"tag":"t1","total":1,"tracks":[{"id":1,"title":"Secret song"}]}')

    async def read(self):
        return self.value


@pytest.fixture
def song_map():
    listing = Listing()
    listing.value = ("m1", '{"tag":"m1","regions":[{"name":"Secret region"}],"places":[]}')
    return listing


@pytest.fixture
def listing():
    return Listing()


class Suggested:
    """Stands in for state/suggestions.py."""
    def __init__(self):
        self.value = {"made": 5, "songs": [{"id": 1, "because": 2, "heard": 0, "t": "Secret"}]}
        self.seen = []

    async def read(self, server_id):
        self.asked = server_id
        return self.value

    async def renew(self, server_id, made):
        self.renewed = (server_id, made)
        return self.value

    async def saw(self, server_id, made, songs):
        self.seen.append((server_id, made, songs))


@pytest.fixture
def suggested():
    return Suggested()


@pytest.fixture
def store(service):
    return TokenStore(service.repo)


@pytest.fixture
async def web(service, guild_id, store, listing, song_map, suggested):
    from jacky.api.ratelimit import SlidingWindow
    from jacky.core.health import build_app

    guild = service.bot.get_guild(guild_id)
    # Not in voice, so not cached: Discord has to be asked.
    guild.rest_members_by_id[USER] = FakeMember(USER)
    store_ = Catalog(":memory:")
    service.bot.feedback = FeedbackHandler(store_)
    app = build_app(service.bot, service)
    control.register_control_routes(
        app, bot=service.bot, service=service, token_store=store,
        limiter=SlidingWindow(limit=1000, window_s=60),
        web_origins=(ORIGIN,), catalog_listing=listing, catalog_map=song_map,
        suggestions=suggested,
    )
    tc = TestClient(TestServer(app))
    await tc.start_server()
    yield tc
    await tc.close()


@pytest.fixture
async def token(store):
    return await store.mint(str(USER), "Ada", SCOPE_DASHBOARD)


async def call(tc, path, token=None, *, guild=None, origin=ORIGIN, method="GET", **kw):
    headers = {"Origin": origin} if origin else {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    query = {} if guild is None else {"guildId": str(guild)}
    return await tc.request(
        method, f"/control/members/{path}", headers=headers,
        params={**query, **kw.pop("params", {})}, **kw,
    )


SECTIONS = ["catalog", "map", "suggestions", "commands", "check", "ratings"]


@pytest.mark.parametrize("path", SECTIONS)
async def test_a_member_may_look(web, token, guild_id, path):
    resp = await call(web, path, token, guild=guild_id)
    assert resp.status == 200
    assert resp.headers["Access-Control-Allow-Origin"] == ORIGIN
    assert resp.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("path", SECTIONS)
async def test_everyone_else_is_refused(web, store, service, token, guild_id, path):
    stranger = await store.mint("777", "Mallory", SCOPE_DASHBOARD)
    deck = await store.mint(str(USER), "Ada")
    elsewhere = FakeGuild(999)
    service.bot.guilds.append(elsewhere)
    refused = {
        "no token": (await call(web, path, guild=guild_id), 401),
        "made up": (await call(web, path, "f" * 64, guild=guild_id), 401),
        "not a token": (await call(web, path, "x", guild=guild_id), 401),
        "a deck's token": (await call(web, path, deck, guild=guild_id), 401),
        "not in the server": (await call(web, path, stranger, guild=guild_id), 403),
        "another server": (await call(web, path, token, guild=999), 403),
        "unknown server": (await call(web, path, token, guild=5), 403),
        "no server": (await call(web, path, token), 400),
        "another website": (await call(web, path, token, guild=guild_id, origin="https://evil.test"), 403),
        "no origin": (await call(web, path, token, guild=guild_id, origin=None), 403),
    }
    for why, (resp, status) in refused.items():
        assert resp.status == status, why
        assert "Secret" not in await resp.text(), why


async def test_every_route_wants_a_sign_in(web, guild_id):
    """A route added later without the wrapper must not go unnoticed."""
    seen = set()
    for resource in web.server.app.router.resources():
        path = resource.canonical
        if not path.startswith("/control/members/"):
            continue
        for route in resource:
            if route.method == "OPTIONS":
                continue
            resp = await call(web, path.removeprefix("/control/members/"), guild=guild_id,
                              method=route.method)
            assert resp.status == 401, f"{route.method} {path}"
            seen.add(path)
    assert len(seen) == 12


async def test_the_suggestions_are_those_of_the_server_asked_for(
    web, token, guild_id, sid, suggested,
):
    resp = await call(web, "suggestions", token, guild=guild_id)
    body = await resp.json()
    assert body["made"] == 5 and body["renews"] is True and suggested.asked == sid
    suggested.value = None                  # unreadable, or no catalog
    assert (await call(web, "suggestions", token, guild=guild_id)).status == 503


async def test_a_member_can_ask_for_other_songs(web, token, guild_id, sid, suggested):
    async def renew(body):
        return await call(
            web, "suggestions/renew", token, guild=guild_id, method="POST", json=body)
    resp = await renew({"made": 5})
    assert resp.status == 200 and (await resp.json())["renews"] is True
    assert suggested.renewed == (sid, 5)
    for body in ({}, [5], *({"made": made} for made in (None, "5", True, -1, 2**60))):
        assert (await renew(body)).status == 400, body
    suggested.value = None
    assert (await renew({"made": 5})).status == 503


async def test_other_songs_can_be_asked_for_only_so_often(
    web, token, guild_id, suggested, monkeypatch,
):
    now = [1000.0]
    monkeypatch.setattr("jacky.api.ratelimit.time.monotonic", lambda: now[0])

    async def renew(made):
        resp = await call(
            web, "suggestions/renew", token, guild=guild_id, method="POST", json={"made": made})
        return resp.status
    assert await renew("not a list") == 400         # costs nothing, counts for nothing
    times, window_s = RENEWS
    assert [await renew(n) for n in range(times + 1)] == [200] * times + [429]
    assert suggested.renewed[1] == times - 1        # the last was not looked for
    assert (await call(web, "suggestions", token, guild=guild_id)).status == 200
    now[0] += window_s
    assert await renew(5) == 200


async def test_the_songs_somebody_looked_at_are_reported(web, token, guild_id, sid, suggested):
    async def saw(body):
        resp = await call(web, "suggestions/seen", token, guild=guild_id, method="POST", json=body)
        return resp.status
    assert await saw({"made": 5, "songs": [1, 2]}) == 200
    bad = [{}, [5], {"made": 5}] + [
        {"made": made, "songs": [1]} for made in (None, "5", True, 0, -1, 2**60)
    ] + [{"made": 5, "songs": songs} for songs in ([], [0], ["1"], [True], 1, [1] * 51)]
    for body in bad:
        assert await saw(body) == 400, body
    assert suggested.seen == [(sid, 5, [1, 2])]


async def test_a_dashboard_token_cannot_control_playback(web, token):
    resp = await web.post("/control/skip", headers={"Authorization": f"Bearer {token}"})
    assert resp.status == 401


async def test_a_deactivated_server_is_closed(web, service, token, guild_id, sid):
    service.repo.activated_overrides[sid] = False
    assert (await call(web, "commands", token, guild=guild_id)).status == 403


async def test_membership_is_believed_for_two_minutes_only(
    web, service, token, guild_id, monkeypatch,
):
    now = [1000.0]
    monkeypatch.setattr(members.time, "monotonic", lambda: now[0])
    assert (await call(web, "check", token, guild=guild_id)).status == 200
    service.bot.get_guild(guild_id).rest_members_by_id.pop(USER)
    assert (await call(web, "check", token, guild=guild_id)).status == 200
    now[0] += members.MEMBER_TTL_S + 1
    assert (await call(web, "check", token, guild=guild_id)).status == 403


async def test_signing_out_ends_the_token(web, token, guild_id):
    assert (await call(web, "check", token, guild=guild_id)).status == 200
    assert (await call(web, "sign-out", token, method="POST")).status == 200
    assert (await call(web, "check", token, guild=guild_id)).status == 401


async def test_a_list_already_held_is_not_sent_again(web, token, guild_id, listing):
    resp = await call(web, "catalog", token, guild=guild_id, params={"known": "t0"})
    assert (await resp.json())["tracks"][0]["title"] == "Secret song"
    resp = await call(web, "catalog", token, guild=guild_id, params={"known": "t1"})
    assert await resp.json() == {"tag": "t1", "unchanged": True}
    listing.value = None
    assert (await call(web, "catalog", token, guild=guild_id)).status == 503


async def test_the_map_is_sent_once_and_none_yet_is_no_error(web, token, guild_id, song_map):
    resp = await call(web, "map", token, guild=guild_id)
    assert (await resp.json())["regions"] == [{"name": "Secret region"}]
    resp = await call(web, "map", token, guild=guild_id, params={"known": "m1"})
    assert await resp.json() == {"tag": "m1", "unchanged": True}
    song_map.value = None
    resp = await call(web, "map", token, guild=guild_id)
    assert (resp.status, await resp.json()) == (200, {"tag": "", "regions": [], "places": []})


async def test_commands_are_shown_without_the_person_s_id_and_read_once(
    web, service, token, guild_id, sid,
):
    at = datetime.datetime(2026, 12, 21, tzinfo=datetime.UTC)
    repo = service.repo
    repo.command_rows = {sid: [
        {"id": "a1", "command": "play", "args": "IU", "user": "Bob", "userId": "523456789",
         "timestamp": at, "callCount": 2, "source": "voice", "transcript": "play IU"},
        {"id": "b2", "command": "skip"},
    ]}
    resp = await call(web, "commands", token, guild=guild_id)
    assert (await resp.json())["commands"] == [
        {"id": "a1", "command": "play", "args": "IU", "user": "Bob", "source": "voice",
         "transcript": "play IU", "callCount": 2, "timestamp": int(at.timestamp() * 1000)},
        {"id": "b2", "command": "skip", "args": "", "user": "", "source": "",
         "transcript": "", "callCount": 1, "timestamp": 0},
    ]
    await call(web, "commands", token, guild=guild_id)
    assert repo.command_reads == 1
    repo.commands_versions = {sid: 1}
    await call(web, "commands", token, guild=guild_id)
    assert repo.command_reads == 2


async def test_only_a_member_deletes_commands_and_only_named_rows(
    web, service, store, token, guild_id, sid,
):
    async def delete(who, **kw):
        return (await call(web, "commands/delete", who, guild=guild_id, method="POST", **kw)).status

    stranger = await store.mint("777", "Mallory", SCOPE_DASHBOARD)
    assert await delete(stranger, json={"all": True}) == 403
    assert await delete(None, json={"all": True}) == 401
    for bad in ({}, [], {"all": "yes"}, {"ids": []}, {"ids": ["../x"]}, {"ids": [1]}, {"ids": "a1"}):
        assert await delete(token, json=bad) == 400
    assert await delete(token, data=b"{not json") == 400
    assert getattr(service.repo, "deleted_commands", []) == []
    assert await delete(token, json={"ids": ["a1"]}) == 200
    assert await delete(token, json={"all": True}) == 200
    assert service.repo.deleted_commands == [(sid, ["a1"]), (sid, None)]


async def test_preflight_and_the_limit_per_address(web, token, guild_id, monkeypatch):
    resp = await call(web, "commands/delete", method="OPTIONS")
    assert resp.status == 204
    assert "Authorization" in resp.headers["Access-Control-Allow-Headers"]
    assert (await call(web, "catalog", method="OPTIONS", origin="https://evil.test")).status == 403
    for _ in range(members.PER_IP[0]):
        await call(web, "check", "x")
    assert (await call(web, "check", token, guild=guild_id)).status == 429


# ── ratings ──────────────────────────────────────────────────────────────

NOW = {"url": "https://youtu.be/now", "title": "Blueming", "artist": "IU"}


async def test_a_member_rates_what_is_playing_and_sees_only_their_own(
    web, store, service, token, guild_id
):
    guild = service.bot.get_guild(guild_id)
    guild.rest_members_by_id[43] = FakeMember(43)
    other = await store.mint("43", "Bob", SCOPE_DASHBOARD)
    await service.repo.update_state(str(guild_id), {"currentTrack": dict(NOW)})

    async def rate(who, verdict, on=True, url=NOW["url"]):
        resp = await call(web, "ratings/track", who, guild=guild_id, method="POST",
                          json={"url": url, "verdict": verdict, "on": on})
        assert resp.status == 200
        return await resp.json()

    said = await rate(token, "like")
    assert said["track"] == {"value": 1, "wrong": False, "unfit": False}
    assert "you like Blueming" in said["text"] and "*" not in said["text"]
    await rate(other, "dislike")
    shown = service.repo.states[str(guild_id)]["trackFeedback"]
    assert (shown["up"], shown["down"]) == (1, 1) and "Tester" not in str(shown)
    resp = await call(web, "ratings", token, guild=guild_id, params={"url": NOW["url"]})
    assert await resp.json() == {
        "track": {"value": 1, "wrong": False, "unfit": False}, "playlists": {},
    }
    # Sent twice (a retry) is still one answer; `on` False takes it back.
    await rate(token, "like")
    assert (await rate(token, "like", on=False))["track"]["value"] == 0
    gone = await rate(token, "wrong", url="https://youtu.be/other")
    assert gone["track"] is None and "no longer playing" in gone["text"]
    # The rater is who signed in, by the name they have in the server.
    row = service.bot.feedback.catalog._one("SELECT name FROM raters WHERE user_id = '43'")
    assert row["name"] == "Tester"


async def test_a_member_rates_an_ai_playlist(web, service, token, guild_id):
    sid = str(guild_id)
    await service.repo.save_ai_playlist(sid, "Kpop", {"prompt": "kpop please"})
    resp = await call(web, "ratings/playlist", token, guild=guild_id, method="POST",
                      json={"name": "Kpop", "value": 1})
    said = (await resp.json())["playlist"]
    assert said["value"] == 1 and service.repo.ai_playlists[sid]["Kpop"]["rating"]["up"] == 1
    mine = await (await call(web, "ratings", token, guild=guild_id)).json()
    assert mine == {"track": None, "playlists": {said["key"]: 1}}


@pytest.mark.parametrize("path,body", [
    ("track", None), ("track", {"url": NOW["url"], "verdict": "good", "on": True}),
    ("track", {"url": NOW["url"], "verdict": "like", "on": 1}),
    ("track", {"url": 7, "verdict": "like", "on": True}),
    ("playlist", {"name": "a/b", "value": 1}), ("playlist", {"name": "__x__", "value": 1}),
    ("playlist", {"name": "Kpop", "value": 5}), ("playlist", {"name": "Kpop", "value": True}),
])
async def test_a_malformed_rating_is_refused(web, token, guild_id, path, body):
    resp = await call(web, f"ratings/{path}", token, guild=guild_id, method="POST", json=body)
    assert resp.status == 400


async def test_a_stranger_cannot_rate(web, store, guild_id):
    stranger = await store.mint("777", "Mallory", SCOPE_DASHBOARD)
    for who, status in ((None, 401), (stranger, 403)):
        resp = await call(web, "ratings/track", who, guild=guild_id, method="POST", json={})
        assert resp.status == status
