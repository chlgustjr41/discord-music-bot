"""The catalog growing on its own (catalog/grow.py): charts read as
playlists, keyword searches for new releases, and links for songs known by
name only."""

import pytest

from jacky.api.playlist_curator import (
    Candidate,
    CuratorError,
    CuratorResult,
    CuratorSpentError,
)
from jacky.audio.match import MUSIC, match_listing
from jacky.audio.models import LoadResult
from jacky.catalog import Catalog
from jacky.catalog.grow import (
    BACKLOG_PAUSE_S,
    ENTRIES_PER_PASS,
    IDLE_PAUSE_S,
    KEYWORD_RETRY_S,
    LINKS_IDLE_PAUSE_S,
    LINKS_PER_PASS,
    PLAYLIST_EVERY_S,
    RETRY_PAUSE_S,
    Grower,
)
from tests.conftest import make_track

DAY = 24 * 3600


def _video(title, channel, n=0, seconds=200):
    return make_track(title=title, author=channel, url=f"https://www.youtube.com/watch?v=v{n}",
                      identifier=f"v{n}", length_ms=seconds * 1000)


def _song(title, artist, n=0, seconds=200):
    return make_track(title=title, author=artist, url=f"https://www.youtube.com/watch?v=s{n}",
                      identifier=f"s{n}", length_ms=seconds * 1000)


# ── a chart entry, as the song it lists ──────────────────────────────────
# Entries of YouTube's "Top 100 Songs South Korea" playlist and what a
# YouTube Music search for each title returned, 2026-12-20.

LISTED = [
    (("aespa エスパ 'KISS N TELL' MV", "SMTOWN and aespa"),
     [("KISS N TELL", "aespa")], ("KISS N TELL", "aespa")),
    (("IVE 아이브 'Looks Can Kill' MV", "STARSHIP and IVE"),
     [("Looks Can Kill", "IVE")], ("Looks Can Kill", "IVE")),
    (("NMIXX(엔믹스) “Heavy Serenade” M/V", "JYP Entertainment and NMIXX"),
     [("Heavy Serenade", "NMIXX")], ("Heavy Serenade", "NMIXX")),
    # A three-letter title: it stands in the entry as a word of its own.
    (("ATEEZ(에이티즈) - 'BAD' Official MV", "KQ ENTERTAINMENT and ATEEZ"),
     [("BAD", "ATEEZ"), ("Bad For You", "ENHYPEN")], ("BAD", "ATEEZ")),
    # The featured artists are spelled differently; the title itself is not.
    (("식케이 (Sik-K) x Lil Moshpit - NO FUCKERY (feat. 양홍원, 아라흔) [Official MV]",
      "KC 케이씨 and 3 more"),
     [("NO FUCKERY (feat. YANGHONGWON & ARAHEUN)", "Sik-K"),
      ("No Fuckery (feat. Siete7x)", "LTTU")],
     ("NO FUCKERY (feat. YANGHONGWON & ARAHEUN)", "Sik-K")),
]

NOT_LISTED = [
    # Listed on YouTube Music under a translated title: not guessed at.
    (("소연 (SOYEON) '퇴사할게여 (Narr. 기안84)' Official Music Video", "i-dle (아이들)"),
     [("I’m gonna TOESA (Narr. KIAN84)", "SOYEON")]),
    (("The Adult I Dreamed Of", "MEOMURU"),
     [("꿈꾸던 어른이 되었나요?", "MEOMURU"), ("Up to the Mountain", "Susan Boyle")]),
    # The title is there, the performer is not: somebody else's song.
    (("aespa エスパ 'KISS N TELL' MV", "SMTOWN and aespa"),
     [("KISS N TELL", "Some Tribute Band")]),
    # "BAD" inside another word is not the title.
    (("ATEEZ - 'BADDIE' Official MV", "ATEEZ"), [("BAD", "ATEEZ")]),
    # The entry is itself a live clip or a cover: not the song.
    (("IVE 'Looks Can Kill' Live at Inkigayo", "SBS KPOP"), [("Looks Can Kill", "IVE")]),
    (("Looks Can Kill (IVE) cover by Someone", "Someone"), [("Looks Can Kill", "IVE")]),
]


