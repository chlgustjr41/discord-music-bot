"""The request's conditions, from the words to the finished playlist.

REGRESSIONS holds requests people really made that came back wrong. The first:
"K-pop idols that have been released in the last six months" was shortened to
"K-pop idols", answered from an earlier undated search, and delivered twenty
songs from 1997 to 2024.
"""

import random

import pytest

from jacky import ai_playlist
from jacky.ai_playlist import STORE_CHECKS_MAX, AiPlaylistBuilder, BuildError
from jacky.api.catalog_models import ModelError
from jacky.api.playlist_curator import Candidate, CuratorError, CuratorResult, parse_candidates
from jacky.api.song_facts import Facts, StoreBusy
from jacky.api.voice_actions import Action
from jacky.audio.models import LoadResult
from jacky.catalog.librarian import PICKED, CatalogAnswer
from jacky.catalog.retrieve import PlaylistQuery
from jacky.catalog.store import Catalog
from jacky.playlist_guard import (
    Guard,
    conditions_key,
    grounded,
    mentions_time,
    released_span,
    spoken_window,
)
from tests.conftest import make_track

TODAY = "2026-12-22"
NOW = 1_797_914_195.0           # 2026-12-22 04:36 UTC, when it went wrong
SIX_MONTHS = PlaylistQuery(date_from="2026-06-22", date_to=TODAY, genres=("k-pop",))


def _entry(title, artist="Act", released="", **over):
    return {"title": title, "artist": artist, "released": released, "track": None,
            "dead": False, "served": 0, **over}


# ── reading a period off the words ───────────────────────────────────────


@pytest.mark.parametrize("said, start", [
    ("Create a playlist of K-pop idols that have been released in the last six months.",
     "2026-06-22"),
    ("K-pop songs that has been released last two months", "2026-10-22"),
    ("Create a K-pop playlist of last three months released songs.", "2026-09-22"),
    ("songs from the past 10 days", "2026-12-12"),
    ("rock from the last 2 years", "2024-12-22"),
    ("최근 3개월 발라드", "2026-09-22"),
    ("Create a K-pop playlist of female idols that are recent.", "2026-09-23"),
    ("최신 케이팝", "2026-09-23"),
])
def test_a_period_said_outright_is_worked_out_by_the_calendar(said, start):
    assert spoken_window(said, TODAY) == (start, TODAY)


@pytest.mark.parametrize("said", [
    "create a new kpop playlist of 30 songs",
    "K-pop but not from the last two years",
    "songs older than the last 5 years",
    "The Last Six by Months",
    "",
])
def test_no_period_is_made_up(said):
    assert spoken_window(said, TODAY) is None


def test_a_month_ends_when_it_ends():
    assert spoken_window("the last six months", "2026-08-31") == ("2026-02-28", "2026-08-31")
    assert spoken_window("the last one year", "2028-02-29") == ("2027-02-28", "2028-02-29")


def test_words_about_time_are_noticed_but_new_playlist_is_not_one():
    for said in ("recent K-pop", "2010s ballads", "songs from this year", "최신 노래",
                 "what is on the charts", "last month"):
        assert mentions_time(said), said
    for said in ("create a new kpop playlist", "sad piano music", "케이팝 플레이리스트"):
        assert not mentions_time(said), said


def test_the_same_conditions_are_one_key_and_a_running_period_stays_itself():
    assert conditions_key(PlaylistQuery(genres=("k-pop",), languages=("ko",)), TODAY) == ""
    today = conditions_key(SIX_MONTHS, TODAY)
    tomorrow = conditions_key(
        PlaylistQuery(date_from="2026-06-23", date_to="2026-12-23"), "2026-12-23")
    assert today and today == tomorrow
    assert today != conditions_key(PlaylistQuery(performer="female"), TODAY)


# Readings a real model gave (gpt-4o-mini, 2026-12-22).


def test_a_condition_nobody_stated_is_not_held_against_a_song():
    read = PlaylistQuery(genres=("k-pop",), performer="female")
    assert grounded(read, "K-pop idols released in the last six months").performer == ""
    assert grounded(read, "K-pop female idols that are recent").performer == "female"
    assert grounded(read, "걸그룹 노래").performer == "female"
    assert grounded(read, "boy groups and girl groups").performer == ""
    assert grounded(PlaylistQuery(performer="male"), "2010s boy group songs").performer == "male"


