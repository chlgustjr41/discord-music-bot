"""The track catalog (jacky/catalog/store.py) and the lookups that use it."""

import pytest

from jacky.audio.match import MUSIC, match_candidate
from jacky.audio.models import LoadResult
from jacky.audio.node import NodeError
from jacky.catalog import Catalog, open_catalog, url_key
from jacky.catalog.store import DEAD_TTL_S, QUERY_TTL_S
from tests.conftest import make_track


class Clock:
    def __init__(self):
        self.now = 1_800_000_000.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def catalog(clock):
    store = Catalog(":memory:", clock=clock)
    yield store
    store.close()


def _td(url="https://www.youtube.com/watch?v=blue", title="Blueming", artist="IU"):
    return {"title": title, "artist": artist, "url": url,
            "thumbnail": "https://img.test/a.jpg", "duration": 218}


def _song(title="Blueming", author="IU", url="https://www.youtube.com/watch?v=blue"):
    return make_track(title=title, author=author, url=url, length_ms=218_000)


def _music_match(title="Blueming", artist="IU", **kw):
    return match_candidate(title, artist, [_song(**kw)], source=MUSIC)


# ── songs and their links ────────────────────────────────────────────────


async def test_a_remembered_song_is_answered_without_a_search(catalog):
    assert await catalog.known_track("Blueming", "IU") is None
    await catalog.remember("Blueming", "아이유 IU", _td(), _music_match())
    known = await catalog.known_track("Blueming", "아이유 IU")
    assert known == _td()
    # Spelling does not matter, and neither does which name the artist goes by:
    # the music result's own performer name is an alias too.
    assert await catalog.known_track("blueming!", "아이유  iu") == _td()
    assert await catalog.known_track("Blueming", "IU") == _td()
    assert await catalog.known_track("Blueming", "Someone Else") is None


async def test_two_spellings_that_resolve_to_one_video_become_one_track(catalog):
    await catalog.add_songs([("블루밍", "아이유")], source="grow")
    await catalog.remember("Blueming", "IU", _td(), _music_match())
    assert (await catalog.stats())["tracks"] == 2
    # The Korean spelling is then resolved — to the same link.
    await catalog.remember("블루밍", "아이유", _td(), None)
    assert (await catalog.stats())["tracks"] == 1
    assert await catalog.known_track("블루밍", "아이유") == _td()
    assert await catalog.known_track("Blueming", "IU") == _td()


async def test_songs_can_be_noted_before_any_link_is_known(catalog):
    assert await catalog.add_songs(
        [("Ditto", "NewJeans"), ("Ditto", "NewJeans"), ("", "Nobody")], source="grow"
    ) == 1
    assert await catalog.add_songs([("ditto", "newjeans")], source="grow") == 0
    assert await catalog.known_track("Ditto", "NewJeans") is None


async def test_a_song_not_found_is_left_alone_for_a_while(catalog, clock):
    assert not await catalog.is_dead("Made Up", "Nobody")
    await catalog.mark_dead("Made Up", "Nobody")
    assert await catalog.is_dead("Made Up", "Nobody")
    clock.now += DEAD_TTL_S + 1
    assert not await catalog.is_dead("Made Up", "Nobody")
    # Finding it clears the mark.
    await catalog.mark_dead("Made Up", "Nobody")
    await catalog.remember("Made Up", "Nobody", _td(url="https://youtu.be/m"), None)
    assert not await catalog.is_dead("Made Up", "Nobody")


# ── "play <these words>" ─────────────────────────────────────────────────


async def test_the_answer_to_the_same_words_is_remembered_for_a_month(catalog, clock):
    assert await catalog.query_url("IU Blueming") is None
    await catalog.remember_query("IU Blueming", _td(), _music_match())
    assert await catalog.query_url("iu  blueming!") == _td()["url"]
    # Found as a song, so it is a catalog track as well.
    assert await catalog.known_track("Blueming", "IU") == _td()
    clock.now += QUERY_TTL_S + 1
    assert await catalog.query_url("IU Blueming") is None


