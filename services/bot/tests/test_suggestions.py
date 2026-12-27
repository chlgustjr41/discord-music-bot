"""Songs suggested to a server: which (catalog/suggest.py), how long one rests
(Catalog.memory), and the list everybody there sees (state/suggestions.py)."""

import array
import asyncio
import datetime

import pytest

from jacky.catalog import Catalog
from jacky.catalog.store import pack_vector
from jacky.catalog.suggest import (
    DAY_S,
    FEW,
    HEARD,
    LIST,
    PER_AREA,
    PER_ARTIST,
    Memory,
    Strength,
    choose,
    rested,
    strengths,
)
from jacky.state.suggestions import AGAIN_S, LIST_S, LOG_S, Suggestions

NOW = 1_800_000_000.0
MODEL = "m"


def _song(n, *vector, about=(), **fields):
    return {"id": n, "artist": f"Act {n}", "embedding": array.array("f", vector),
            "about_embedding": array.array("f", about), **fields}


# ── would they like it ───────────────────────────────────────────────────


def test_a_song_close_to_some_of_what_is_played_beats_one_halfway_between():
    metal = [_song(n, 1, 0, 0, plays=5) for n in (1, 2, 3)]
    lullabies = [_song(n, 0, 1, 0, plays=5) for n in (4, 5, 6)]
    found = strengths([_song(10, 1, 0.1, 0), _song(11, 1, 1, 0)], metal + lullabies)
    assert [s.id for s in sorted(found, key=lambda s: -s.score)] == [10, 11]


def test_the_reason_is_the_song_that_speaks_loudest():
    played = [_song(1, 1, 0, plays=1), _song(2, 1, 0, plays=30), _song(3, 0, 1, plays=99)]
    [found] = strengths([_song(10, 1, 0.05)], played)
    assert found.because == 2 and found.artist == "Act 10"


def test_a_song_is_no_reason_to_suggest_itself():
    played = [_song(1, 1, 0, plays=50), _song(2, 0, 1, plays=1)]
    assert strengths([_song(1, 1, 0)], played) == []        # alike to nothing else
    assert strengths([_song(9, 1, 0)], []) == [] == strengths([], played)


# ── is it rested ─────────────────────────────────────────────────────────


@pytest.mark.parametrize("memory, days", [
    (lambda at: Memory(played={1: at}), 30),
    (lambda at: Memory(played={1: at}, skipped={1: at}), 90),
    (lambda at: Memory(served={1: at}), 7),
    (lambda at: Memory(suggested={1: (at, 1)}), 7),
    (lambda at: Memory(suggested={1: (at, 2)}), 14),
    (lambda at: Memory(suggested={1: (at, 3)}), 28),
    (lambda at: Memory(suggested={1: (at, 50)}), 90),
])
def test_a_song_is_not_suggested_in_the_first_half_of_its_rest_then_returns_slowly(memory, days):
    def after(share):
        return rested(1, memory(NOW - share * days * DAY_S), NOW)
    assert after(0) == after(0.5) == 0
    assert after(0.75) == pytest.approx(0.5)
    assert after(1) == after(3) == 1


def test_nothing_known_of_a_song_means_rested():
    assert rested(1, Memory(), NOW) == 1


def test_a_suggestion_that_was_taken_is_not_held_against_the_song():
    long_ago, since = NOW - 40 * DAY_S, NOW - 35 * DAY_S
    ignored = Memory(suggested={1: (long_ago, 5)})
    taken = Memory(suggested={1: (long_ago, 5)}, played={1: since})
    assert rested(1, ignored, NOW) == 0
    assert rested(1, taken, NOW) == 1


# ── the list ─────────────────────────────────────────────────────────────


def _found(count, **fields):
    """Songs 1 … count, the first the best."""
    return [Strength(n, f"Act {n}", 100 - n / 10, 900, **fields) for n in range(1, count + 1)]


def test_the_best_rested_songs_are_listed_best_first():
    assert [s.id for s in choose(_found(40), Memory(), NOW)] == list(range(1, LIST + 1))


def test_resting_queued_and_listed_songs_are_left_out():
    memory = Memory(suggested={1: (NOW - DAY_S, 1)})
    ids = [s.id for s in choose(_found(40), memory, NOW, have=[2], waiting=[3], want=5)]
    assert ids == [4, 5, 6, 7, 8]


def test_a_song_on_its_way_back_stands_below_where_it_belongs():
    memory = Memory(played={1: NOW - 29.9 * DAY_S})             # 99% rested
    ids = [s.id for s in choose(_found(40), memory, NOW)]
    assert 1 in ids and ids[0] == 2


