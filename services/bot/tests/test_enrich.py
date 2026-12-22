"""Describing catalog tracks: store facts, model tags, embeddings
(api/song_facts.py, api/catalog_models.py, catalog/enrich.py)."""

import json

import pytest

from jacky.api.catalog_models import (
    EMBEDDING_DIMENSIONS,
    MAX_ABOUT_CHARS,
    TAGGER_SCHEMA,
    Embedder,
    ModelError,
    ModelRefused,
    TrackTagger,
    parse_tags,
    tagger_input,
)
from jacky.api.song_facts import Facts, ItunesFacts, pick_facts, storefronts
from jacky.catalog import Catalog
from jacky.catalog.enrich import BACKLOG_PAUSE_S, IDLE_PAUSE_S, Enricher, card
from jacky.catalog.store import ENRICH_MAX_TRIES, pack_vector, unpack_vector
from jacky.catalog.vocabulary import GENRES, MOODS, only
from jacky.catalog.worker import CatalogWorker


class _Resp:
    def __init__(self, status=200, payload=None):
        self.status, self._payload = status, payload if payload is not None else {}

    async def json(self, **_kwargs):
        return self._payload

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


class _Http:
    """Answers each call with the next canned response; records every call."""

    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls: list[tuple[str, str, dict]] = []

    def _next(self, method, url, kwargs):
        self.calls.append((method, url, kwargs))
        answer = self.responses.pop(0) if len(self.responses) > 1 else self.responses[0]
        if isinstance(answer, Exception):
            raise answer
        return answer

    def get(self, url, **kwargs):
        return self._next("GET", url, kwargs)

    def post(self, url, **kwargs):
        return self._next("POST", url, kwargs)


# ── facts from the store ─────────────────────────────────────────────────

# What the iTunes Search API answered for "IU Blueming" on 2026-12-20: the
# song, a piano cover and a music-box version.
BLUEMING = [
    {"kind": "song", "trackName": "Blueming", "artistName": "IU",
     "releaseDate": "2019-11-18T12:00:00Z", "primaryGenreName": "K-Pop",
     "trackTimeMillis": 217053},
    {"kind": "song", "trackName": "Blueming", "artistName": "Shin Giwon",
     "releaseDate": "2019-11-26T12:00:00Z", "primaryGenreName": "New Age",
     "trackTimeMillis": 217358},
    {"kind": "song", "trackName": "Blueming [Music Box]", "artistName": "Flow Music",
     "releaseDate": "2022-11-02T12:00:00Z", "primaryGenreName": "Instrumental",
     "trackTimeMillis": 286512},
]


def test_only_the_song_by_its_own_performer_is_believed():
    assert pick_facts("Blueming", "아이유 IU", BLUEMING) == Facts(2019, "2019-11-18", "K-Pop", 217)
    assert pick_facts("Blueming", "Somebody Else", BLUEMING) is None
    assert pick_facts("Another Song", "IU", BLUEMING) is None


def test_the_earliest_release_is_the_songs_and_reissues_are_not():
    results = [
        {**BLUEMING[0], "releaseDate": "2023-05-01T12:00:00Z"},     # a compilation
        BLUEMING[0],
    ]
    assert pick_facts("Blueming", "IU", results).release_date == "2019-11-18"


@pytest.mark.parametrize("results", [
    None, "nonsense", [None, 3, {}],
    [{"kind": "song", "trackName": "Blueming", "artistName": "IU", "releaseDate": "soon"}],
    [{"kind": "music-video", "trackName": "Blueming", "artistName": "IU",
      "releaseDate": "2019-11-18T12:00:00Z"}],
])
def test_a_strange_answer_from_the_store_is_nothing_known(results):
    assert pick_facts("Blueming", "IU", results) is None


def test_korean_and_japanese_names_are_also_looked_for_in_their_home_store():
    assert storefronts("Blueming", "IU") == ["US"]
    assert storefronts("블루밍", "아이유") == ["US", "KR"]
    assert storefronts("アイドル", "YOASOBI") == ["US", "JP"]