def test_a_language_that_was_named_is_checked_and_a_scene_is_not_one():
    read = PlaylistQuery(genres=("k-pop", "ballad"), languages=("ko",))
    assert Guard(grounded(read, "Korean ballad songs"), today=TODAY).languages == ("ko",)
    assert Guard(grounded(read, "K-pop ballads"), today=TODAY).languages == ()


async def test_recent_is_three_months_whatever_the_model_reads(make, service, sid, guild_id):
    parser = Parser(PlaylistQuery(date_from="2023-09-23", genres=("k-pop",)))
    old = [Candidate(f"New {n}", f"Act {n}", released="2025-05-01") for n in range(50, 60)]
    fits = [_new(n, month=11) for n in range(1, 7)]
    await make(Search([*old, *fits]), parser=parser).build(guild_id, _ask("recent K-pop"))
    assert _names(_only(service, sid)) == {f"New {n}" for n in range(1, 7)}


async def test_the_latest_by_an_artist_may_be_older_than_three_months(
    make, service, sid, guild_id
):
    parser = Parser(PlaylistQuery(artists=("Act 1",), date_from="2026-09-23"))
    song = Candidate("New 1", "Act 1", released="2025-02-01")
    outcome = await make(Search([song], []), parser=parser).build(
        guild_id, _ask("the latest songs by Act 1", "Act 1", count=1))
    assert outcome.tracks == 1


# ── the checks, one song at a time ───────────────────────────────────────


def test_what_a_release_date_may_mean():
    assert [str(d) for d in released_span("2026-02")] == ["2026-02-01", "2026-02-28"]
    assert [str(d) for d in released_span(2026)] == ["2026-01-01", "2026-12-31"]
    for junk in ("", None, "2026-13", "2026-02-30", "last week", 26, True):
        assert released_span(junk) is None


@pytest.mark.parametrize("released, facts, why", [
    ("2026-07-01", {}, None),
    ("2026-08", {}, None),                                # the whole month is inside
    ("2018-06-15", {}, "date"),
    ("2026", {}, "no-date"),                              # some of 2026 is, some is not
    ("", {}, "no-date"),
    ("", {"release_date": "2026-07-01"}, None),
    ("2026-07-01", {"release_date": "2018-06-15"}, "date"),    # the two must agree
    ("2018-06-15", {"release_date": "2026-07-01"}, "date"),    # a re-release is old
    ("2026-07-01", {"year": 2019}, None),                 # a recollected year counts…
    ("", {"year": 2019}, "date"),                         # …only with nothing better
    ("2027-03-01", {}, "unreleased"),
])
def test_a_song_must_be_shown_to_be_from_the_period(released, facts, why):
    problem = Guard(SIX_MONTHS, today=TODAY).problem(_entry("Song", released=released), facts)
    assert (problem and problem[0]) == why


def test_without_a_period_an_undated_song_is_fine():
    assert Guard(PlaylistQuery(genres=("k-pop",)), today=TODAY).problem(_entry("Song")) is None


def test_who_and_which_language():
    guard = Guard(PlaylistQuery(performer="female", exclude_artists=("BLACKPINK",)), today=TODAY)
    assert guard.problem(_entry("HUNTER", "KEY", performer="male"))[0] == "performer"
    assert guard.problem(_entry("Jump", "BLACKPINK 블랙핑크"))[0] == "excluded"
    assert guard.problem(_entry("Hot", "LE SSERAFIM", performer="female")) is None
    assert guard.problem(_entry("Duet", "Two People", performer="mixed")) is None
    assert guard.problem(_entry("Unknown", "Someone")) is None

    ballads = Guard(PlaylistQuery(genres=("ballad",), languages=("ko",)), today=TODAY)
    assert ballads.problem(_entry("Hello", "Adele", language="en"))[0] == "language"
    assert ballads.problem(_entry("Hello", "Adele"), {"language": "en"})[0] == "language"
    # K-pop is a scene, not a language: one sung in English is still K-pop.
    kpop = Guard(PlaylistQuery(genres=("k-pop",), languages=("ko",)), today=TODAY)
    assert kpop.problem(_entry("Perfect Night", "LE SSERAFIM", language="en")) is None


