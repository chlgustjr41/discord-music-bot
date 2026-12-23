"""Answering a playlist request from the catalog: reading the request,
ranking the songs, choosing from a shortlist, and the builder asking the
catalog before the web."""

import random

import pytest

from jacky.ai_playlist import AiPlaylistBuilder
from jacky.api.catalog_models import (
    ModelError,
    PlaylistPicker,
    RequestParser,
    parse_picks,
    parse_query,
    shortlist_line,
)
from jacky.api.playlist_curator import CuratorError
from jacky.api.voice_actions import Action
from jacky.audio.models import LoadResult
from jacky.catalog import Catalog
from jacky.catalog.librarian import (
    FAILED,
    NEEDS_WEB,
    PICKED,
    SMALL,
    THIN,
    CatalogAnswer,
    Librarian,
)
from jacky.catalog.retrieve import PlaylistQuery, cosine, parse_day, rank
from jacky.catalog.store import pack_vector
from tests.conftest import make_track
from tests.test_ai_playlist import FakeCurator
from tests.test_enrich import _chat, _Http, _Resp

NOW = 1_800_000_000.0        # 2027-01-15


def _row(title, artist="Act", **fields):
    row = {
        "id": abs(hash((title, artist))) % 10_000, "title": title, "artist": artist,
        "year": None,
        "release_date": None, "language": "", "plays": 0, "embedding": [],
        "genres": [], "moods": [], "served_at": None, "fit": None,
    }
    row.update(fields)
    return row


def _titles(rows):
    return [r["title"] for r in rows]


def _rank(rows, query, vector=(), **kwargs):
    return rank(rows, query, vector, now=NOW, rng=random.Random(1), **kwargs)


# ── hard requirements are filters ────────────────────────────────────────


def test_only_the_artists_asked_for_and_none_of_the_excluded():
    rows = [
        _row("Blueming", "아이유 IU"), _row("Ditto", "NewJeans"),
        _row("Psycho", "Red Velvet"), _row("Red", "Taylor Swift"),
        _row("Collab", "IU, BLACKPINK"),
    ]
    got = set(_titles(_rank(rows, PlaylistQuery(artists=("IU", "Red Velvet")))))
    # "Red Velvet" is not "Red"-anything: a name matches on all of its words.
    assert got == {"Blueming", "Psycho", "Collab"}
    got = set(_titles(_rank(rows, PlaylistQuery(
        artists=("IU",), exclude_artists=("BLACKPINK",),
    ))))
    assert got == {"Blueming"}
    # A one-letter name is a name; a number is part of one.
    rows = [_row("Slow Dancing", "V"), _row("Song", "Artist 1"), _row("Other", "Artist 10")]
    assert _titles(_rank(rows, PlaylistQuery(artists=("V",)))) == ["Slow Dancing"]
    assert _titles(_rank(rows, PlaylistQuery(artists=("Artist 1",)))) == ["Song"]


def test_a_date_range_is_exact_when_the_date_is_known():
    rows = [
        _row("Old", year=2015, release_date="2015-06-01"),
        _row("Edge", year=2025, release_date="2025-01-15"),
        _row("New", year=2026, release_date="2026-11-30"),
        _row("Too New", year=2027, release_date="2027-01-10"),
        _row("Undated"),
    ]
    query = PlaylistQuery(date_from="2025-01-15", date_to="2026-12-31")
    assert set(_titles(_rank(rows, query))) == {"Edge", "New"}


def test_a_song_known_only_by_year_fits_whole_years_not_part_of_one():
    rows = [_row("Y2019", year=2019), _row("Y2020", year=2020), _row("Y2026", year=2026)]
    decade = PlaylistQuery(date_from="2020-01-01", date_to="2029-12-31")
    assert set(_titles(_rank(rows, decade))) == {"Y2020", "Y2026"}
    # "The last 90 days" cuts through 2026: a bare year cannot be shown to fit.
    recent = PlaylistQuery(date_from="2026-10-17", date_to="2027-01-15")
    assert _rank(rows, recent) == []


def test_a_language_is_only_held_against_a_song_whose_language_is_known():
    rows = [_row("Korean", language="ko"), _row("English", language="en"), _row("Unknown")]
    got = set(_titles(_rank(rows, PlaylistQuery(languages=("ko",)))))
    assert got == {"Korean", "Unknown"}