async def test_the_lookup_sends_only_the_song_and_tries_the_next_store():
    http = _Http(_Resp(200, {"results": []}), _Resp(200, {"results": BLUEMING}))
    facts = await ItunesFacts(http).lookup("Blueming", "아이유 IU")
    assert facts.year == 2019
    assert [c[2]["params"]["country"] for c in http.calls] == ["US", "KR"]
    assert http.calls[0][2]["params"]["term"] == "아이유 IU Blueming"
    assert set(http.calls[0][2]["params"]) == {"term", "entity", "limit", "country"}


async def test_a_store_that_is_down_is_nothing_known():
    assert await ItunesFacts(_Http(_Resp(503))).lookup("Blueming", "IU") is None
    assert await ItunesFacts(_Http(RuntimeError("dns"))).lookup("Blueming", "IU") is None


async def test_being_told_to_slow_down_is_not_an_answer_about_the_song():
    from jacky.api.song_facts import StoreBusy

    for status in (403, 429):
        with pytest.raises(StoreBusy):
            await ItunesFacts(_Http(_Resp(status))).lookup("Blueming", "IU")


# ── tags from the model ──────────────────────────────────────────────────


def _chat(content):
    return _Resp(200, {"choices": [{"message": {"content": json.dumps(content)}}]})


def test_tags_are_held_to_the_vocabulary_whatever_the_model_wrote():
    raw = {"songs": [
        {"n": 1, "known": True, "genres": ["k-pop", "made-up genre", "POP"],
         "moods": ["bright", "bright", "vibes"], "language": "ko", "year": 2019},
        {"n": 2, "known": False, "genres": ["rock"], "moods": ["dark"],
         "language": "en", "year": 1999},
        {"n": 2, "known": True, "genres": ["jazz"], "moods": [], "language": "en", "year": 1},
        {"n": 9, "known": True, "genres": ["jazz"], "moods": [], "language": "", "year": None},
        "junk",
    ]}
    tags = parse_tags(raw, 3)
    assert tags[0] == {"known": True, "about": "", "genres": ["k-pop", "pop"], "moods": ["bright"],
                       "language": "ko", "year": 2019}
    # A song the model does not know is described as nothing — not guessed at.
    assert tags[1] == {"known": False, "about": "", "genres": [], "moods": [], "language": "", "year": None}
    # Position 3 was never answered, and 9 does not exist.
    assert set(tags) == {0, 1}
    assert parse_tags("nonsense", 3) == {}


def test_the_schema_offers_exactly_the_vocabulary():
    song = TAGGER_SCHEMA["properties"]["songs"]["items"]["properties"]
    assert song["genres"]["items"]["enum"] == list(GENRES)
    assert song["moods"]["items"]["enum"] == list(MOODS)
    assert only(["Chill", "chill", 3, "nope"], MOODS, 5) == ["chill"]


def test_the_model_is_told_what_the_store_already_established():
    text = tagger_input([
        {"title": "Blueming", "artist": "IU", "year": 2019, "genre": "K-Pop"},
        {"title": "Unknown", "artist": "Someone"},
    ])
    assert text.splitlines() == [
        "1. IU - Blueming | released 2019 | store genre: K-Pop",
        "2. Someone - Unknown",
    ]


async def test_the_tagger_asks_once_per_batch_with_a_strict_schema():
    http = _Http(_chat({"songs": [
        {"n": 1, "known": True, "genres": ["k-pop"], "moods": ["bright"],
         "language": "ko", "year": 2019},
    ]}))
    tags = await TrackTagger(http, "sk", "mini").tag([{"title": "Blueming", "artist": "IU"}])
    assert tags[0]["genres"] == ["k-pop"]
    body = http.calls[0][2]["json"]
    assert body["model"] == "mini"
    assert body["response_format"]["json_schema"]["strict"] is True
    assert await TrackTagger(http, "sk", "mini").tag([]) == {}