def test_a_misheard_artist_cannot_empty_the_playlist():
    found = [_entry(f"Song {n}", "아일릿 ILLIT") for n in range(5)]
    guard = Guard(PlaylistQuery(artists=("Aileet",)), today=TODAY)
    guard.survey(found)
    assert guard.problem(found[0]) is None and guard.rules() == []
    # A name that most of the songs bear is right, and strays are caught.
    guard = Guard(PlaylistQuery(artists=("ILLIT", "아일릿")), today=TODAY)
    guard.survey([*found, _entry("Other", "Someone")])
    assert guard.problem(_entry("Other", "Someone"))[0] == "artist"


def test_repeats_and_an_artists_third_song():
    guard = Guard(today=TODAY)
    guard.accept(_entry("Magnetic", "ILLIT"))
    assert guard.problem(_entry("Magnetic (Original Version)", "아일릿 ILLIT"))[0] == "duplicate"
    assert guard.problem(_entry("Magnetic", "Someone Else")) is None
    guard.accept(_entry("Cherish", "ILLIT"))
    assert guard.crowded(_entry("Jellyous", "ILLIT"))
    asked = Guard(PlaylistQuery(artists=("ILLIT",)), today=TODAY)
    for n in range(5):
        asked.accept(_entry(f"Song {n}", "ILLIT"))
    assert not asked.crowded(_entry("Another", "ILLIT"))


def test_a_period_is_filled_from_all_of_it():
    entries = [_entry(f"Dec {n}", released=f"2026-12-{n:02d}") for n in range(1, 21)]
    entries += [_entry(f"{m}", released=f"2026-{m:02d}-15") for m in (7, 8, 9, 10, 11)]
    entries.append(_entry("undated"))
    order = Guard(SIX_MONTHS, today=TODAY).spread(entries, lambda e: {})
    assert {"7", "8", "9", "10"} <= {e["title"] for e in order[:6]}
    assert order[-1]["title"] == "undated" and len(order) == len(entries)


def test_the_searchs_own_facts_are_read_and_bounded():
    [song] = parse_candidates({"songs": [
        {"title": "A", "artist": "B", "reason": "", "released": "2026-07-01",
         "performer": "female", "language": "KO"}]})
    assert (song.released, song.performer, song.language) == ("2026-07-01", "female", "ko")
    [song] = parse_candidates({"songs": [
        {"title": "A", "artist": "B", "released": "yesterday", "performer": 7,
         "language": "Korean"}]})
    assert (song.released, song.performer, song.language) == ("", "", "")


# ── the whole build ──────────────────────────────────────────────────────

# From the playlist that went wrong: title, artist, when it really came out.
OLD_HITS = [
    ("DDU-DU DDU-DU", "BLACKPINK", "2018-06-15"), ("DALLA DALLA", "ITZY", "2019-02-12"),
    ("FIESTA", "IZ*ONE", "2020-02-17"), ("Hug", "TVXQ!", "2004-01-14"),
    ("plot twist", "TWS", "2024-01-22"), ("Heartbeat", "2PM", "2009-11-03"),
    ("Fire", "2NE1", "2009-07-08"), ("I'm Your Girl", "S.E.S.", "1997-11-28"),
]


def _new(n, month=None, **over):
    return Candidate(f"New {n}", f"Act {n}", f"why {n}",
                     released=f"2026-{month or 7 + n % 6:02d}-{1 + n % 20:02d}", **over)


class Search:
    """Answers each call with the next list of songs; then with nothing new."""

    def __init__(self, *answers):
        self.answers, self.calls, self.error = list(answers), [], None

    async def curate(self, topic, **kwargs):
        self.calls.append({"topic": topic, **kwargs})
        if self.error:
            raise self.error
        songs = self.answers.pop(0) if self.answers else [_new(1)]
        return CuratorResult(list(songs), 1, note="Chosen.", model="m")


class Parser:
    def __init__(self, query=None, error=None):
        self.query, self.error, self.calls = query, error, []

    async def parse(self, **kwargs):
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return self.query


class Store:
    def __init__(self, dates=None, error=None):
        self.dates, self.error, self.calls = dates or {}, error, []

    async def lookup(self, title, artist):
        self.calls.append(title)
        if self.error:
            raise self.error
        day = self.dates.get(title)
        return Facts(int(day[:4]), day, "K-Pop", 200) if day else None