def test_a_song_voted_out_of_the_request_is_not_offered():
    rows = [_row("Kept", fit=None), _row("Liked", fit=2), _row("Voted Out", fit=-1)]
    assert _titles(_rank(rows, PlaylistQuery()))[0] == "Liked"
    assert "Voted Out" not in _titles(_rank(rows, PlaylistQuery()))


# ── soft requirements are a ranking ──────────────────────────────────────


def test_tags_and_similarity_rank_the_closest_first():
    rows = [
        _row("Both", genres=["k-pop"], moods=["workout"], embedding=[1.0, 0.0]),
        _row("Genre Only", genres=["k-pop"], moods=["sad"], embedding=[0.0, 1.0]),
        _row("Neither", genres=["jazz"], moods=["calm"], embedding=[0.0, 1.0]),
        _row("Sounds Like It", genres=["pop"], moods=[], embedding=[0.9, 0.1]),
    ]
    query = PlaylistQuery(genres=("k-pop",), moods=("workout",))
    ranked = _rank(rows, query, [1.0, 0.0])
    assert _titles(ranked) == ["Both", "Sounds Like It", "Genre Only", "Neither"]
    assert [r["relevant"] for r in ranked] == [True, True, True, False]
    assert "embedding" not in ranked[0]         # not carried into the shortlist


def test_what_a_server_was_just_served_ranks_below_what_it_was_not():
    rows = [
        _row("Yesterday", genres=["k-pop"], served_at=NOW - 86400),
        _row("Fresh", genres=["k-pop"]),
        _row("Last Season", genres=["k-pop"], served_at=NOW - 90 * 86400),
    ]
    ranked = _titles(_rank(rows, PlaylistQuery(genres=("k-pop",))))
    assert ranked[-1] == "Yesterday" and set(ranked[:2]) == {"Fresh", "Last Season"}


def test_the_shortlist_is_capped_and_best_first():
    rows = [_row(f"Song {n}", genres=["k-pop"] if n < 3 else []) for n in range(40)]
    ranked = _rank(rows, PlaylistQuery(genres=("k-pop",)), limit=5)
    assert len(ranked) == 5 and set(_titles(ranked[:3])) == {"Song 0", "Song 1", "Song 2"}


def test_cosine():
    assert cosine([1.0, 0.0], [1.0, 0.0]) == pytest.approx(1.0)
    assert cosine([1.0, 0.0], [0.0, 1.0]) == 0.0
    assert cosine([1.0, 0.0], [1.0]) == 0.0 and cosine([], []) == 0.0


def test_tags_and_sentences_count_the_same_and_a_missing_one_not_at_all():
    rows = [
        _row("Both", embedding=[1.0, 0.0], about_embedding=[1.0, 0.0]),
        _row("Tags Only", embedding=[0.8, 0.6]),
        _row("Half", embedding=[1.0, 0.0], about_embedding=[0.0, 1.0]),
        _row("Other Half", embedding=[0.0, 1.0], about_embedding=[1.0, 0.0]),
        _row("Neither"),
    ]
    ranked = rank(rows, PlaylistQuery(), [1.0, 0.0], now=0.0, rng=_Still())
    scores = {r["title"]: round(r["score"], 6) for r in ranked}
    assert scores == {"Both": 1.0, "Tags Only": 0.8, "Half": 0.5, "Other Half": 0.5,
                      "Neither": 0.0}
    assert "about_embedding" not in ranked[0]


class _Still:
    def random(self):
        return 0.0


def test_the_request_is_embedded_as_its_sound_not_its_filters():
    query = PlaylistQuery(artists=("IU",), date_from="2020-01-01",
                          genres=("k-pop",), moods=("calm",), vibe="quiet late-night k-pop")
    assert query.text("iu songs") == "quiet late-night k-pop. Genres: k-pop. Mood: calm"
    assert PlaylistQuery().text("road trip") == "road trip"


# ── reading a request ────────────────────────────────────────────────────