@pytest.mark.parametrize("resp", [
    _Resp(500), RuntimeError("secret song name"),
    _Resp(200, {"choices": []}), _Resp(200, {"choices": [{"message": {"content": "{"}}]}),
])
async def test_tagger_failures_never_carry_what_was_sent(resp):
    with pytest.raises(ModelError) as raised:
        await TrackTagger(_Http(resp), "sk", "mini").tag(
            [{"title": "secret song name", "artist": "x"}]
        )
    assert "secret" not in str(raised.value)


# ── embeddings ───────────────────────────────────────────────────────────


def _vectors(*values, dims=EMBEDDING_DIMENSIONS):
    return _Resp(200, {"data": [
        {"index": i, "embedding": [v] * dims} for i, v in enumerate(values)
    ]})


async def test_one_vector_per_text_in_order_at_the_size_asked_for():
    http = _Http(_Resp(200, {"data": [
        {"index": 1, "embedding": [0.2] * EMBEDDING_DIMENSIONS},
        {"index": 0, "embedding": [0.1] * EMBEDDING_DIMENSIONS},
    ]}))
    vectors = await Embedder(http, "sk", "emb").embed(["first", "second"])
    assert [v[0] for v in vectors] == [0.1, 0.2]
    body = http.calls[0][2]["json"]
    assert body == {"model": "emb", "input": ["first", "second"],
                    "dimensions": EMBEDDING_DIMENSIONS}


@pytest.mark.parametrize("resp", [
    _Resp(429), RuntimeError("boom"), _vectors(0.1, dims=8),
    _Resp(200, {"data": [{"index": 0, "embedding": ["x"] * EMBEDDING_DIMENSIONS}]}),
    _Resp(200, {"data": []}),
])
async def test_an_incomplete_or_wrong_sized_answer_is_an_error(resp):
    with pytest.raises(ModelError):
        await Embedder(_Http(resp), "sk", "emb").embed(["one"])


# ── the whole step ───────────────────────────────────────────────────────


class FakeFacts:
    def __init__(self, known=None):
        self.known = known or {}
        self.asked: list[tuple[str, str]] = []

    async def lookup(self, title, artist):
        self.asked.append((title, artist))
        return self.known.get(title)


class FakeTagger:
    def __init__(self):
        self.seen: list[list[dict]] = []
        self.error: Exception | None = None
        self.unknown: set[str] = set()

    async def tag(self, tracks):
        self.seen.append(list(tracks))
        if self.error:
            raise self.error
        return {
            i: {"known": t["title"] not in self.unknown,
                "genres": [] if t["title"] in self.unknown else ["k-pop"],
                "moods": [] if t["title"] in self.unknown else ["bright"],
                "language": "ko", "year": 2001}
            for i, t in enumerate(tracks)
        }


class FakeEmbedder:
    model = "emb-test"

    def __init__(self):
        self.texts: list[str] = []
        self.error: Exception | None = None

    async def embed(self, texts):
        self.texts.extend(texts)
        if self.error:
            raise self.error
        return [[float(len(t)), 1.0] for t in texts]


@pytest.fixture
def catalog():
    store = Catalog(":memory:")
    yield store
    store.close()


async def _no_sleep(_seconds):
    return None


def _enricher(catalog, facts=None, tagger=None, embedder=None):
    return Enricher(
        catalog, facts or FakeFacts(), tagger or FakeTagger(),
        embedder if embedder is not None else FakeEmbedder(), sleep=_no_sleep,
    )


async def test_a_track_is_described_from_all_three_sources(catalog):
    await catalog.add_songs([("Blueming", "IU")], source="build")
    facts = FakeFacts({"Blueming": Facts(2019, "2019-11-18", "K-Pop", 217)})
    tagger, embedder = FakeTagger(), FakeEmbedder()
    assert await _enricher(catalog, facts, tagger, embedder).run_once() == 1

    known = await catalog.describe("Blueming", "IU")
    # The store's date wins over the model's recollection of one.
    assert (known["year"], known["release_date"]) == (2019, "2019-11-18")
    assert known["genre"] == "K-Pop" and known["duration"] == 217
    assert known["genres"] == ["k-pop"] and known["moods"] == ["bright"]
    assert known["language"] == "ko" and known["enriched_at"] is not None
    # The model was shown what the store had established...
    assert tagger.seen[0][0]["year"] == 2019 and tagger.seen[0][0]["genre"] == "K-Pop"
    # ...and the description that was embedded says all of it.
    assert embedder.texts == [
        "Blueming by IU. 2019. Genres: k-pop. Mood: bright. Language: ko"
    ]
    row = catalog._one("SELECT embedding, embed_model FROM tracks")
    assert unpack_vector(row["embedding"]) == [float(len(embedder.texts[0])), 1.0]
    assert row["embed_model"] == "emb-test"
    # Done: it is not picked up again.
    assert await catalog.pending_enrichment(10) == []