@pytest.mark.parametrize("entry, results, want", LISTED)
def test_a_chart_entry_becomes_the_song_it_spells_out(entry, results, want):
    songs = [_song(title, artist, n) for n, (title, artist) in enumerate(results)]
    found = match_listing(_video(*entry), songs)
    info = found.track["info"]
    assert (info["title"], info["author"]) == want
    assert found.reading.source == MUSIC and found.how == "title+artist"


@pytest.mark.parametrize("entry, results", NOT_LISTED)
def test_an_entry_that_names_no_result_is_left_alone(entry, results):
    songs = [_song(title, artist, n) for n, (title, artist) in enumerate(results)]
    assert match_listing(_video(*entry), songs) is None


def test_a_listing_never_yields_a_rejected_stream_or_oversized_result():
    entry = _video("IVE 아이브 'Looks Can Kill' MV", "STARSHIP and IVE")
    song = _song("Looks Can Kill", "IVE")
    assert match_listing(entry, [song], blocked={song["info"]["uri"]}) is None
    assert match_listing(entry, [_song("Looks Can Kill", "IVE", seconds=3600)]) is None
    assert match_listing(entry, [_song("Looks Can Kill (Live)", "IVE")]) is None
    assert match_listing("junk", [song]) is None and match_listing(entry, []) is None


# ── fakes ────────────────────────────────────────────────────────────────


class Clock:
    def __init__(self):
        self.now = 1_800_000_000.0

    def __call__(self):
        return self.now


class FakeService:
    """Playlists by link, and a YouTube Music that knows the songs it is
    told about (`music`: entry title -> [(title, artist)])."""

    def __init__(self):
        self.playlists: dict[str, LoadResult] = {}
        self.music: dict[str, list] = {}
        self.loaded: list[str] = []
        self.searched: list[str] = []
        self.looked_for: list[tuple[str, str]] = []
        self.fail = False

    async def resolve(self, url):
        self.loaded.append(url)
        if self.fail:
            raise RuntimeError("lavalink down")
        return self.playlists.get(url, LoadResult(kind="empty"))

    async def search(self, text, *, music=False):
        assert music
        self.searched.append(text)
        if self.fail:
            raise RuntimeError("lavalink down")
        return LoadResult(kind="search", tracks=self.music.get(text, []))

    async def find_song(self, title, artist):
        if self.fail:
            raise RuntimeError("lavalink down")
        self.looked_for.append((title, artist))
        return None


class FakeCurator:
    def __init__(self):
        self.calls: list[dict] = []
        self.error: Exception | None = None
        self.searches = 1

    async def curate(self, topic, **kwargs):
        self.calls.append({"topic": topic, **kwargs})
        if self.error:
            raise self.error
        n = len(self.calls)
        return CuratorResult(
            [Candidate(f"New Song {n}-{i}", f"Act {i}", "out this week") for i in range(4)],
            self.searches,
        )


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def catalog(clock):
    store = Catalog(":memory:")
    store.clock = clock
    yield store
    store.close()


@pytest.fixture
def service():
    return FakeService()


async def _no_sleep(_seconds):
    return None


def _grower(catalog, service, clock, curator=None, **kwargs):
    return Grower(catalog, service, curator, clock=clock, sleep=_no_sleep, **kwargs)


CHART = "https://www.youtube.com/playlist?list=chart"


def _chart(service, count, start=0):
    """A chart of `count` entries, each listed on YouTube Music."""
    entries = []
    for n in range(start, start + count):
        title = f"GROUP{n} 'Title Number {n}' MV"
        entries.append(_video(title, f"LABEL and GROUP{n}", n))
        service.music[title] = [_song(f"Title Number {n}", f"GROUP{n}", n)]
    service.playlists[CHART] = LoadResult(
        kind="playlist", tracks=entries, playlist_name="Top 100 Songs",
    )