class Shelf:
    """A librarian that offers `numbers`, new songs the catalog knows."""

    def __init__(self, numbers):
        self.numbers, self.calls = numbers, []

    async def ask(self, **kwargs):
        self.calls.append(kwargs)
        return CatalogAnswer(PICKED, picks=[
            {"title": f"New {n}", "artist": f"Act {n}", "reason": "known"} for n in self.numbers
        ], size=100, matched=len(self.numbers), considered=len(self.numbers))


@pytest.fixture
async def make(service, sid):
    """Builds a builder whose YouTube has every song, under a link that is
    the song's own name."""
    async def load_tracks(identifier):
        service.node.loads.append(identifier)
        if service.node.fail_loads:
            raise RuntimeError("down")
        kind, _, text = identifier.partition(":")
        if kind != "ytmsearch":
            return LoadResult(kind="empty") if kind == "ytsearch" else service.node.default_result
        for song in known:
            if text == f"{song.artist} {song.title}":
                return LoadResult(kind="search", tracks=[make_track(
                    title=song.title, author=song.artist,
                    url=f"https://youtu.be/{abs(hash(text))}", identifier=text)])
        return LoadResult(kind="empty")

    known = [Candidate(t, a) for t, a, _ in OLD_HITS] + [_new(n) for n in range(1, 200)]
    service.node.load_tracks = load_tracks
    await service.repo.update_state(sid, {"voiceChannelId": "55"})

    def _make(search, **over):
        return AiPlaylistBuilder(
            service, service.repo, search, clock=lambda: NOW, rng=random.Random(3), **over)
    return _make


def _ask(prompt, topic="K-pop idols", count=6, **over):
    return Action("create_playlist", query=topic, prompt=prompt, count=count, **over)


def _only(service, sid):
    [saved] = service.repo.ai_playlists[sid].values()
    return saved


def _names(saved):
    return {t["title"] for t in saved["tracks"]}


def _log(saved, kind):
    return [e for e in saved["log"] if e["kind"] == kind]


OLD = [Candidate(t, a, "a classic", released=d) for t, a, d in OLD_HITS]
SIX = "Create a playlist of K-pop idols that have been released in the last six months."

REGRESSIONS = [
    # (what was said, the topic made of it, what a parser that misses the
    # period reads — the worst case)
    (SIX, "K-pop idols"),
    ("Create a K-pop playlist of last three months released songs.", "K-pop"),
    ("Create a playlist of K-pop songs that has been released last two months.",
     "K-pop songs that has been released last two months"),
]


@pytest.mark.parametrize("prompt, topic", REGRESSIONS)
@pytest.mark.parametrize("parser", [
    Parser(PlaylistQuery(genres=("k-pop",))), Parser(error=ModelError("down")), None,
])
async def test_a_dropped_period_no_longer_brings_old_songs(
    make, service, sid, guild_id, prompt, topic, parser
):
    # First the undated request, which fills a pool with old hits…
    search = Search(OLD, [*OLD, *(_new(n, month=12) for n in range(1, 15))])
    builder = make(search, parser=Parser(PlaylistQuery(genres=("k-pop",))))
    await builder.build(guild_id, _ask(f"Create a playlist of {topic.split(' songs')[0]}.",
                                       topic.split(" songs")[0], effort="thorough"))
    service.repo.ai_playlists.clear()
    # …then the one with a period, even when the model reading it fails.
    builder.parser = parser
    await builder.build(guild_id, _ask(prompt, topic, effort="thorough"))
    saved = _only(service, sid)
    assert len(search.calls) == 2                       # searched anew
    assert len(saved["tracks"]) == 6 and saved["shortfall"] == ""
    assert not _names(saved) & {t for t, _, _ in OLD_HITS}
    assert saved["basis"] == ["web"]
    assert any("Released from" in r for r in search.calls[1]["requirements"])
    assert search.calls[1]["today"] == TODAY


async def test_a_failing_song_is_replaced_by_the_next_candidate(make, service, sid, guild_id):
    search = Search([*OLD, *(_new(n) for n in range(1, 7))])
    outcome = await make(search, parser=Parser(SIX_MONTHS)).build(guild_id, _ask(SIX))
    saved = _only(service, sid)
    assert outcome.tracks == 6 and len(search.calls) == 1
    assert _names(saved) == {f"New {n}" for n in range(1, 7)}
    [check] = _log(saved, "check") or [{"missing": 0}]
    assert check["missing"] == 0


