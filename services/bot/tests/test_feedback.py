"""👍 / 👎 under "Now Playing" (jacky/feedback.py) and what the catalog and
the playlist builder do with a press."""

import random

import pytest

from jacky.ai_playlist import AiPlaylistBuilder
from jacky.api.voice_actions import Action
from jacky.audio.match import MUSIC, match_candidate
from jacky.audio.models import LoadResult
from jacky.catalog import Catalog, url_key
from jacky.feedback import FeedbackHandler, feedback_view, view_for
from tests.conftest import make_track
from tests.test_ai_playlist import FakeCurator

RIGHT = "https://www.youtube.com/watch?v=right"
COVER = "https://www.youtube.com/watch?v=cover"
SERVER = "123"


def _td(url, title="Blueming", artist="IU"):
    return {"title": title, "artist": artist, "url": url, "thumbnail": "", "duration": 218}


@pytest.fixture
def catalog():
    store = Catalog(":memory:")
    yield store
    store.close()


async def _two_links(catalog):
    """A song with two links on file: a cover that scored higher, and the
    right one."""
    cover = make_track(title="Blueming", author="IU", url=COVER, length_ms=218_000)
    await catalog.remember(
        "Blueming", "IU", _td(COVER),
        match_candidate("Blueming", "IU", [cover], source=MUSIC),
    )
    await catalog.remember("Blueming", "IU", _td(RIGHT), None)
    assert (await catalog.known_track("Blueming", "IU"))["url"] == COVER


# ── the catalog's side ───────────────────────────────────────────────────


async def test_a_wrong_version_is_never_chosen_again(catalog):
    await _two_links(catalog)
    result = await catalog.feedback(SERVER, COVER, "wrong")
    assert result["ok"] and result["rejected"] and result["known"]
    assert await catalog.rejected() == {COVER}
    assert (await catalog.known_track("Blueming", "IU"))["url"] == RIGHT
    assert (await catalog.stats())["rejected"] == 1


async def test_a_confirmed_link_is_preferred_whatever_it_scored(catalog):
    await _two_links(catalog)
    await catalog.feedback(SERVER, RIGHT, "good")
    assert (await catalog.known_track("Blueming", "IU"))["url"] == RIGHT
    assert (await catalog.stats())["confirmed"] == 1


async def test_votes_are_counted_not_obeyed_one_at_a_time(catalog):
    await _two_links(catalog)
    await catalog.feedback(SERVER, COVER, "good")
    await catalog.feedback(SERVER, COVER, "good")
    result = await catalog.feedback(SERVER, COVER, "wrong")
    assert result["ok"] and not result["rejected"]
    assert await catalog.rejected() == set()
    # A tie is neither confirmed nor rejected.
    await catalog.feedback(SERVER, COVER, "wrong")
    assert (await catalog.known_track("Blueming", "IU"))["url"] == COVER
    await catalog.feedback(SERVER, COVER, "wrong")
    assert await catalog.rejected() == {COVER}


async def test_a_pasted_link_no_song_is_known_for_can_be_rejected_too(catalog):
    result = await catalog.feedback(SERVER, "https://youtu.be/pasted", "wrong")
    assert result["ok"] and result["rejected"] and not result["known"]
    assert await catalog.rejected() == {"https://youtu.be/pasted"}


async def test_a_rejected_link_is_not_the_answer_to_the_same_words(catalog):
    await catalog.remember_query("IU Blueming", _td(COVER), None)
    assert await catalog.query_url("IU Blueming") == COVER
    await catalog.feedback(SERVER, COVER, "wrong")
    assert await catalog.query_url("IU Blueming") is None


async def test_a_confirmed_answer_to_the_same_words_does_not_expire(catalog):
    from jacky.catalog.store import QUERY_TTL_S

    now = [1_800_000_000.0]
    catalog.clock = lambda: now[0]
    await catalog.remember_query("IU Blueming", _td(RIGHT), None)
    await catalog.feedback(SERVER, RIGHT, "good")
    now[0] += QUERY_TTL_S * 3
    assert await catalog.query_url("IU Blueming") == RIGHT