# ── playlists ────────────────────────────────────────────────────────────


async def test_a_chart_is_taken_in_a_few_entries_at_a_time(catalog, service, clock):
    _chart(service, ENTRIES_PER_PASS + 2)
    grower = _grower(catalog, service, clock, playlists=[CHART])
    assert await grower.playlists_job() == BACKLOG_PAUSE_S
    assert (await catalog.stats())["tracks"] == ENTRIES_PER_PASS
    assert await grower.playlists_job() == BACKLOG_PAUSE_S
    stats = await catalog.stats()
    assert stats["tracks"] == stats["playable"] == stats["grown"] == ENTRIES_PER_PASS + 2
    # Filed under the song's own name, with the music recording as its link.
    known = await catalog.known_track("Title Number 3", "GROUP3")
    assert known["url"] == "https://www.youtube.com/watch?v=s3"
    # One playlist load, one search per entry, and then nothing to do.
    assert service.loaded == [CHART] and len(service.searched) == ENTRIES_PER_PASS + 2
    assert await grower.playlists_job() == IDLE_PAUSE_S
    assert service.loaded == [CHART]


async def test_tomorrow_only_what_is_new_on_the_chart_is_looked_up(catalog, service, clock):
    _chart(service, 4)
    grower = _grower(catalog, service, clock, playlists=[CHART])
    await grower.playlists_job()
    assert len(service.searched) == 4
    clock.now += PLAYLIST_EVERY_S - 60
    assert await grower.playlists_job() == IDLE_PAUSE_S          # not due yet
    clock.now += 120
    _chart(service, 5)                                           # one new entry
    await grower.playlists_job()
    assert len(service.loaded) == 2 and len(service.searched) == 5
    assert service.searched[-1] == "GROUP4 'Title Number 4' MV"


async def test_entries_that_are_not_a_plain_song_cost_no_search(catalog, service, clock):
    service.playlists[CHART] = LoadResult(kind="playlist", tracks=[
        _video("24/7 lofi radio", "Lofi", 1, seconds=0),
        _video("Two hour mix", "DJ", 2, seconds=7200),
        _video("Unlisted on music", "Someone", 3),
        {"info": "junk"}, "junk",
    ])
    grower = _grower(catalog, service, clock, playlists=[CHART])
    await grower.playlists_job()
    assert service.searched == ["Unlisted on music"]
    assert (await catalog.stats())["tracks"] == 0
    # ...and none of them is looked at again tomorrow.
    clock.now += PLAYLIST_EVERY_S + 1
    await grower.playlists_job()
    assert service.searched == ["Unlisted on music"]


async def test_a_link_a_playlist_already_gave_the_catalog_is_not_looked_up(
    catalog, service, clock
):
    _chart(service, 2)
    await catalog.remember("Anything", "Anyone", {
        "title": "Anything", "artist": "Anyone", "thumbnail": "", "duration": 200,
        "url": "https://www.youtube.com/watch?v=v0",
    })
    await _grower(catalog, service, clock, playlists=[CHART]).playlists_job()
    assert service.searched == ["GROUP1 'Title Number 1' MV"]


async def test_lavalink_being_down_loses_nothing(catalog, service, clock):
    _chart(service, 3)
    grower = _grower(catalog, service, clock, playlists=[CHART])
    service.fail = True
    assert await grower.playlists_job() == RETRY_PAUSE_S
    service.fail = False
    await grower.playlists_job()
    # The entry being looked up when it failed was not skipped.
    assert (await catalog.stats())["tracks"] == 3


async def test_a_link_that_is_not_a_playlist_is_asked_once_a_day(catalog, service, clock):
    grower = _grower(catalog, service, clock, playlists=["https://www.youtube.com/watch?v=x"])
    assert await grower.playlists_job() == IDLE_PAUSE_S
    assert await grower.playlists_job() == IDLE_PAUSE_S
    assert len(service.loaded) == 1