async def test_too_few_songs_is_a_short_playlist_that_says_so(
    make, service, sid, guild_id
):
    search = Search([*OLD, _new(1), _new(2)], [_new(3), _new(2)])
    outcome = await make(search, parser=Parser(SIX_MONTHS)).build(guild_id, _ask(SIX, count=10))
    saved = _only(service, sid)
    # One more search was made, told what it already gave, and no third.
    assert len(search.calls) == 2 and "Act 1 - New 1" in search.calls[1]["avoid"]
    assert _names(saved) == {"New 1", "New 2", "New 3"} and saved["requestedCount"] == 10
    assert (outcome.tracks, outcome.requested) == (3, 10)
    assert saved["shortfall"] == outcome.shortfall == (
        "Left out: 8 released outside the period asked for (2026-06-22 to 2026-12-22)."
    )
    assert saved["stats"]["rejected"] == 8
    why = {e["candidate"]["title"]: (e["why"], e["detail"]) for e in _log(saved, "skip")}
    assert why["DDU-DU DDU-DU"] == ("date", "released 2018-06-15")
    [check] = _log(saved, "check")
    assert check["missing"] == 7 and check["rejected"] == {"date": 8}
    live = service.repo.ai_builds[sid][-1]
    assert (live["status"], live["shortfall"]) == ("done", saved["shortfall"])
    assert live["steps"][-1]["title"].startswith("Saved as “K-pop idols” — 3 of 10 songs")


async def test_the_channel_is_told_when_it_came_out_short(make, service, sid, guild_id):
    said = []

    async def send(_guild, **kwargs):
        if "AI playlist" in str(kwargs.get("text")):
            said.append((kwargs["text"], kwargs.get("error", False)))

    service.notifier.send = send
    await make(Search([_new(1)], []), parser=Parser(SIX_MONTHS))._run(guild_id, _ask(SIX))
    [(text, error)] = said
    assert "1 of 6 tracks" in text and "came out short" in text and not error


async def test_nothing_that_fits_at_all_says_why(make, service, sid, guild_id):
    with pytest.raises(BuildError, match="none of the songs found met the request"):
        await make(Search(OLD, OLD), parser=Parser(SIX_MONTHS)).build(guild_id, _ask(SIX))


async def test_a_failed_second_search_costs_nothing_that_was_found(
    make, service, sid, guild_id
):
    search = Search([_new(1), _new(2)])
    builder = make(search, parser=Parser(SIX_MONTHS))
    first = search.curate

    async def once(topic, **kwargs):
        if search.calls:
            search.error = CuratorError("curation failed: 500")
        return await first(topic, **kwargs)

    search.curate = once
    outcome = await builder.build(guild_id, _ask(SIX))
    assert outcome.tracks == 2 and outcome.shortfall


async def test_an_outage_is_named_and_not_searched_around(make, service, sid, guild_id):
    search = Search([_new(n) for n in range(1, 30)])
    builder = make(search, parser=Parser(SIX_MONTHS))
    find = service.find_song

    async def two_then_down(title, artist):
        if len(service.node.loads) >= 2:
            service.node.fail_loads = True
        return await find(title, artist)

    service.find_song = two_then_down
    outcome = await builder.build(guild_id, _ask(SIX))
    assert 0 < outcome.tracks < 6 and len(search.calls) == 1
    assert "stopped working" in outcome.shortfall


async def test_a_build_gives_up_quickly_when_youtube_does_not_answer(
    make, service, sid, guild_id
):
    """The outage of 2026-12-22: every search answered with an error."""
    async def unanswered(identifier):
        return LoadResult(kind="error", error="timed out")

    search = Search([_new(n) for n in range(1, 60)])
    builder = make(search, parser=Parser(PlaylistQuery(genres=("k-pop",))))
    asked = []
    find = service.find_song

    async def counted(title, artist):
        asked.append(title)
        return await find(title, artist)

    service.find_song = counted
    service.node.load_tracks = unanswered
    with pytest.raises(BuildError, match="YouTube isn't answering"):
        await builder.build(guild_id, _ask("Create a playlist of K-pop idols.", count=20))
    assert len(asked) <= 6 and len(search.calls) == 1
    # What the search found is kept for the next try, none of it as missing.
    (pool,) = service.repo.topic_pools.values()
    assert pool["entries"] and not any(e["dead"] for e in pool["entries"])