def test_a_parsed_request_keeps_only_what_is_well_formed():
    query = parse_query({
        "artists": ["IU", "아이유", "IU", "https://evil.test/x", 7],
        "exclude_artists": ["BLACKPINK"],
        "date_from": "2026-12-31", "date_to": "2025-01-01T00:00:00Z",
        "genres": ["k-pop", "nonsense"], "moods": ["workout"],
        "languages": ["ko", "xx"], "vibe": "  upbeat   k-pop ",
        "needs_web": "yes", "criteria": ["released 2025–2026", 3, ""],
    })
    assert query.artists == ("IU", "아이유") and query.exclude_artists == ("BLACKPINK",)
    # A reversed range is put the right way round.
    assert (query.date_from, query.date_to) == ("2025-01-01", "2026-12-31")
    assert query.years == (2025, 2026)
    assert query.genres == ("k-pop",) and query.languages == ("ko",)
    assert query.vibe == "upbeat k-pop" and query.needs_web is False
    assert query.criteria == ("released 2025–2026",) and query.has_hard_filters
    assert parse_query("nonsense") == PlaylistQuery()
    assert not PlaylistQuery(genres=("pop",)).has_hard_filters


@pytest.mark.parametrize("value, day", [
    ("2026-02-28", "2026-02-28"), ("2026-02-30", ""), ("soon", ""), (None, ""),
    ("1500-01-01", ""), ("2026-12-20T10:00:00Z", "2026-12-20"),
])
def test_only_real_dates_are_dates(value, day):
    assert parse_day(value) == day


async def test_the_parser_is_told_the_date_and_the_users_words():
    http = _Http(_chat({
        "artists": [], "exclude_artists": [], "date_from": "2025-12-20",
        "date_to": "2026-12-20", "genres": ["k-pop"], "moods": [], "languages": ["ko"],
        "vibe": "recent k-pop", "needs_web": False, "criteria": ["k-pop from the last year"],
    }))
    query = await RequestParser(http, "sk", "mini").parse(
        topic="kpop from the last year", prompt="play kpop from the last year",
        today="2026-12-20",
    )
    assert query.date_from == "2025-12-20" and query.genres == ("k-pop",)
    body = http.calls[0][2]["json"]
    user = body["messages"][1]["content"]
    assert "Today is 2026-12-20." in user and "play kpop from the last year" in user
    assert body["response_format"]["json_schema"]["strict"] is True


# ── choosing from a shortlist ────────────────────────────────────────────


def test_a_shortlist_line_says_what_is_known():
    assert shortlist_line(3, {
        "title": "Blueming", "artist": "IU", "year": 2019,
        "genres": ["k-pop", "pop"], "moods": ["bright"], "language": "ko",
    }) == "3. IU - Blueming (2019) [k-pop, pop; bright; ko]"
    assert shortlist_line(1, {"title": "X", "artist": "Y"}) == "1. Y - X"


def test_the_model_can_only_point_at_songs_it_was_shown():
    picks, note = parse_picks({
        "note": "Chosen for tempo.",
        "picks": [
            {"n": 2, "reason": "fast"}, {"n": 2, "reason": "again"},
            {"n": 0, "reason": "none"}, {"n": 99, "reason": "invented"},
            {"n": True, "reason": "bool"}, {"n": 1, "reason": "see https://evil.test"},
            {"n": 3, "reason": "over the limit"},
        ],
    }, count=5, want=2)
    assert picks == [(1, "fast"), (0, "")] and note == "Chosen for tempo."
    assert parse_picks("nonsense", 5, 2) == ([], "")
    assert parse_picks({"note": "go to http://x.test", "picks": []}, 5, 2) == ([], "")


def _picks(*numbers, note="Picked."):
    return _chat({"note": note, "picks": [{"n": n, "reason": f"r{n}"} for n in numbers]})


async def test_the_picker_shows_the_request_the_criteria_and_numbered_songs():
    http = _Http(_picks(2, 1))
    shortlist = [{"title": "A", "artist": "X"}, {"title": "B", "artist": "Y", "year": 2026}]
    picks, note, model = await PlaylistPicker(http, "sk", "mini").pick(
        topic="new kpop", prompt="play new kpop", criteria=["released in 2026"],
        shortlist=shortlist, want=2,
    )
    assert picks == [(1, "r2"), (0, "r1")] and note == "Picked."
    assert model == "mini"
    user = http.calls[0][2]["json"]["messages"][1]["content"]
    assert "1. X - A\n2. Y - B (2026)" in user and "- released in 2026" in user
    assert "Choose up to 2 songs." in user