async def test_doesnt_fit_counts_against_the_song_for_that_request_only(catalog):
    await catalog.remember("Blueming", "IU", _td(RIGHT), None)
    assert not await catalog.was_served(SERVER, RIGHT)
    assert (await catalog.feedback(SERVER, RIGHT, "unfit")) == {
        "ok": False, "why": "no-context",
    }
    await catalog.serve(SERVER, "t_workoutmusic", "workout music", [RIGHT])
    assert await catalog.was_served(SERVER, RIGHT)
    assert not await catalog.was_served("999", RIGHT)
    result = await catalog.feedback(SERVER, RIGHT, "unfit")
    assert result["ok"] and result["label"] == "workout music"
    assert await catalog.unfit("t_workoutmusic") == {"blueming|iu"}
    assert await catalog.unfit("t_ballads") == set()
    # The link itself is untouched: right video, wrong playlist.
    assert await catalog.rejected() == set()
    assert (await catalog.known_track("Blueming", "IU"))["url"] == RIGHT


async def test_a_thumbs_up_on_a_playlist_track_is_also_a_vote_for_its_fit(catalog):
    await catalog.remember("Blueming", "IU", _td(RIGHT), None)
    await catalog.serve(SERVER, "t_kpop", "kpop", [RIGHT])
    await catalog.feedback(SERVER, RIGHT, "unfit")
    assert await catalog.unfit("t_kpop") == {"blueming|iu"}
    await catalog.feedback(SERVER, RIGHT, "good")
    assert await catalog.unfit("t_kpop") == set()


async def test_every_press_is_kept_as_a_signal_with_its_context(catalog):
    await _two_links(catalog)
    await catalog.serve(SERVER, "t_kpop", "kpop", [COVER])
    await catalog.feedback(SERVER, COVER, "wrong")
    row = catalog._one("SELECT kind, context, server_id, features FROM signals")
    assert (row["kind"], row["context"], row["server_id"]) == ("wrong", "t_kpop", SERVER)
    assert '"source": "ytm"' in row["features"]


async def test_an_unknown_verdict_does_nothing(catalog):
    assert (await catalog.feedback(SERVER, RIGHT, "delete everything")) == {
        "ok": False, "why": "unknown",
    }
    assert catalog._one("SELECT COUNT(*) FROM signals")[0] == 0


# ── the press ────────────────────────────────────────────────────────────


@pytest.fixture
async def handler(catalog):
    await _two_links(catalog)
    await catalog.note_play(SERVER, _td(COVER))
    return FeedbackHandler(catalog)


async def test_a_press_votes_and_answers_in_words(handler, catalog):
    text = await handler.record(123, 7, "wrong", url_key(COVER))
    assert "won't be picked" in text and "Blueming" in text
    assert await catalog.rejected() == {COVER}


async def test_one_person_cannot_vote_twice_the_same_way(handler, catalog):
    key = url_key(COVER)
    await handler.record(123, 7, "good", key)
    assert "already" in await handler.record(123, 7, "good", key)
    assert catalog._one("SELECT up FROM votes WHERE url = ?", COVER)["up"] == 1
    # Someone else can, and the first person may still change their mind.
    await handler.record(123, 8, "good", key)
    text = await handler.record(123, 7, "wrong", key)
    assert "stays for now" in text


async def test_a_press_on_a_track_the_catalog_never_saw_is_answered_politely(handler):
    assert "no longer" in await handler.record(123, 7, "good", "0" * 24)


async def test_doesnt_fit_without_a_playlist_says_so(handler):
    assert "wasn't chosen for a playlist" in await handler.record(
        123, 7, "unfit", url_key(COVER)
    )


async def test_doesnt_fit_names_the_request(handler, catalog):
    await catalog.serve(SERVER, "t_kpop", "kpop", [COVER])
    text = await handler.record(123, 7, "unfit", url_key(COVER))
    assert "“kpop”" in text