async def test_a_played_video_is_not_filed_as_a_song(catalog):
    video = {"title": "some long mix", "artist": "Channel", "url": "https://youtu.be/mix",
             "thumbnail": "", "duration": 3600}
    await catalog.remember_query("chill mix", video, None)
    assert await catalog.query_url("chill mix") == "https://youtu.be/mix"
    assert (await catalog.stats())["tracks"] == 0


# ── what was played ──────────────────────────────────────────────────────


async def test_every_played_link_can_be_named_by_a_short_key(catalog):
    await catalog.remember("Blueming", "IU", _td(), _music_match())
    await catalog.note_play("123", {**_td(), "requestedBy": "alice"})
    key = url_key(_td()["url"])
    assert len(key) == 24
    assert await catalog.seen(key) == {
        "url": _td()["url"], "title": "Blueming", "artist": "IU",
    }
    assert await catalog.seen("0" * 24) is None
    # A link the catalog has no song for is still kept: any track can be
    # reacted to.
    await catalog.note_play("123", {"title": "x", "url": "https://soundcloud.com/a/b"})
    assert (await catalog.seen(url_key("https://soundcloud.com/a/b")))["title"] == "x"


async def test_how_a_track_ended_is_kept_as_a_signal(catalog):
    await catalog.remember("Blueming", "IU", _td(), _music_match())
    await catalog.note_end("123", _td()["url"], finished=False, position_s=12)
    await catalog.note_end("123", _td()["url"], finished=True)
    rows = catalog._all("SELECT kind, context, track_id, features FROM signals ORDER BY id")
    assert [(r["kind"], r["context"]) for r in rows] == [("skip", "12"), ("finish", "")]
    # Each row carries the reading the link was chosen on.
    assert '"source": "ytm"' in rows[0]["features"] and rows[0]["track_id"] is not None


# ── failure ──────────────────────────────────────────────────────────────


async def test_a_broken_catalog_answers_as_an_empty_one(catalog, caplog):
    catalog._db.execute("DROP TABLE urls")
    assert await catalog.known_track("Blueming", "IU") is None
    assert await catalog.remember("Blueming private words", "IU", _td(), None) is None
    assert await catalog.rejected() == set()
    assert await catalog.stats() == {}
    # ...and says so by error type only, never with what was asked for.
    assert "OperationalError" in caplog.text and "private" not in caplog.text


def test_no_path_or_an_unusable_one_means_no_catalog(tmp_path):
    assert open_catalog("") is None
    blocker = tmp_path / "file"
    blocker.write_text("x")
    assert open_catalog(str(blocker / "sub" / "catalog.db")) is None
    store = open_catalog(str(tmp_path / "new" / "catalog.db"))
    assert store is not None
    store.close()


async def test_the_file_survives_a_restart(tmp_path):
    path = str(tmp_path / "catalog.db")
    first = open_catalog(path)
    await first.remember("Blueming", "IU", _td(), _music_match())
    first.close()
    second = open_catalog(path)
    assert await second.known_track("Blueming", "IU") == _td()
    second.close()


# ── the player, with a catalog ───────────────────────────────────────────


@pytest.fixture
def with_catalog(service, catalog):
    service.catalog = catalog
    return service


async def test_a_song_is_searched_for_once(with_catalog, catalog):
    service = with_catalog
    service.node.load_results["ytmsearch:IU Blueming"] = LoadResult(
        kind="search", tracks=[_song()],
    )
    track, how = await service.find_song("Blueming", "IU")
    assert how == "title+artist" and track["url"] == _td()["url"]
    assert "requestedBy" not in track
    again, how = await service.find_song("Blueming", "IU")
    assert how == "remembered" and again["url"] == track["url"]
    assert service.node.loads == ["ytmsearch:IU Blueming"]


async def test_a_song_not_found_is_not_searched_for_again(with_catalog):
    service = with_catalog
    service.node.default_result = LoadResult(kind="empty")
    assert await service.find_song("Made Up", "Nobody") is None
    asked = len(service.node.loads)
    assert await service.find_song("Made Up", "Nobody") is None
    assert len(service.node.loads) == asked


async def test_a_lookup_that_failed_is_not_a_verdict_on_the_song(with_catalog, catalog):
    service = with_catalog
    service.node.fail_loads = True
    with pytest.raises(RuntimeError):
        await service.find_song("Blueming", "IU")
    assert not await catalog.is_dead("Blueming", "IU")