async def test_a_refused_tier_model_falls_back_to_the_default():
    http = _Http(_Resp(404), _picks(1))
    picks, _, model = await PlaylistPicker(http, "sk", "mini").pick(
        topic="t", prompt="", criteria=[], shortlist=[{"title": "A", "artist": "X"}],
        want=1, model="big",
    )
    assert picks == [(0, "r1")] and model == "mini"
    assert [c[2]["json"]["model"] for c in http.calls] == ["big", "mini"]
    # An outage is not a refusal: no second call is made for it.
    http = _Http(_Resp(500))
    with pytest.raises(ModelError):
        await PlaylistPicker(http, "sk", "mini").pick(
            topic="t", prompt="", criteria=[],
            shortlist=[{"title": "A", "artist": "X"}], want=1, model="big",
        )
    assert len(http.calls) == 1


# ── the librarian: request in, songs out ─────────────────────────────────


class FakeParser:
    def __init__(self, query=None):
        self.query = query or PlaylistQuery()
        self.error: Exception | None = None
        self.calls: list[dict] = []

    async def parse(self, **kwargs):
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return self.query


class FakePicker:
    """Chooses the first `take` songs it is shown (all of them by default)."""

    def __init__(self, take=None):
        self.take = take
        self.error: Exception | None = None
        self.calls: list[dict] = []

    async def pick(self, *, topic, prompt, criteria, shortlist, want, model=None):
        self.calls.append({"topic": topic, "criteria": list(criteria), "want": want,
                           "shown": [r["title"] for r in shortlist], "model": model})
        if self.error:
            raise self.error
        take = want if self.take is None else min(self.take, want)
        return [(i, f"fits #{i}") for i in range(min(take, len(shortlist)))], "Chosen by fit.", "mini"


class FakeEmbedder:
    model = "emb-test"

    def __init__(self, vector=(1.0, 0.0)):
        self.vector = list(vector)
        self.error: Exception | None = None
        self.texts: list[str] = []

    async def embed(self, texts):
        self.texts.extend(texts)
        if self.error:
            raise self.error
        return [list(self.vector) for _ in texts]


@pytest.fixture
def catalog():
    store = Catalog(":memory:")
    store.clock = lambda: NOW
    yield store
    store.close()


async def _describe(catalog, title, artist, *, year=None, release_date=None,
                    genres=(), moods=(), language="", vector=None, model="emb-test"):
    await catalog.add_songs([(title, artist)], source="test")
    track_id = catalog._track_id_for(title, artist)
    await catalog.save_enrichment(
        track_id,
        facts={"year": year, "release_date": release_date} if release_date else None,
        tags={"year": year, "language": language,
              "genres": list(genres), "moods": list(moods)},
        embedding=pack_vector(vector) if vector else None, embed_model=model,
    )
    return track_id


async def _kpop_shelf(catalog, n=12):
    for i in range(n):
        await _describe(
            catalog, f"Song {i + 1}", f"Artist {i + 1}", year=2026,
            release_date=f"2026-{(i % 12) + 1:02d}-10", genres=["k-pop"],
            moods=["workout"] if i % 2 == 0 else ["calm"], language="ko",
            vector=[1.0, 0.0] if i % 2 == 0 else [0.0, 1.0],
        )


def _librarian(catalog, parser=None, picker=None, embedder=None):
    return Librarian(
        catalog, parser or FakeParser(), picker or FakePicker(),
        embedder if embedder is not None else FakeEmbedder(),
        clock=lambda: NOW, rng=random.Random(1),
    )