def test_no_artist_or_area_fills_the_list():
    songs = [Strength(n, "IU" if n <= 6 else f"Act {n}", 100 - n, 900) for n in range(1, 41)]
    areas = {n: 0 if n <= 20 else n % 5 + 1 for n in range(1, 41)}
    ids = [s.id for s in choose(songs, Memory(), NOW, areas=areas)]
    assert len(ids) == LIST
    assert ids[:PER_ARTIST] == [1, 2] and not {3, 4, 5, 6} & set(ids)
    assert sum(areas[i] == 0 for i in ids) == PER_AREA
    # What is on the list already counts too.
    more = [s.id for s in choose(songs, Memory(), NOW, areas=areas, have=[1, 2], want=4)]
    assert not {3, 4, 5, 6} & set(more) and sum(areas[i] == 0 for i in more) == PER_AREA - 2


def test_a_server_with_one_taste_gets_a_full_list_of_it():
    ids = choose(_found(40), Memory(), NOW, areas=dict.fromkeys(range(1, 41), 0))
    assert len(ids) == LIST


def test_only_a_few_were_played_here_before():
    memory = Memory(played=dict.fromkeys(range(1, 21), NOW - 60 * DAY_S))
    picked = choose(_found(40), memory, NOW)
    assert [s.heard > 0 for s in picked].count(True) == HEARD and len(picked) == LIST


def test_when_all_that_fits_is_resting_the_list_is_shorter_not_worse():
    songs = _found(200)
    memory = Memory(suggested={n: (NOW, 1) for n in range(1, 96)})
    assert [s.id for s in choose(songs, memory, NOW)] == [96, 97, 98, 99, 100]


def test_each_time_nobody_takes_a_song_is_counted_until_it_is_played():
    ago = NOW - 100 * DAY_S
    memory = Memory(suggested={1: (ago, 2), 2: (ago, 2)}, played={2: ago + 1})
    assert {s.id: s.times for s in choose(_found(3), memory, NOW)} == {1: 3, 2: 1, 3: 1}


# ── a server's list ──────────────────────────────────────────────────────


class Clock:
    now = NOW

    def __call__(self):
        return self.now


class Repo:
    def __init__(self):
        self.state, self.rows, self.reads = {}, [], 0

    async def get_state(self, _server_id):
        return self.state

    async def music_history_top(self, _server_id, limit):
        self.reads += 1
        return sorted(self.rows, key=lambda r: -r["playCount"])[:limit]

    async def music_history_recent(self, _server_id, limit):
        return sorted(self.rows, key=lambda r: r["addedAt"], reverse=True)[:limit]


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def catalog(clock):
    catalog = Catalog(":memory:", clock=clock)
    yield catalog
    catalog.close()


@pytest.fixture
def repo():
    return Repo()


def _add(catalog, n, *vector, link=True):
    catalog._db.execute(
        "INSERT INTO tracks (id, title, artist, source, added_at, enriched_at, embedding, "
        "embed_model) VALUES (?, ?, ?, 'grow', 0, 1, ?, ?)",
        (n, f"Song {n}", f"Act {n}", pack_vector(vector), MODEL),
    )
    catalog._add_alias(f"Song {n}", f"Act {n}", n)
    if link:
        catalog._db.execute("INSERT INTO urls (url, track_id, added_at) VALUES (?, ?, 0)",
                            (f"u{n}", n))
    catalog._db.commit()


@pytest.fixture
def played(catalog, repo, clock):
    """Song 100 is played all the time; songs 1 … 40 are like it, 1 the most."""
    _add(catalog, 100, 1, 0)
    for n in range(1, 41):
        _add(catalog, n, 1, n / 100)
    log(repo, 100, 20, clock.now)


@pytest.fixture
def listed(catalog, repo, clock):
    return Suggestions(repo, catalog, MODEL, clock=clock)


def log(repo, n, count, at, **fields):
    repo.rows.append({
        "url": f"u{n}", "title": f"Song {n}", "artist": f"Act {n}", "playCount": count,
        "addedAt": datetime.datetime.fromtimestamp(at, datetime.UTC), **fields,
    })


def ids(answer):
    return [s["id"] for s in answer["songs"]]


async def test_everybody_gets_the_same_list_and_it_holds_still(listed, repo, played, clock):
    first, second = await asyncio.gather(listed.read("1"), listed.read("1"))
    assert first == second == {
        "made": int(NOW),
        "songs": [{"id": n, "because": 100, "heard": 0} for n in range(1, LIST + 1)],
    }
    clock.now += LIST_S - 60
    assert await listed.read("1") == first
    assert repo.reads == 1                  # the play log was read once


async def test_a_restarted_bot_goes_on_with_the_same_list(listed, catalog, repo, played, clock):
    first = await listed.read("1")
    assert await Suggestions(repo, catalog, MODEL, clock=clock).read("1") == first