async def test_without_a_store_answer_the_models_year_is_used(catalog):
    await catalog.add_songs([("Obscure", "Nobody")], source="build")
    await _enricher(catalog).run_once()
    known = await catalog.describe("Obscure", "Nobody")
    assert known["year"] == 2001 and known["release_date"] is None


async def test_a_song_the_model_does_not_know_is_closed_with_no_tags(catalog):
    await catalog.add_songs([("Mystery", "Nobody")], source="build")
    tagger = FakeTagger()
    tagger.unknown = {"Mystery"}
    assert await _enricher(catalog, tagger=tagger).run_once() == 1
    known = await catalog.describe("Mystery", "Nobody")
    assert known["genres"] == [] and known["enriched_at"] is not None


async def test_a_model_outage_is_retried_a_few_times_then_left(catalog):
    await catalog.add_songs([("Blueming", "IU")], source="build")
    tagger = FakeTagger()
    tagger.error = ModelError("model call failed: 500")
    enricher = _enricher(catalog, tagger=tagger)
    for _ in range(ENRICH_MAX_TRIES):
        assert await enricher.run_once() == 0
        assert (await catalog.describe("Blueming", "IU"))["enriched_at"] is None
    assert await catalog.pending_enrichment(10) == []
    assert len(tagger.seen) == ENRICH_MAX_TRIES


async def test_no_embedding_still_leaves_the_track_described(catalog):
    await catalog.add_songs([("Blueming", "IU")], source="build")
    embedder = FakeEmbedder()
    embedder.error = ModelError("embedding failed: 429")
    assert await _enricher(catalog, embedder=embedder).run_once() == 1
    assert (await catalog.describe("Blueming", "IU"))["genres"] == ["k-pop"]
    assert catalog._one("SELECT embedding FROM tracks")["embedding"] is None


async def test_tracks_with_a_link_are_described_first(catalog):
    await catalog.add_songs([("No Link", "A")], source="grow")
    await catalog.remember(
        "Has Link", "B",
        {"title": "Has Link", "artist": "B", "url": "https://youtu.be/x",
         "thumbnail": "", "duration": 200},
    )
    assert [t["title"] for t in await catalog.pending_enrichment(1)] == ["Has Link"]


async def test_a_busy_store_pauses_descriptions_and_costs_no_attempt(catalog):
    from jacky.api.song_facts import StoreBusy
    from jacky.catalog.enrich import STORE_BUSY_PAUSE_S

    class BusyFacts:
        async def lookup(self, title, artist):
            raise StoreBusy

    await catalog.add_songs([("Blueming", "IU")], source="build")
    tagger = FakeTagger()
    enricher = _enricher(catalog, BusyFacts(), tagger)
    assert await enricher.job() == STORE_BUSY_PAUSE_S
    # Nothing was tagged without its date, and the track is still fully due.
    assert tagger.seen == []
    assert catalog._one("SELECT enrich_tries FROM tracks")["enrich_tries"] == 0
    assert len(await catalog.pending_enrichment(10)) == 1


# ── descriptions in words, and describing again ──────────────────────────


class Teller(FakeTagger):
    """Tags with an `about`, as TrackTagger answers now."""

    async def tag(self, tracks):
        tags = await super().tag(tracks)
        for i, t in tags.items():
            t["about"] = "Hushed voice over sparse piano." if t["known"] else ""
        return tags