async def test_a_request_is_answered_with_the_songs_that_fit_it(catalog):
    await _kpop_shelf(catalog)
    await _describe(catalog, "Jazz Thing", "Trio", year=1960, genres=["jazz"],
                    moods=["calm"], vector=[0.0, 1.0])
    parser = FakeParser(PlaylistQuery(
        genres=("k-pop",), moods=("workout",), criteria=("k-pop for a workout",),
    ))
    picker = FakePicker()
    answer = await _librarian(catalog, parser, picker).ask(
        topic="workout kpop", prompt="play workout kpop", want=5, server_id="1",
    )
    assert answer.outcome == PICKED and len(answer.picks) == 5
    assert answer.size == 13 and answer.matched == 12 and answer.considered == 12
    # The model was shown the best fits first — the workout ones — and never
    # the song with nothing tying it to the request.
    shown = picker.calls[0]["shown"]
    assert "Jazz Thing" not in shown
    assert {int(t.split()[1]) % 2 for t in shown[:6]} == {1}
    assert answer.picks[0] == {"title": shown[0], "artist": shown[0].replace("Song", "Artist"),
                               "reason": "fits #0"}
    assert answer.criteria == ("k-pop for a workout",) and answer.note == "Chosen by fit."
    assert parser.calls[0]["today"] == "2027-01-15"
    assert answer.filters()["genres"] == ["k-pop"]


async def test_a_date_range_and_an_artist_narrow_what_the_model_sees(catalog):
    await _kpop_shelf(catalog)
    await _describe(catalog, "Old Hit", "Artist 1", year=2015, release_date="2015-03-01",
                    genres=["k-pop"])
    picker = FakePicker()
    answer = await _librarian(
        catalog,
        FakeParser(PlaylistQuery(artists=("Artist 1", "Artist 2", "Artist 3"),
                                 date_from="2026-01-01", date_to="2026-12-31")),
        picker,
    ).ask(topic="x", want=3)
    assert answer.outcome == PICKED
    assert sorted(picker.calls[0]["shown"]) == ["Song 1", "Song 2", "Song 3"]


async def test_the_catalog_steps_aside_when_it_is_not_the_place_to_ask(catalog):
    # Fewer described songs than asked for: not one model call is made.
    await _kpop_shelf(catalog, n=3)
    parser = FakeParser()
    answer = await _librarian(catalog, parser).ask(topic="kpop", want=5)
    assert answer.outcome == SMALL and answer.size == 3 and parser.calls == []

    await _kpop_shelf(catalog)
    # What is on the charts today is not something a list of songs knows.
    picker = FakePicker()
    answer = await _librarian(
        catalog, FakeParser(PlaylistQuery(needs_web=True)), picker,
    ).ask(topic="what is trending", want=5)
    assert answer.outcome == NEEDS_WEB and picker.calls == []
    # Too few songs meet the request to fill it.
    answer = await _librarian(
        catalog, FakeParser(PlaylistQuery(artists=("Artist 1",))), picker,
    ).ask(topic="artist 1", want=5)
    assert (answer.outcome, answer.matched) == (THIN, 1) and picker.calls == []
    assert answer.picks == []


async def test_a_failed_model_call_is_an_answer_not_an_exception(catalog):
    await _kpop_shelf(catalog)
    parser = FakeParser()
    parser.error = ModelError("model call failed: 500")
    assert (await _librarian(catalog, parser).ask(topic="kpop", want=5)).outcome == FAILED
    picker = FakePicker()
    picker.error = ModelError("model call failed: 500")
    answer = await _librarian(
        catalog, FakeParser(PlaylistQuery(genres=("k-pop",))), picker,
    ).ask(topic="kpop", want=5)
    assert answer.outcome == FAILED and answer.picks == []


async def test_without_an_embedding_tags_still_rank(catalog):
    await _kpop_shelf(catalog)
    embedder = FakeEmbedder()
    embedder.error = ModelError("embedding failed: 429")
    answer = await _librarian(
        catalog, FakeParser(PlaylistQuery(moods=("workout",))), embedder=embedder,
    ).ask(topic="workout", want=5)
    assert answer.outcome == PICKED and answer.matched == 6


async def test_vectors_from_another_embeddings_model_are_not_compared(catalog):
    await _kpop_shelf(catalog)
    catalog._db.execute("UPDATE tracks SET embed_model = 'older-model'")
    # No tags asked for and no comparable vectors: nothing ties any song to
    # the request, so the catalog has no answer.
    answer = await _librarian(
        catalog, FakeParser(PlaylistQuery(vibe="anything")),
    ).ask(topic="anything", want=5)
    assert (answer.outcome, answer.matched) == (THIN, 0)