async def test_the_next_list_has_other_songs_and_the_first_ones_come_back_later(
    listed, played, clock,
):
    first = await listed.read("1")
    await listed.saw("1", first["made"], ids(first))
    clock.now += DAY_S
    second = await listed.read("1")
    assert not set(ids(first)) & set(ids(second)) and len(ids(second)) == LIST
    clock.now += 8 * DAY_S
    assert ids(await listed.read("1")) == ids(first)


async def test_a_list_nobody_looked_at_suggested_nothing(listed, catalog, played, clock):
    first = await listed.read("1")
    clock.now += DAY_S
    assert ids(await listed.read("1")) == ids(first)
    assert catalog._one("SELECT COUNT(*) FROM suggestions")[0] == LIST


async def test_only_the_songs_looked_at_rest(listed, played, clock):
    first = await listed.read("1")
    await listed.saw("1", first["made"], [1, 2, 3])
    clock.now += DAY_S
    assert ids(await listed.read("1")) == list(range(4, 4 + LIST))


async def test_looking_again_does_not_start_the_rest_again(listed, catalog, played, clock):
    first = await listed.read("1")
    await listed.saw("1", first["made"], ids(first))
    clock.now += 3600
    await listed.saw("1", first["made"], ids(first))
    seen = catalog._all("SELECT DISTINCT seen_at FROM suggestions")
    assert [row["seen_at"] for row in seen] == [NOW]


async def test_what_one_server_looked_at_says_nothing_of_another(listed, catalog, played):
    first = await listed.read("1")
    await listed.saw("2", first["made"], ids(first))
    assert catalog._one("SELECT COUNT(*) FROM suggestions WHERE seen_at IS NOT NULL")[0] == 0


async def test_songs_join_when_most_were_taken_without_a_change_to_the_rest(
    listed, catalog, repo, played, clock,
):
    first = await listed.read("1")
    clock.now += 5                                  # at once, if need be
    for n in (1, 2, 3, 4):
        await catalog.note_end("1", f"u{n}", finished=True)
    taken = await listed.read("1")
    assert ids(taken) == ids(first)[4:]             # ten are left: enough
    repo.state = {"currentTrack": {"url": "u5"},
                  "queue": [{"url": f"u{n}"} for n in (6, 7, 8, 9)]}
    more = await listed.read("1")
    assert more["made"] == first["made"]
    assert ids(more)[:10] == ids(first)[4:]
    # Five left, and as many new ones as make it a full list again.
    assert ids(more)[10:] == list(range(15, 15 + LIST - (FEW - 1)))


async def test_other_songs_are_there_at_once_when_somebody_asks_for_them(
    listed, catalog, repo, played, clock,
):
    first = await listed.read("1")
    await listed.saw("1", first["made"], [1, 2, 3])
    # Two at the same moment, and within the second the list was made in.
    second, same = await asyncio.gather(*(listed.renew("1", first["made"]) for _ in range(2)))
    assert second == same == await listed.read("1")
    assert second["made"] > first["made"] and ids(second) == list(range(15, 15 + LIST))
    # Those nobody had looked at do not rest: they may be on the one after that.
    third = await listed.renew("1", second["made"])
    assert ids(third) == list(range(4, 4 + 11)) + [29, 30, 31]
    # A press more does not read the play log once more.
    assert repo.reads == 1
    clock.now += LOG_S
    await listed.renew("1", third["made"])
    assert repo.reads == 2


async def test_the_list_stays_when_there_are_no_other_songs(listed, catalog, repo, clock):
    _add(catalog, 100, 1, 0)
    log(repo, 100, 5, clock.now)
    _add(catalog, 1, 1, 0.1)
    first = await listed.read("1")
    assert ids(first) == [1]
    assert await listed.renew("1", first["made"]) == first == await listed.read("1")


async def test_a_look_that_found_too_little_is_not_repeated_at_once(
    listed, catalog, repo, clock,
):
    _add(catalog, 100, 1, 0)
    log(repo, 100, 5, clock.now)
    _add(catalog, 1, 1, 0.1)
    assert ids(await listed.read("1")) == [1]
    _add(catalog, 2, 1, 0.2)
    assert ids(await listed.read("1")) == [1] and repo.reads == 1
    clock.now += AGAIN_S
    assert ids(await listed.read("1")) == [1, 2] and repo.reads == 2


async def test_a_new_list_does_not_wait_for_the_last_look_of_the_old_one(
    listed, catalog, repo, clock,
):
    _add(catalog, 100, 1, 0)
    log(repo, 100, 5, clock.now)
    _add(catalog, 1, 1, 0.1)
    first = await listed.read("1")
    clock.now += LIST_S - 60
    assert await listed.read("1") == first          # looked for more, and found none
    clock.now += 60
    second = await listed.read("1")
    assert second["made"] == int(clock.now) and ids(second) == [1]