# ── the buttons ──────────────────────────────────────────────────────────


def _ids(view):
    return [item.custom_id for item in view.children]


async def test_the_buttons_carry_the_link_as_a_short_id():
    view = feedback_view(COVER)
    key = url_key(COVER)
    assert _ids(view) == [f"fb:good:{key}", f"fb:wrong:{key}"]
    assert view.timeout is None            # still pressable after a restart
    assert all(len(cid) <= 100 for cid in _ids(feedback_view("https://x.test/" + "a" * 500)))
    assert _ids(feedback_view(COVER, fit=True))[-1] == f"fb:unfit:{key}"


class _Bot:
    def __init__(self, catalog):
        self.catalog = catalog
        self.feedback = FeedbackHandler(catalog) if catalog else None


async def test_no_catalog_means_no_buttons(catalog):
    assert await view_for(_Bot(None), 123, _td(COVER)) is None
    assert await view_for(_Bot(catalog), 123, {"title": "no link"}) is None
    assert await view_for(_Bot(catalog), 123, None) is None


async def test_doesnt_fit_is_offered_only_on_tracks_a_playlist_served(catalog):
    bot = _Bot(catalog)
    assert len((await view_for(bot, 123, _td(COVER))).children) == 2
    await catalog.serve(SERVER, "t_kpop", "kpop", [COVER])
    assert len((await view_for(bot, 123, _td(COVER))).children) == 3
    assert len((await view_for(bot, 999, _td(COVER))).children) == 2


async def test_the_custom_id_pattern_matches_what_is_sent():
    from jacky.feedback import _CUSTOM_ID, FeedbackButton

    for cid in _ids(feedback_view(COVER, fit=True)):
        match = _CUSTOM_ID.fullmatch(cid)
        button = await FeedbackButton.from_custom_id(None, None, match)
        assert button.custom_id == cid


# ── the playlist builder honours the votes ───────────────────────────────


@pytest.fixture
async def builder(service, sid, catalog):
    """As in test_ai_playlist: the fake Lavalink answers 'ytmsearch:Artist N
    Song N' with that song, plus a second, lower-ranked link for it."""
    node = service.node
    service.catalog = catalog

    async def load_tracks(identifier):
        node.loads.append(identifier)
        if not identifier.startswith("ytmsearch:"):
            return node.default_result if "://" in identifier else LoadResult(kind="empty")
        text = identifier.removeprefix("ytmsearch:")
        artist, _, number = text.partition(" Song ")
        return LoadResult(kind="search", tracks=[
            make_track(title=f"Song {number}", author=artist,
                       url=f"https://youtu.be/s{number}", identifier=f"s{number}"),
            make_track(title=f"Song {number}", author=artist,
                       url=f"https://youtu.be/alt{number}", identifier=f"alt{number}"),
        ])

    node.load_tracks = load_tracks
    await service.repo.update_state(sid, {"voiceChannelId": "55"})
    return AiPlaylistBuilder(
        service, service.repo, FakeCurator(per_call=12),
        daily_search_cap=20, rng=random.Random(7),
    )


def _no_more_searches(builder):
    """From here on the web search fails, so a build can only draw from the
    songs the topic already has — which is what these tests are about."""
    from jacky.api.playlist_curator import CuratorError

    builder.curator.error = CuratorError("curation failed: 500")


def _create(count=12, topic="kpop"):
    return Action("create_playlist", query=topic, count=count)


def _urls(repo, sid, name):
    return [t["url"] for t in repo.ai_playlists[sid][name]["tracks"]]