async def test_what_this_server_voted_out_or_cannot_find_is_not_offered(catalog):
    await _kpop_shelf(catalog)
    url = "https://youtu.be/s1"
    await catalog.remember("Song 1", "Artist 1", {
        "title": "Song 1", "artist": "Artist 1", "url": url, "thumbnail": "", "duration": 200,
    })
    await catalog.serve("1", "t_kpop", "kpop", [url])
    await catalog.feedback("1", url, "unfit")
    await catalog.mark_dead("Song 2", "Artist 2")
    picker = FakePicker()
    await _librarian(catalog, FakeParser(PlaylistQuery(genres=("k-pop",))), picker).ask(
        topic="kpop", want=5, server_id="1", topic_key="t_kpop",
    )
    shown = picker.calls[0]["shown"]
    assert "Song 1" not in shown and "Song 2" not in shown and len(shown) == 10


# ── the builder asks the catalog before the web ──────────────────────────


class FakeLibrarian:
    def __init__(self, answer=None):
        self.answer = answer or CatalogAnswer(SMALL)
        self.calls: list[dict] = []

    async def ask(self, **kwargs):
        self.calls.append(kwargs)
        return self.answer


def _answer(numbers, **fields):
    return CatalogAnswer(
        PICKED,
        picks=[{"title": f"Song {n}", "artist": f"Artist {n}", "reason": f"fits {n}"}
               for n in numbers],
        note="Chosen from the catalog.", criteria=("is kpop",),
        size=500, matched=80, considered=80, query=PlaylistQuery(genres=("k-pop",)),
        **fields,
    )


@pytest.fixture
async def builder(service, sid, catalog):
    node = service.node
    service.catalog = catalog

    async def load_tracks(identifier):
        node.loads.append(identifier)
        if not identifier.startswith("ytmsearch:"):
            return node.default_result if "://" in identifier else LoadResult(kind="empty")
        text = identifier.removeprefix("ytmsearch:")
        artist, _, number = text.partition(" Song ")
        if number.startswith("9"):
            return LoadResult(kind="empty")          # songs 9x cannot be found
        return LoadResult(kind="search", tracks=[make_track(
            title=f"Song {number}", author=artist,
            url=f"https://youtu.be/s{number}", identifier=f"s{number}",
        )])

    node.load_tracks = load_tracks
    await service.repo.update_state(sid, {"voiceChannelId": "55"})
    curator = FakeCurator(per_call=60)
    curator._next = 200                              # the web finds songs 201…
    return AiPlaylistBuilder(
        service, service.repo, curator, daily_search_cap=20,
        rng=random.Random(7), librarian=FakeLibrarian(),
    )


def _create(count=5, topic="kpop", **fields):
    return Action("create_playlist", query=topic, count=count,
                  prompt=f"play {topic}", **fields)


def _saved(repo, sid, name="kpop"):
    return repo.ai_playlists[sid][name]


def _log(saved, kind):
    return [e for e in saved["log"] if e["kind"] == kind]


async def test_a_playlist_the_catalog_can_fill_costs_no_web_search(
    builder, service, sid, guild_id
):
    builder.librarian.answer = _answer([3, 1, 4, 5, 8, 2, 6])
    await builder.build(guild_id, _create())
    saved = _saved(service.repo, sid)
    # In the order the model ranked them, and no more than asked for.
    assert [t["title"] for t in saved["tracks"]] == [
        "Song 3", "Song 1", "Song 4", "Song 5", "Song 8",
    ]
    assert builder.curator.calls == []
    assert saved["basis"] == ["catalog"] and saved["stats"]["searched"] is False
    assert await service.repo.get_ai_usage(sid) is None
    [entry] = _log(saved, "catalog")
    assert entry["outcome"] == "picked" and entry["chosen"] == 7
    assert (entry["size"], entry["considered"]) == (500, 80)
    assert entry["filters"]["genres"] == ["k-pop"]
    assert [p["reason"] for p in _log(saved, "pick")][:2] == ["fits 3", "fits 1"]
    # Asked for a few spare, with the request as heard, for this server.
    [call] = builder.librarian.calls
    assert call["want"] == 7 and call["topic"] == "kpop"
    assert call["prompt"] == "play kpop" and call["server_id"] == sid
    # The topic's pool was not touched: nothing was searched for it.
    assert await service.repo.get_topic_pool("t_kpop") is None