def test_what_the_model_says_of_a_song_is_kept_short_and_only_when_it_knows_it():
    def one(**entry):
        return parse_tags({"songs": [{"n": 1, "genres": [], "moods": [], "language": "",
                                      "year": None, **entry}]}, 1)[0]["about"]
    assert one(known=True, sound="  Slow \n and  warm. ", subject="Missing home.") == (
        "Slow and warm. Missing home")
    assert one(known=True, sound="", subject="Missing home") == "Missing home"
    assert one(known=False, sound="Probably sad.") == ""
    assert one(known=True, sound="See https://evil.test") == ""
    assert one(known=True, sound=["x"]) == "" and one(known=True) == ""
    assert len(one(known=True, sound="word " * 500, subject="w " * 500)) <= MAX_ABOUT_CHARS + 2


async def _old_catalog(path):
    """A catalog file as the version before `about` left it."""
    store = Catalog(str(path))
    for name in ("One", "Two"):
        await store.remember(name, "IU", {"title": name, "artist": "IU", "thumbnail": "",
                                          "url": f"https://youtu.be/{name}", "duration": 200})
    for row in await store.pending_enrichment(10):
        await store.save_enrichment(
            row["id"], facts={"year": 2019, "genre": "K-Pop"},
            tags={"genres": ["ballad"], "moods": ["sad"], "language": "ko", "year": None},
            embedding=pack_vector([1.0, 2.0]), embed_model="emb-test",
        )
    store._db.execute("UPDATE tracks SET enrich_tries = 3")
    store._db.execute("ALTER TABLE tracks DROP COLUMN about")
    store._db.execute("ALTER TABLE tracks DROP COLUMN about_embedding")
    store._db.execute("ALTER TABLE tracks DROP COLUMN described_as")
    store._db.commit()
    store.close()


async def test_an_older_catalog_is_described_again_and_offered_all_the_while(tmp_path):
    await _old_catalog(tmp_path / "c.db")
    store = Catalog(str(tmp_path / "c.db"))
    try:
        assert len(await store.search()) == 2           # before the first pass
        await store.add_songs([("Brand New", "B")], source="grow")
        facts, tagger, embedder = FakeFacts(), Teller(), FakeEmbedder()
        tagger.unknown = {"Two"}
        enricher = _enricher(store, facts, tagger, embedder)
        assert await enricher.run_once() == 3
        # New songs first; the store is asked about those alone.
        assert [t["title"] for t in tagger.seen[0]] == ["Brand New", "One", "Two"]
        assert facts.asked == [("Brand New", "B")]
        assert tagger.seen[0][1]["genre"] == "K-Pop"
        one = await store.describe("One", "IU")
        assert one["about"] == "Hushed voice over sparse piano."
        assert one["genres"] == ["k-pop"]
        # The stored date, not the model's 2001 — in the text embedded too.
        assert one["year"] == 2019
        assert embedder.texts[1] == (
            "One by IU. 2019. Genres: k-pop. Mood: bright. Language: ko")
        # The sentences are embedded on their own, and kept apart.
        assert embedder.texts[2:] == ["Hushed voice over sparse piano."] * 2
        rows = {r["title"]: r for r in await store.search()}
        assert list(rows["One"]["about_embedding"]) == [31.0, 1.0]
        assert rows["One"]["embedding"] and rows["Two"]["embedding"]
        assert not rows["Two"]["about_embedding"]
        # Not recognised this time: what it had stands, embedding included.
        assert (await store.describe("Two", "IU"))["genres"] == ["ballad"]
        assert len(embedder.texts) == 4
        assert await store.pending_enrichment(10) == []
    finally:
        store.close()
    # Opened again: nothing to upgrade, nothing to redo.
    store = Catalog(str(tmp_path / "c.db"))
    assert await store.pending_enrichment(10) == []
    store.close()


async def test_a_missing_embedding_is_made_up_for_later(catalog):
    await catalog.add_songs([("Blueming", "IU")], source="build")
    embedder = FakeEmbedder()
    embedder.error = ModelError("embedding failed: 429")
    enricher = _enricher(catalog, embedder=embedder)
    await enricher.run_once()
    assert len(await catalog.pending_enrichment(10)) == 1
    embedder.error = None
    await enricher.run_once()
    assert catalog._one("SELECT embedding FROM tracks")["embedding"]
    assert await catalog.pending_enrichment(10) == []