async def test_a_rejected_recording_is_not_brought_back_by_a_chart(catalog, service, clock):
    _chart(service, 1)
    await catalog.feedback("1", "https://www.youtube.com/watch?v=s0", "wrong")
    await _grower(catalog, service, clock, playlists=[CHART]).playlists_job()
    assert (await catalog.stats())["tracks"] == 0


# ── keywords ─────────────────────────────────────────────────────────────


async def test_each_keyword_is_searched_once_per_interval(catalog, service, clock):
    curator = FakeCurator()
    grower = _grower(catalog, service, clock, curator, keywords=["K-pop", "game OST"],
                     keyword_every_s=7 * DAY, daily_searches=5)
    assert await grower.keywords_job() == BACKLOG_PAUSE_S       # one more is due
    assert await grower.keywords_job() == IDLE_PAUSE_S
    assert await grower.keywords_job() == IDLE_PAUSE_S
    assert ['"K-pop"' in c["topic"] for c in curator.calls] == [True, False]
    assert '"game OST"' in curator.calls[1]["topic"]
    call = curator.calls[0]
    assert call["effort"] == "quick" and call["max_searches"] == 1
    # The brief tells the model to work out what the keyword names, and it
    # is not passed off as something a person said.
    assert "today is 2027-01-15" in call["topic"] and "artist or a group" in call["topic"]
    assert "prompt" not in call
    stats = await catalog.stats()
    assert stats["tracks"] == stats["grown"] == 8 and stats["playable"] == 0
    # The second search was told what the first one found.
    assert "Act 0 - New Song 1-0" in curator.calls[1]["avoid"]
    clock.now += 7 * DAY + 1
    await grower.keywords_job()
    assert len(curator.calls) == 3


async def test_the_grower_never_spends_more_than_its_own_daily_searches(
    catalog, service, clock
):
    curator = FakeCurator()
    grower = _grower(catalog, service, clock, curator, keywords=["aa", "bb", "cc"],
                     keyword_every_s=7 * DAY, daily_searches=2)
    for _ in range(5):
        await grower.keywords_job()
    assert len(curator.calls) == 2
    assert (await catalog.grow_state("day:2027-01-15"))["count"] == 2
    clock.now += DAY                       # tomorrow the third gets its turn
    await grower.keywords_job()
    assert '"cc"' in curator.calls[-1]["topic"]


async def test_a_failed_search_is_retried_in_hours_and_billed_if_it_was(
    catalog, service, clock
):
    curator = FakeCurator()
    curator.error = CuratorSpentError("unusable response", 1)
    grower = _grower(catalog, service, clock, curator, keywords=["K-pop"],
                     keyword_every_s=7 * DAY, daily_searches=5)
    await grower.keywords_job()
    await grower.keywords_job()
    assert len(curator.calls) == 1                               # not every pass
    assert (await catalog.grow_state("day:2027-01-15"))["count"] == 1
    curator.error = CuratorError("curation failed: 500")         # not billed
    clock.now += KEYWORD_RETRY_S + 1
    await grower.keywords_job()
    assert len(curator.calls) == 2
    assert (await catalog.grow_state("day:2027-01-15"))["count"] == 1
    curator.error = None
    clock.now += KEYWORD_RETRY_S + 1
    await grower.keywords_job()
    assert (await catalog.stats())["tracks"] == 4


# ── links ────────────────────────────────────────────────────────────────


async def test_songs_known_by_name_are_looked_up_a_few_at_a_time(catalog, service, clock):
    await catalog.add_songs([(f"Song {n}", "Act") for n in range(LINKS_PER_PASS + 1)],
                            source="build")
    await catalog.remember("Has Link", "Act", {
        "title": "Has Link", "artist": "Act", "url": "https://youtu.be/x",
        "thumbnail": "", "duration": 200,
    })
    await catalog.mark_dead("Song 0", "Act")
    grower = _grower(catalog, service, clock)
    assert await grower.links_job() == LINKS_IDLE_PAUSE_S
    # Newest first; never one that has a link or was looked for in vain.
    assert service.looked_for == [(f"Song {n}", "Act") for n in (3, 2, 1)]
    service.fail = True
    assert await grower.links_job() == RETRY_PAUSE_S