async def test_a_built_playlist_is_filed_with_the_request_it_was_for(
    builder, service, sid, guild_id, catalog
):
    await builder.build(guild_id, _create())
    urls = _urls(service.repo, sid, "kpop")
    assert len(urls) == 12 and await catalog.was_served(sid, urls[0])
    result = await catalog.feedback(sid, urls[0], "unfit")
    assert result["label"] == "kpop"
    # A history playlist is nobody's idea of what fits a request.
    service.repo.music_rows = {sid: [
        {"title": "Hit", "artist": "Band", "url": "https://youtu.be/h1", "duration": 200}
    ]}
    await builder.build(guild_id, Action("create_playlist", count=1, source="history_top"))
    assert not await catalog.was_served(sid, "https://youtu.be/h1")


async def test_a_song_voted_out_of_a_topic_is_not_drawn_for_it_again(
    builder, service, sid, guild_id, catalog
):
    await builder.build(guild_id, _create())
    voted_out = _urls(service.repo, sid, "kpop")[0]
    await catalog.feedback(sid, voted_out, "unfit")
    _no_more_searches(builder)
    await builder.build(guild_id, _create(count=11))
    again = _urls(service.repo, sid, "kpop 2")
    assert len(again) == 11 and voted_out not in again


async def test_a_wrong_version_in_the_pool_is_replaced_by_the_next_best(
    builder, service, sid, guild_id, catalog
):
    await builder.build(guild_id, _create())
    first = _urls(service.repo, sid, "kpop")
    wrong = first[0]
    number = wrong.removeprefix("https://youtu.be/s")
    await catalog.feedback(sid, wrong, "wrong")
    _no_more_searches(builder)
    await builder.build(guild_id, _create())
    second = _urls(service.repo, sid, "kpop 2")
    assert wrong not in second and f"https://youtu.be/alt{number}" in second
    # Every other song was answered from the catalog: only the corrected one
    # was looked up again.
    record = service.repo.ai_playlists[sid]["kpop 2"]["log"]
    picks = [e for e in record if e["kind"] == "pick"]
    assert sum(1 for p in picks if p["how"] != "remembered") == 1


async def test_a_song_found_by_one_topic_costs_another_topic_no_lookup(
    builder, service, sid, guild_id
):
    await builder.build(guild_id, _create(topic="kpop"))
    lookups = sum(i.startswith("ytmsearch:") for i in service.node.loads)
    # A new topic: a new paid search, whose curator hands out new songs...
    builder.curator._next = 0          # ...except here it repeats the same 12.
    await builder.build(guild_id, _create(topic="girl groups"))
    assert sum(i.startswith("ytmsearch:") for i in service.node.loads) == lookups
    picks = [e for e in service.repo.ai_playlists[sid]["girl groups"]["log"]
             if e["kind"] == "pick"]
    assert len(picks) == 12 and all(p["how"] == "remembered" for p in picks)


# ── the "Now Playing" post ───────────────────────────────────────────────


class _Channel:
    def __init__(self):
        self.sent: list[dict] = []

    async def send(self, **kwargs):
        self.sent.append(kwargs)


class _NotifierBot(_Bot):
    def __init__(self, catalog):
        super().__init__(catalog)
        self.channel = _Channel()

    def get_channel(self, channel_id):
        return self.channel


async def test_now_playing_is_posted_with_buttons_when_there_is_a_catalog(catalog):
    from jacky.core.bot import ChannelNotifier

    bot = _NotifierBot(catalog)
    track = {**_td(COVER), "requestedBy": "alice"}
    assert await ChannelNotifier(bot).send(123, track=track, text_channel_id="5")
    [post] = bot.channel.sent
    assert _ids(post["view"]) == [f"fb:good:{url_key(COVER)}", f"fb:wrong:{url_key(COVER)}"]
    # Plain notices carry none.
    await ChannelNotifier(bot).send(123, text="Paused.", text_channel_id="5")
    assert "view" not in bot.channel.sent[-1]


async def test_now_playing_is_posted_as_before_without_a_catalog():
    from jacky.core.bot import ChannelNotifier

    bot = _NotifierBot(None)
    assert await ChannelNotifier(bot).send(123, track=_td(COVER), text_channel_id="5")
    assert list(bot.channel.sent[0]) == ["embed"]