async def test_lookups_are_spaced_out(make, service, sid, guild_id, monkeypatch):
    monkeypatch.setattr(ai_playlist, "LOOKUP_PAUSE_S", 1.0)
    builder = make(Search([_new(n) for n in range(1, 30)]), parser=Parser(SIX_MONTHS))
    pauses = []

    async def sleep(seconds):
        pauses.append(seconds)

    builder.sleep = sleep
    outcome = await builder.build(guild_id, _ask(SIX))
    # Six songs, three at a time: one pause between, none before or after.
    assert outcome.tracks == 6 and pauses == [1.0]


async def test_the_same_words_share_a_pool_and_other_words_do_not(
    make, service, sid, guild_id
):
    songs = [_new(n) for n in range(1, 61)]
    search = Search(songs, songs, songs)
    builder = make(search, parser=Parser(PlaylistQuery(genres=("k-pop",))))
    await builder.build(guild_id, _ask("Create a playlist of K-pop idols."))
    await builder.build(guild_id, _ask("create a playlist of K-pop idols"))
    assert len(search.calls) == 1
    await builder.build(guild_id, _ask("Create a playlist of K-pop idols that can rap."))
    assert len(search.calls) == 2


async def test_a_request_about_time_leaves_no_pool(make, service, sid, guild_id):
    songs = [_new(n) for n in range(1, 61)]
    search = Search(songs, songs)
    builder = make(search, parser=Parser(SIX_MONTHS))
    await builder.build(guild_id, _ask(SIX))
    await builder.build(guild_id, _ask(SIX))
    assert len(search.calls) == 2 and service.repo.__dict__.get("topic_pools", {}) == {}


@pytest.fixture
def catalog(service):
    store = Catalog(":memory:")
    store.clock = lambda: NOW
    service.catalog = store
    yield store
    store.close()


async def test_the_store_overrules_the_search_about_a_date_and_is_remembered(
    make, service, sid, guild_id, catalog
):
    # The search says an old song is new; the store knows better.
    liar = Candidate("Fire", "2NE1", "new!", released="2026-07-08")
    store = Store({"Fire": "2009-07-08", "New 1": "2026-07-03"})
    search = Search([liar, *(_new(n) for n in range(1, 4))], [])
    await make(search, parser=Parser(SIX_MONTHS), facts=store).build(guild_id, _ask(SIX, count=4))
    saved = _only(service, sid)
    assert _names(saved) == {"New 1", "New 2", "New 3"}
    [check] = _log(saved, "check")
    assert check["confirmed"] == 1 and check["rejected"] == {"date": 1}
    [facts] = await catalog.facts([("Fire", "2NE1")])
    assert facts["release_date"] == "2009-07-08"
    # Known now: the next build does not ask again.
    store.calls.clear()
    search.answers = [[liar, _new(1)], []]
    await make(search, parser=Parser(SIX_MONTHS), facts=store).build(guild_id, _ask(SIX, count=2))
    assert "Fire" not in store.calls and "New 1" not in store.calls


async def test_a_store_that_refuses_is_not_asked_again_and_costs_no_song(
    make, service, sid, guild_id, catalog
):
    store = Store(error=StoreBusy())
    outcome = await make(
        Search([_new(n) for n in range(1, 30)]), parser=Parser(SIX_MONTHS), facts=store,
    ).build(guild_id, _ask(SIX, count=12))
    assert outcome.tracks == 12 and len(store.calls) <= 3


async def test_the_store_is_asked_a_bounded_number_of_times(
    make, service, sid, guild_id, catalog
):
    store = Store()
    await make(
        Search([_new(n) for n in range(1, 60)]), parser=Parser(SIX_MONTHS), facts=store,
    ).build(guild_id, _ask(SIX, count=30))
    assert len(store.calls) == STORE_CHECKS_MAX


async def test_the_catalog_fills_half_of_a_request_that_must_be_searched(
    make, service, sid, guild_id, catalog
):
    for n in range(101, 121):
        await catalog.add_songs([(f"New {n}", f"Act {n}")], source="test")
        await catalog.save_facts(f"New {n}", f"Act {n}", {"release_date": "2026-09-09"})
    shelf = Shelf(range(101, 121))
    search = Search([_new(n) for n in range(1, 30)])
    await make(search, parser=Parser(SIX_MONTHS), librarian=shelf).build(
        guild_id, _ask(SIX, count=10, effort="thorough"))
    saved = _only(service, sid)
    known = {f"New {n}" for n in range(101, 121)}
    assert len(_names(saved) & known) == 5 and len(saved["tracks"]) == 10
    assert saved["basis"] == ["catalog", "web"] and len(search.calls) == 1
    # Read once: the catalog was handed the conditions, not the words alone.
    assert shelf.calls[0]["query"].date_from == "2026-06-22"