async def test_a_search_youtube_did_not_answer_does_not_mark_the_song(
    with_catalog, catalog
):
    with_catalog.node.default_result = LoadResult(kind="error", error="timed out")
    with pytest.raises(RuntimeError):
        await with_catalog.find_song("Blueming", "IU")
    assert not await catalog.is_dead("Blueming", "IU")


async def test_the_same_words_play_the_same_link_without_searching(with_catalog):
    service = with_catalog
    service.node.load_results["ytmsearch:IU Blueming"] = LoadResult(
        kind="search", tracks=[_song()],
    )
    first = await service.resolve_play("IU Blueming")
    assert first.first["info"]["uri"] == _td()["url"]
    await service.resolve_play("iu blueming")
    assert service.node.loads == ["ytmsearch:IU Blueming", _td()["url"]]


async def test_a_remembered_link_that_no_longer_loads_is_searched_for_again(with_catalog):
    service = with_catalog
    service.node.load_results["ytmsearch:IU Blueming"] = LoadResult(
        kind="search", tracks=[_song()],
    )
    await service.resolve_play("IU Blueming")
    service.node.load_results[_td()["url"]] = LoadResult(kind="empty")
    result = await service.resolve_play("IU Blueming")
    assert result.first["info"]["uri"] == _td()["url"]
    assert service.node.loads[-2:] == [_td()["url"], "ytmsearch:IU Blueming"]


async def test_plays_and_endings_reach_the_catalog(with_catalog, catalog, guild_id, sid):
    service = with_catalog
    td = {**_td(), "requestedBy": "alice"}
    await service.start_current_track(guild_id, _song(), td)
    assert await catalog.seen(url_key(td["url"])) is not None
    await service.on_player_update(guild_id, {"position": 42_000})
    await service.on_track_end(guild_id, "stopped")
    row = catalog._one("SELECT kind, context, server_id FROM signals")
    assert (row["kind"], row["context"], row["server_id"]) == ("skip", "42", sid)


async def test_where_a_song_was_skipped_is_never_guessed(
    with_catalog, catalog, guild_id, monkeypatch,
):
    service, now = with_catalog, [1000.0]
    monkeypatch.setattr("jacky.audio.player.time.monotonic", lambda: now[0])

    async def skipped():
        await service.repo.set_current_track(str(guild_id), _td())
        await service.on_track_end(guild_id, "stopped")
        return catalog._one("SELECT context FROM signals ORDER BY id DESC LIMIT 1")["context"]
    # The bot was restarted in the middle of the song: it may have played for minutes.
    assert await skipped() == ""
    # It began a moment ago, and the first report is still to come.
    await service.on_track_start(guild_id, {})
    now[0] += 3
    assert await skipped() == "3"
    # What was reported last was of the song before.
    await service.on_player_update(guild_id, {"position": 200_000})
    await service.on_track_start(guild_id, {})
    now[0] += 4
    assert await skipped() == "4"
    # Somebody jumped ahead, and what was reported last was of before that.
    await service.on_player_update(guild_id, {"position": 9_000})
    await service.seek(guild_id, 120)
    now[0] += 2
    assert await skipped() == "122"
    assert service._retry_position(guild_id) == 120_000
    await service.on_player_update(guild_id, {"position": 125_000})
    assert await skipped() == "125"


async def test_a_jump_that_was_refused_changes_nothing(with_catalog, guild_id, monkeypatch):
    service = with_catalog
    await service.on_track_start(guild_id, {})
    await service.on_player_update(guild_id, {"position": 9_000})

    async def refuse(*_args, **_kw):
        raise NodeError("no")
    monkeypatch.setattr(service.node, "update_player", refuse)
    with pytest.raises(NodeError):
        await service.seek(guild_id, 120)
    assert service._heard_s(guild_id) == 9


async def test_without_a_catalog_everything_still_works(service, guild_id):
    assert service.catalog is None
    service.node.load_results["ytmsearch:IU Blueming"] = LoadResult(
        kind="search", tracks=[_song()],
    )
    assert (await service.find_song("Blueming", "IU"))[1] == "title+artist"
    await service.start_current_track(guild_id, _song(), _td())
    await service.on_track_end(guild_id, "finished")