async def test_with_everything_resting_the_play_log_is_not_read_at_every_request(
    listed, repo, played, clock,
):
    first = await listed.read("1")
    await listed.saw("1", first["made"], ids(first))
    for _ in range(4):                                      # until all 40 were shown
        clock.now += LIST_S
        after = await listed.read("1")
        await listed.saw("1", after["made"] or 1, ids(after) or [1])
    assert after == {"made": 0, "songs": []}
    reads = repo.reads
    clock.now += 60
    assert await listed.read("1") == after and repo.reads == reads


async def test_a_server_that_played_nothing_is_suggested_nothing(listed, catalog, repo):
    _add(catalog, 1, 1, 0)
    assert await listed.read("1") == {"made": 0, "songs": []}
    log(repo, 77, 3, NOW)                   # a song the catalog does not know
    assert await listed.read("2") == {"made": 0, "songs": []}


async def test_every_song_ever_played_counts_not_only_the_hundred_most_played(
    listed, catalog, repo, played, clock,
):
    """What was wrong before: a song played once, on a server with more than a
    hundred songs, was suggested as if it were new."""
    for n in range(200, 330):
        log(repo, n, 9, clock.now)
    log(repo, 1, 1, clock.now - DAY_S)
    log(repo, 2, 1, clock.now - 60 * DAY_S)
    answer = await listed.read("1")
    assert 1 not in ids(answer)
    assert {s["id"]: s["heard"] for s in answer["songs"]}[2] == int(clock.now - 60 * DAY_S)


async def test_only_songs_that_can_be_played_are_suggested(listed, catalog, played):
    _add(catalog, 50, 1, 0.001, link=False)
    _add(catalog, 51, 1, 0.002)
    catalog._vote("u51", "down")
    catalog._db.commit()
    assert not {50, 51} & set(ids(await listed.read("1")))


async def test_the_whole_catalog_is_looked_at_part_by_part(listed, played, monkeypatch):
    whole = ids(await listed.read("1"))
    monkeypatch.setattr("jacky.state.suggestions.PAGE", 7)
    assert ids(await listed.read("2")) == whole


async def test_a_catalog_that_cannot_be_read_is_not_an_empty_list(listed, catalog, played):
    catalog.close()
    assert await listed.read("1") is None


# ── what the catalog remembers ───────────────────────────────────────────


async def test_only_the_last_time_a_song_played_says_whether_it_was_skipped(catalog, clock):
    for n in (1, 2, 3, 4, 5):
        _add(catalog, n, 1, 0)

    async def end(n, **how):
        clock.now += 1
        await catalog.note_end("1", f"u{n}", **how)
    await end(1, finished=False, position_s=12)         # early
    await end(2, finished=False, position_s=90)         # late
    await end(3, finished=False, position_s=12)
    await end(3, finished=True)                         # and heard to its end since
    await catalog.note_end("2", "u4", finished=False, position_s=1)     # on another server
    await end(5, finished=False)                        # nobody knows where
    memory = await catalog.memory("1", [])
    assert set(memory.skipped) == {1} and set(memory.played) == {1, 2, 3, 5}


async def test_plays_are_known_by_link_or_by_name(catalog):
    _add(catalog, 1, 1, 0)
    _add(catalog, 2, 1, 0)
    memory = await catalog.memory("1", [
        ({"url": "u1"}, 50.0), ({"url": "u1"}, 40.0),
        ({"url": "another link", "title": "SONG 2", "artist": "act 2"}, 60.0),
        ({"url": "unknown", "title": "Else"}, 70.0),
    ])
    assert memory.played == {1: 50.0, 2: 60.0}


async def test_two_songs_that_turn_out_to_be_one_stay_one_on_the_list(catalog, listed, played):
    before = ids(await listed.read("1"))
    await catalog._call(catalog._merge, 1, 2)
    assert ids(await listed.read("1")) == [n for n in before if n != 2]


async def test_an_ai_playlist_prefers_what_was_neither_played_nor_suggested_lately(
    catalog, listed, played, clock,
):
    async def last_here(server_id="1"):
        return {r["id"]: r["served_at"] for r in await catalog.search(server_id=server_id)}
    assert set((await last_here()).values()) == {None}
    first = await listed.read("1")
    assert (await last_here())[1] is None               # not looked at yet
    await listed.saw("1", first["made"], ids(first))
    clock.now += 60
    await catalog.note_end("1", "u30", finished=True)
    await catalog.serve("1", "kpop", "K-pop", ["u31"])
    here = await last_here()
    assert here[1] == NOW and here[30] == here[31] == NOW + 60 and here[40] is None
    assert set((await last_here("2")).values()) == {None}