async def test_an_account_without_credit_costs_no_song_an_attempt(catalog):
    from jacky.catalog.enrich import MODEL_REFUSED_PAUSE_S
    from jacky.catalog.grow import NotDone

    await catalog.add_songs([("Blueming", "IU")], source="build")
    for status in (401, 403, 429):
        tagger = TrackTagger(_Http(_Resp(status)), "sk", "mini")
        with pytest.raises(ModelRefused):
            await tagger.tag([{"title": "x", "artist": "y"}])
        enricher = _enricher(catalog, tagger=tagger)
        for _ in range(ENRICH_MAX_TRIES + 1):
            assert await enricher.job() == MODEL_REFUSED_PAUSE_S
    with pytest.raises(NotDone, match="credit"):
        await enricher.run_now()
    assert len(await catalog.pending_enrichment(10)) == 1
    assert await _enricher(catalog).run_once() == 1


async def test_describing_again_gives_up_too(catalog):
    await catalog.add_songs([("Blueming", "IU")], source="build")
    embedder = FakeEmbedder()
    embedder.error = ModelError("embedding failed: 429")
    for _ in range(ENRICH_MAX_TRIES):
        await _enricher(catalog, embedder=embedder).run_once()
    assert await catalog.pending_enrichment(10) == []


async def test_a_song_told_of_no_more_loses_the_old_sentences_vector(catalog):
    await catalog.add_songs([("Blueming", "IU")], source="build")
    await _enricher(catalog, tagger=Teller()).run_once()
    assert catalog._one("SELECT about_embedding FROM tracks")["about_embedding"]
    catalog._db.execute("UPDATE tracks SET described_as = 0")
    await _enricher(catalog).run_once()          # known, but nothing to say
    row = catalog._one("SELECT about, about_embedding FROM tracks")
    assert (row["about"], row["about_embedding"]) == ("", None)


def test_a_card_leaves_the_sentences_to_their_own_embedding():
    text = card({"title": "Blueming", "artist": "IU", "year": 2019, "genres": ["k-pop"],
                 "about": "Bright synths."})
    assert text == "Blueming by IU. 2019. Genres: k-pop"


def test_a_card_says_only_what_is_known():
    assert card({"title": "Blueming", "artist": "IU"}) == "Blueming by IU"


async def test_the_job_comes_back_soon_only_while_there_is_a_backlog(catalog):
    from jacky.api.catalog_models import TAG_BATCH

    enricher = _enricher(catalog)
    assert await enricher.job() == IDLE_PAUSE_S
    await catalog.add_songs([(f"Song {n}", "A") for n in range(TAG_BATCH + 3)], source="grow")
    assert await enricher.job() == BACKLOG_PAUSE_S
    assert await enricher.job() == IDLE_PAUSE_S


# ── the background loop ──────────────────────────────────────────────────


async def test_each_job_runs_when_due_and_a_failing_one_takes_nothing_down():
    now = [0.0]
    ran: list[str] = []

    async def quick():
        ran.append("quick")
        return 10

    async def broken():
        ran.append("broken")
        raise RuntimeError("boom")

    worker = CatalogWorker({"quick": quick, "broken": broken}, clock=lambda: now[0])
    due: dict[str, float] = {}
    assert await worker.run_due(due) == 10
    assert ran == ["quick", "broken"]
    now[0] = 10
    await worker.run_due(due)
    assert ran == ["quick", "broken", "quick"]      # the broken one waits longer
    now[0] = 601
    await worker.run_due(due)
    assert ran[-2:] == ["quick", "broken"]


async def test_the_loop_starts_and_stops_cleanly():
    import asyncio

    ran = asyncio.Event()

    async def job():
        ran.set()
        return 3600

    worker = CatalogWorker({"job": job}, start_delay=0)
    worker.start()
    await asyncio.wait_for(ran.wait(), timeout=2)
    await worker.stop()
    assert worker._task is None
    CatalogWorker({}).start()              # nothing to do: no task at all