async def test_what_the_catalog_cannot_fill_is_searched_for(
    builder, service, sid, guild_id
):
    builder.librarian.answer = _answer([1, 2, 91])        # 91 has no playable link
    await builder.build(guild_id, _create(count=6))
    saved = _saved(service.repo, sid)
    titles = [t["title"] for t in saved["tracks"]]
    # The catalog's two first, then four the web search found.
    assert titles[:2] == ["Song 1", "Song 2"] and len(titles) == 6
    assert all(int(t.split()[1]) > 200 for t in titles[2:])
    assert saved["basis"] == ["catalog", "web"] and saved["stats"]["skipped"] == 1
    [call] = builder.curator.calls
    # The search was told what is already on the list.
    assert "Artist 1 - Song 1" in call["avoid"]
    assert [e["kind"] for e in saved["log"] if e["kind"] in ("catalog", "search")] == [
        "catalog", "search",
    ]


async def test_catalog_songs_that_cannot_be_played_leave_no_claim_on_the_playlist(
    builder, service, sid, guild_id
):
    builder.librarian.answer = _answer([91, 92, 93])       # none has a playable link
    await builder.build(guild_id, _create(count=3))
    saved = _saved(service.repo, sid)
    assert saved["basis"] == ["web"] and len(saved["tracks"]) == 3
    assert saved["stats"]["skipped"] == 3


async def test_songs_a_search_found_join_the_catalog_for_later_requests(
    builder, service, sid, guild_id, catalog
):
    await builder.build(guild_id, _create())
    # All sixty candidates, not only the five that were used.
    assert (await catalog.stats())["tracks"] == 60
    assert len(await catalog.pending_enrichment(100)) == 60      # all to be described
    assert (await catalog.describe("Song 260", "Artist 260")) is not None


@pytest.mark.parametrize("outcome", [SMALL, NEEDS_WEB, THIN, FAILED])
async def test_no_answer_from_the_catalog_means_a_search_as_before(
    builder, service, sid, guild_id, outcome
):
    builder.librarian.answer = CatalogAnswer(outcome, size=40)
    await builder.build(guild_id, _create())
    saved = _saved(service.repo, sid)
    assert len(builder.curator.calls) == 1 and saved["basis"] == ["web"]
    assert _log(saved, "catalog")[0]["outcome"] == outcome


async def test_a_thorough_request_always_searches(builder, service, sid, guild_id):
    builder.librarian.answer = _answer([1, 2, 3, 4, 5, 6, 7])
    await builder.build(guild_id, _create(effort="thorough"))
    # The catalog may give half of it; the rest is a real search's.
    assert len(builder.curator.calls) == 1
    numbers = [int(t["title"].split()[1]) for t in _saved(service.repo, sid)["tracks"]]
    assert len(numbers) == 5 and sum(n < 200 for n in numbers) == 2


async def test_a_topic_with_a_fresh_pool_is_served_from_it_not_the_catalog(
    builder, service, sid, guild_id
):
    await builder.build(guild_id, _create())            # searched: the pool is filled
    builder.librarian.calls.clear()
    builder.librarian.answer = _answer([1, 2, 3, 4, 5, 6, 7])
    await builder.build(guild_id, _create())
    assert builder.librarian.calls == []
    assert _saved(service.repo, sid, "kpop 2")["basis"] == ["pool"]


async def test_taste_playlists_are_not_the_catalogs_to_answer(
    builder, service, sid, guild_id
):
    service.repo.music_rows = {sid: [
        {"title": "Hit", "artist": "Band", "url": "https://youtu.be/h1", "duration": 200}
    ]}
    builder.librarian.answer = _answer([1, 2, 3, 4, 5, 6, 7])
    await builder.build(guild_id, _create(source="taste"))
    assert builder.librarian.calls == []