async def test_the_real_lookup_files_a_link_or_marks_the_song_unfindable(
    catalog, clock, service
):
    """With the real PlayerService.find_song, a pass leaves nothing pending."""
    from jacky.audio.player import PlayerService

    class Node:
        async def load_tracks(self, identifier):
            if identifier == "ytmsearch:Act Found":
                return LoadResult(kind="search", tracks=[_song("Found", "Act", 9)])
            return LoadResult(kind="empty")

    class Provider:
        def node_for(self, _guild_id):
            return Node()

    player = PlayerService.__new__(PlayerService)
    player.provider, player.catalog = Provider(), catalog
    from jacky.audio.finder import SongFinder

    player.finder = SongFinder(player.search)
    await catalog.add_songs([("Found", "Act"), ("Invented", "Nobody")], source="grow")
    grower = _grower(catalog, player, clock)
    await grower.links_job()
    assert (await catalog.known_track("Found", "Act"))["url"].endswith("s9")
    assert await catalog.is_dead("Invented", "Nobody")
    assert await catalog.pending_links(10) == []


# ── which jobs run ───────────────────────────────────────────────────────


def test_only_the_jobs_with_work_to_do_exist(catalog, service, clock):
    assert list(_grower(catalog, service, clock).jobs()) == ["find-links"]
    assert _grower(catalog, service, clock, find_links=False).jobs() == {}
    # Keywords need a curator and a daily number above zero...
    assert "grow-keywords" not in _grower(
        catalog, service, clock, keywords=["aa"], daily_searches=3,
    ).jobs()
    assert "grow-keywords" not in _grower(
        catalog, service, clock, FakeCurator(), keywords=["aa"], daily_searches=0,
    ).jobs()
    # ...but not a configured keyword: one may be added on a dashboard later.
    assert list(_grower(
        catalog, service, clock, FakeCurator(), daily_searches=1, playlists=[CHART],
    ).jobs()) == ["grow-playlists", "grow-keywords", "find-links"]


# ── keywords people add on a dashboard ───────────────────────────────────


@pytest.mark.parametrize("typed, kept", [
    ("  K-pop ", "K-pop"), ("game   soundtracks", "game soundtracks"), ("아이유", "아이유"),
    ("x", ""), ("", ""), ("y" * 61, ""), ("https://evil.test/list", ""),
    ("www.evil.test", ""), ("!!!", ""), (None, ""), (42, ""), (["K-pop"], ""),
])
def test_a_keyword_is_a_short_name_never_a_link(typed, kept):
    from jacky.catalog.grow import clean_keyword

    assert clean_keyword(typed) == kept


async def test_dashboard_keywords_join_the_operators_and_spellings_collapse(
    catalog, service, clock
):
    grower = _grower(catalog, service, clock, FakeCurator(), keywords=["K-pop"],
                     keyword_every_s=7 * DAY, daily_searches=5)
    assert grower.set_custom_keywords(["IU", "kpop", "K POP", "iu", "https://x.test"]) is True
    # "kpop" is the operator's keyword already; "IU" and "iu" are one.
    assert list(grower.all_keywords().values()) == ["K-pop", "iu"]
    assert grower.set_custom_keywords(["IU"]) is False           # same set
    assert grower.set_custom_keywords([]) is True
    assert list(grower.all_keywords().values()) == ["K-pop"]


