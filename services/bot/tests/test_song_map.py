"""The map of songs: working it out (catalog/songmap.py) and publishing it
(state/catalog_map.py)."""

import array
import json
import math
import random

import pytest
from tests.test_catalog_browser import PageRepo

from jacky.catalog import Catalog, songmap
from jacky.catalog.retrieve import cosine
from jacky.catalog.store import pack_vector
from jacky.state.catalog_map import (
    CHECK_EVERY_S,
    MAP_EVERY_S,
    CatalogMapPublisher,
    documents,
)

KINDS = [("k-pop", "bright"), ("metal", "dark"), ("jazz", "calm")]


def _songs(per_kind=15, sounds=True, dims=12):
    """Three kinds of song, each around a direction of its own."""
    rng = random.Random(3)
    out = []
    for n in range(per_kind * len(KINDS)):
        kind = n % len(KINDS)
        def vector(kind=kind):
            return array.array("f", [
                (3.0 if d == kind else 0.0) + rng.gauss(0, 0.4) for d in range(dims)
            ])
        out.append({"id": n + 1, "genres": [KINDS[kind][0]], "moods": [KINDS[kind][1]],
                    "embedding": vector(),
                    "about_embedding": vector() if sounds else array.array("f")})
    return out


@pytest.mark.parametrize("sounds", [True, False])
def test_songs_of_a_kind_lie_together_in_a_region_named_after_them(sounds):
    songs = _songs(sounds=sounds)
    built = songmap.build(songs)
    for n, (x, y) in enumerate(built.places):
        assert 0 <= x <= songmap.SIZE and 0 <= y <= songmap.SIZE
        nearest = min((m for m in range(len(songs)) if m != n),
                      key=lambda m: math.dist((x, y), built.places[m]))
        assert nearest % 3 == n % 3
    assert {r["name"] for r in built.regions} == {f"{g} · {m}" for g, m in KINDS}
    assert sum(r["songs"] for r in built.regions) == len(songs)
    for song, region in zip(songs, built.region_of, strict=True):
        assert built.regions[region]["name"].startswith(song["genres"][0])


def test_the_closest_songs_are_the_searchs_own_idea_of_close():
    songs = _songs()
    songs[4]["about_embedding"] = array.array("f")          # judged by its tags alone
    built = songmap.build(songs)

    def similarity(a, b):
        by_tags = cosine(a["embedding"], b["embedding"])
        if not (a["about_embedding"] and b["about_embedding"]):
            return by_tags
        return (by_tags + cosine(a["about_embedding"], b["about_embedding"])) / 2

    for n, song in enumerate(songs):
        expected = sorted((m for m in range(len(songs)) if m != n),
                          key=lambda m: -similarity(song, songs[m]))[:songmap.NEIGHBOURS]
        assert [m for m, _, _ in built.closest[n]] == expected
        for m, near, _ in built.closest[n]:
            assert near == pytest.approx(similarity(song, songs[m]), abs=1e-4)
    # Without sentences there is no telling that two songs sound alike.
    assert not any(sound for _, _, sound in built.closest[4])
    assert any(sound for row in built.closest for _, _, sound in row)


def test_the_same_songs_give_the_same_map():
    assert songmap.build(_songs()) == songmap.build(_songs())


def test_a_large_catalog_is_laid_out_by_a_sample(monkeypatch):
    monkeypatch.setattr(songmap, "LANDMARKS", 30)
    songs = _songs(per_kind=60)
    built = songmap.build(songs)
    middles = [
        [sum(p[a] for p in built.places[k::3]) / 60 for a in (0, 1)] for k in range(3)
    ]
    right = sum(
        min(range(3), key=lambda k: math.dist(place, middles[k])) == n % 3
        for n, place in enumerate(built.places)
    )
    assert right >= 0.95 * len(songs)


def test_too_few_songs_or_all_the_same_is_no_accident():
    assert songmap.build(_songs(per_kind=1)) is None
    assert documents([], None) == ({"songs": 0, "regions": "[]", "pages": []}, {})
    same = [{"id": n, "genres": [], "moods": [], "embedding": array.array("f", [1.0, 0.0]),
             "about_embedding": array.array("f")} for n in range(20)]
    built = songmap.build(same)
    assert len(built.places) == 20 and all(r["name"] == "" for r in built.regions)


# ── publishing ───────────────────────────────────────────────────────────


@pytest.fixture
def catalog():
    store = Catalog(":memory:")
    yield store
    store.close()


async def _fill(catalog, songs):
    await catalog.add_songs([(f"Song {s['id']}", "Act") for s in songs], source="grow")
    rows = {t["title"]: t["id"] for t in await catalog.listing(1000)}
    for s in songs:
        await catalog.save_enrichment(
            rows[f"Song {s['id']}"], facts=None,
            tags={"genres": s["genres"], "moods": s["moods"], "language": "", "year": None},
            embedding=pack_vector(s["embedding"]),
            about_embedding=pack_vector(s["about_embedding"]), embed_model="emb",
        )
    return rows


async def test_the_map_is_published_and_only_a_new_one_is_written(catalog):
    now, repo = [1000.0], PageRepo()
    rows = await _fill(catalog, _songs())
    publisher = CatalogMapPublisher(repo, catalog, "emb", clock=lambda: now[0])
    assert await publisher.job() == CHECK_EVERY_S
    # The index last: it never names a page that is not there yet.
    assert repo.log == [("set", "m0"), ("set", "map")]
    assert repo.pages["map"]["songs"] == 45
    assert len(json.loads(repo.pages["map"]["regions"])) == 3
    places = json.loads(repo.pages["m0"]["places"])
    assert {p[0] for p in places} == set(rows.values())
    song, x, y, region, closest = places[0]
    assert len(closest) == songmap.NEIGHBOURS and all(0 <= c[1] <= 100 for c in closest)

    # Not again for half an hour, and not for a change that moves nothing.
    repo.log.clear()
    await catalog.add_songs([("No Embedding", "Act")], source="grow")
    assert await publisher.job() == MAP_EVERY_S
    now[0] += MAP_EVERY_S
    await publisher.job()
    assert repo.log == []
    # A restarted bot finds the map as it left it.
    await CatalogMapPublisher(repo, catalog, "emb").job()
    assert repo.log == []

    # New tags give the regions new names, and the places stay.
    catalog._db.execute("UPDATE tags SET tag = 'trot' WHERE tag = 'jazz'")
    await publisher.job()
    assert repo.log == [("set", "map")]
    assert "trot · calm" in repo.pages["map"]["regions"]


async def test_embeddings_of_another_model_are_not_on_the_map(catalog):
    repo = PageRepo()
    await _fill(catalog, _songs())
    await CatalogMapPublisher(repo, catalog, "newer").job()
    assert repo.pages == {"map": {"songs": 0, "regions": "[]", "pages": []}}


async def test_a_catalog_that_cannot_be_read_leaves_the_map_alone(catalog, monkeypatch):
    repo = PageRepo()
    await _fill(catalog, _songs())
    await CatalogMapPublisher(repo, catalog, "emb").job()
    before = dict(repo.pages)

    async def unreadable(*_args):
        return None

    monkeypatch.setattr(catalog, "embedded", unreadable)
    await CatalogMapPublisher(repo, catalog, "emb").job()
    assert repo.pages == before