async def test_the_catalogs_songs_stand_when_the_search_then_fails(
    builder, service, sid, guild_id
):
    builder.librarian.answer = _answer([1, 2])
    builder.curator.error = CuratorError("curation failed: 500")
    outcome = await builder.build(guild_id, _create(count=6))
    saved = _saved(service.repo, sid)
    assert outcome.tracks == 2 and [t["title"] for t in saved["tracks"]] == ["Song 1", "Song 2"]
    assert _log(saved, "no_search")[0]["why"] == "search-failed"
    assert saved["basis"] == ["catalog", "web"]


async def test_the_catalogs_songs_stand_when_todays_searches_are_spent(
    builder, service, sid, guild_id
):
    builder.daily_search_cap = 0
    builder.librarian.answer = _answer([1, 2])
    outcome = await builder.build(guild_id, _create(count=6))
    assert outcome.tracks == 2 and builder.curator.calls == []
    assert _saved(service.repo, sid)["basis"] == ["catalog"]


async def test_a_catalog_playlist_is_filed_for_doesnt_fit_like_any_other(
    builder, service, sid, guild_id, catalog
):
    builder.librarian.answer = _answer([1, 2, 3, 4, 5, 6, 7])
    await builder.build(guild_id, _create())
    assert await catalog.was_served(sid, "https://youtu.be/s1")
    assert builder.librarian.calls[0]["topic_key"] == "t_kpop"
    assert (await catalog.feedback(sid, "https://youtu.be/s1", "unfit"))["label"] == "kpop"


# ── what the server plays ────────────────────────────────────────────────


def _near(kind, i):
    """One of three directions, each song a little off it."""
    vector = [0.0] * 4
    vector[kind], vector[3] = 1.0, 0.01 * i
    return vector


def test_a_song_close_to_some_of_what_is_played_is_to_taste():
    from jacky.catalog.taste import MIN_PLAYED, tastes

    rows = [{"id": 10 * k + i, "embedding": _near(k, i), "about_embedding": []}
            for k in range(3) for i in range(6)]
    # Two likes, nothing in between; the third kind is never played.
    played = [{**row, "plays": 3} for row in rows if row["id"] in (0, 1, 2, 3, 10, 11, 12, 13)]
    taste = dict(zip([r["id"] for r in rows], tastes(rows, played), strict=True))
    assert min(taste[4], taste[14]) > max(taste[20 + i] for i in range(6))
    assert all(0 <= t <= 1 for t in taste.values())
    assert tastes(rows, played[:MIN_PLAYED - 1]) == []
    assert tastes([], played) == []
    unknown = {"id": 99, "embedding": [], "about_embedding": []}
    assert tastes([*rows, unknown], played)[-1] == 0.0


async def test_taste_decides_between_equals_and_never_against_the_request(catalog):
    for i in range(12):
        await _describe(catalog, f"Loved {i}", "A", genres=["k-pop"], vector=_near(0, i))
        await _describe(catalog, f"Other {i}", "B", genres=["k-pop"], vector=_near(1, i))
        await _describe(catalog, f"Loved But Metal {i}", "C", genres=["metal"],
                        vector=_near(0, i + 20))
    plays = {}
    for i in range(6):
        url = f"https://youtu.be/{i}"
        await catalog.remember(f"Loved {i}", "A", {
            "title": f"Loved {i}", "artist": "A", "url": url, "thumbnail": "", "duration": 1})
        plays[url] = 4

    async def order(source):
        picker = FakePicker()
        librarian = Librarian(
            catalog, FakeParser(PlaylistQuery(genres=("k-pop",))), picker,
            FakeEmbedder([0.7, 0.7, 0.0, 0.0]), plays=source, clock=lambda: NOW, rng=_Still(),
        )
        answer = await librarian.ask(topic="k-pop", want=5, server_id="42")
        return answer, picker.calls[-1]["shown"]

    async def of_server(server_id):
        assert server_id == "42"
        return plays

    async def broken(_server_id):
        raise RuntimeError("offline")

    answer, titles = await order(of_server)
    assert answer.taste == 6
    # Of songs that fit alike, the liked kind first...
    assert all(t.startswith("Loved ") and "Metal" not in t for t in titles[:12])
    # ...and those of the wrong genre behind every one that fits.
    fitting = [i for i, t in enumerate(titles) if "Metal" not in t]
    assert max(fitting) == 23
    answer, _ = await order(broken)
    assert answer.outcome == "picked" and answer.taste == 0