async def test_the_keyword_that_has_waited_longest_goes_first(catalog, service, clock):
    curator = FakeCurator()
    grower = _grower(catalog, service, clock, curator, keywords=["K-pop"],
                     keyword_every_s=7 * DAY, daily_searches=1)
    await grower.keywords_job()                                  # K-pop, today
    clock.now += 8 * DAY                                         # K-pop is due again...
    grower.set_custom_keywords(["IU"])                           # ...and IU never ran
    await grower.keywords_job()
    assert '"IU"' in curator.calls[-1]["topic"]
    # An artist keyword is told which of the artist's songs are already here.
    await catalog.add_songs([("Blueming", "IU"), ("Ditto", "NewJeans")], source="play")
    clock.now += 8 * DAY
    await grower.keywords_job()                                  # K-pop's turn
    clock.now += DAY
    await grower.keywords_job()                                  # IU again
    assert '"IU"' in curator.calls[-1]["topic"]
    assert curator.calls[-1]["avoid"][0] == "IU - Blueming"


async def test_where_each_keyword_stands_is_reported_for_the_dashboard(
    catalog, service, clock
):
    curator = FakeCurator()
    grower = _grower(catalog, service, clock, curator, keywords=["K-pop"],
                     keyword_every_s=7 * DAY, daily_searches=5)
    grower.set_custom_keywords(["IU"])
    states = await grower.keyword_states()
    assert [s["status"] for s in states.values()] == ["queued", "queued"]
    assert states["kw:iu"] == {"keyword": "IU", "lastRunAt": 0.0, "lastAdded": 0,
                               "nextRunAt": 0.0, "status": "queued"}
    await grower.keywords_job()                                  # K-pop searched
    curator.error = CuratorError("curation failed: 500")
    await grower.keywords_job()                                  # IU fails
    states = await grower.keyword_states()
    assert states["kw:kpop"] == {
        "keyword": "K-pop", "lastRunAt": clock.now, "lastAdded": 4,
        "nextRunAt": clock.now + 7 * DAY, "status": "scheduled",
    }
    assert states["kw:iu"]["status"] == "failed"
    assert states["kw:iu"]["lastRunAt"] == 0.0
    assert states["kw:iu"]["nextRunAt"] == clock.now + KEYWORD_RETRY_S
    assert await grower.searches_today() == 1
    clock.now += 7 * DAY + 1
    assert [s["status"] for s in (await grower.keyword_states()).values()] == [
        "queued", "queued",
    ]


async def test_a_playlists_own_name_is_kept_for_the_dashboard(catalog, service, clock):
    _chart(service, 2)
    grower = _grower(catalog, service, clock, playlists=[CHART])
    assert await grower.playlist_states() == [{"name": "", "lastReadAt": 0.0, "newEntries": 0}]
    await grower.playlists_job()
    assert await grower.playlist_states() == [
        {"name": "Top 100 Songs", "lastReadAt": clock.now, "newEntries": 2},
    ]


def test_settings_read_the_grow_sources(monkeypatch):
    from jacky.config import Settings, _entries, _on

    assert _entries(" K-pop,  game   OST ,,K-pop\nanime ") == ("K-pop", "game OST", "anime")
    assert _entries(None) == () and _entries("") == ()
    assert _on(None) and _on("") and _on("1") and not _on("0") and not _on(" Off ")
    from tests.test_config import REQUIRED

    for name, value in {
        **REQUIRED,
        "CATALOG_GROW_KEYWORDS": "K-pop, game OST",
        "CATALOG_GROW_PLAYLISTS": CHART,
        "CATALOG_GROW_INTERVAL_HOURS": "1", "CATALOG_GROW_DAILY_SEARCHES": "-4",
        "CATALOG_FIND_LINKS": "0", "CATALOG_FIRST": "",
    }.items():
        monkeypatch.setenv(name, value)
    settings = Settings.from_env()
    assert settings.catalog_grow_keywords == ("K-pop", "game OST")
    assert settings.catalog_grow_playlists == (CHART,)
    # Never more often than daily, never a negative budget.
    assert settings.catalog_grow_interval_hours == 24
    assert settings.catalog_grow_daily_searches == 0
    assert settings.catalog_find_links is False and settings.catalog_first is True