async def test_the_catalogs_other_songs_fill_what_the_search_could_not(
    make, service, sid, guild_id, catalog
):
    for n in range(101, 121):
        await catalog.add_songs([(f"New {n}", f"Act {n}")], source="test")
        await catalog.save_facts(f"New {n}", f"Act {n}", {"release_date": "2026-09-09"})
    search = Search([*OLD, _new(1)])
    outcome = await make(
        search, parser=Parser(SIX_MONTHS), librarian=Shelf(range(101, 121)),
    ).build(guild_id, _ask(SIX, count=10))
    assert outcome.tracks == 10 and outcome.shortfall == "" and len(search.calls) == 1


async def test_the_search_being_spent_still_leaves_the_catalogs_songs(
    make, service, sid, guild_id, catalog
):
    for n in range(101, 121):
        await catalog.add_songs([(f"New {n}", f"Act {n}")], source="test")
        await catalog.save_facts(f"New {n}", f"Act {n}", {"release_date": "2026-09-09"})
    outcome = await make(
        Search(), parser=Parser(SIX_MONTHS), librarian=Shelf(range(101, 121)),
        daily_search_cap=0,
    ).build(guild_id, _ask(SIX, count=10))
    assert outcome.tracks == 10 and _only(service, sid)["basis"] == ["catalog"]


async def test_one_artists_songs_fill_a_playlist_when_there_is_nothing_else(
    make, service, sid, guild_id
):
    songs = [Candidate(f"New {n}", f"Act {n}") for n in range(1, 4)]
    many = [Candidate(f"New {n}", "Act 9") for n in range(9, 10)]
    outcome = await make(Search([*songs, *many])).build(guild_id, _ask("kpop idols", count=4))
    assert outcome.tracks == 4


async def test_songs_by_one_artist_are_held_back_never_lost(
    make, service, sid, guild_id, catalog
):
    """Five by one artist, all with links already known and dates to confirm:
    the third is met in the same batch as the first two."""
    songs = [Candidate(f"Tune {n}", "Act", released="2026-08-01") for n in range(5)]
    for n, song in enumerate(songs):
        await catalog.remember(song.title, song.artist, {
            "title": song.title, "artist": "Act", "url": f"https://youtu.be/t{n}"})
    outcome = await make(
        Search([*songs, _new(1)]), parser=Parser(SIX_MONTHS), facts=Store(),
    ).build(guild_id, _ask(SIX, count=6))
    saved = _only(service, sid)
    assert outcome.tracks == 6 and _names(saved) == {*(s.title for s in songs), "New 1"}


async def test_recent_female_idols_brings_no_men(make, service, sid, guild_id):
    """"Create a K-pop playlist of female idols that are recent." brought KEY,
    ATEEZ and CORTIS along."""
    men = [Candidate(f"New {n}", f"Act {n}", released="2026-11-01", performer="male")
           for n in range(50, 53)]
    women = [Candidate(f"New {n}", f"Act {n}", released="2026-11-01", performer="female")
             for n in range(1, 6)]
    query = PlaylistQuery(
        genres=("k-pop",), performer="female", date_from="2026-09-23", date_to=TODAY)
    await make(Search([*men, *women]), parser=Parser(query)).build(guild_id, _ask(
        "Create a K-pop playlist of female idols that are recent.", "K-pop female idols",
        count=5))
    assert _names(_only(service, sid)) == {f"New {n}" for n in range(1, 6)}


async def test_a_search_that_finds_too_little_is_followed_by_one_more(
    make, service, sid, guild_id
):
    """"Make a playlist with Korean ballad songs." stopped at the 8 songs its
    search returned, 7 of them playable."""
    search = Search([_new(n) for n in range(1, 9)], [_new(n) for n in range(9, 40)])
    outcome = await make(search).build(
        guild_id, _ask("Make a playlist with Korean ballad songs.", "Korean ballad songs",
                       count=20))
    assert outcome.tracks == 20 and outcome.shortfall == "" and len(search.calls) == 2
