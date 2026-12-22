"""The Song Catalog panel: the list of songs the bot publishes for the
dashboards, and "run now" for each of the catalog's jobs."""

import datetime
import json

import pytest

from jacky.api.playlist_curator import CuratorSpentError
from jacky.api.song_facts import StoreBusy
from jacky.catalog.enrich import Enricher
from jacky.catalog.grow import LINKS_PER_RUN, NotDone
from jacky.catalog.worker import CatalogWorker
from jacky.state.catalog_jobs import COOLDOWN_S, STALE_S, CatalogRunWatcher, JobRuns
from jacky.state.catalog_tracks import PAGE_IDS, CatalogTracksPublisher, paginate, public
from tests.test_grow import (  # noqa: F401 — fixtures are used by name
    CHART,
    FakeCurator,
    _chart,
    _grower,
    catalog,
    clock,
    service,
)

GUILD = "111111111111111111"


def _link(n, **extra):
    return {"title": f"Song {n}", "artist": "Act", "url": f"https://youtu.be/{n}",
            "thumbnail": f"https://i.ytimg.com/vi/{n}/mqdefault.jpg", "duration": 200, **extra}


# ── the list ─────────────────────────────────────────────────────────────


async def test_a_track_is_listed_with_all_that_is_known_about_it(catalog, clock):  # noqa: F811
    track_id = await catalog.remember("Song 1", "Act", _link(1), source="grow")
    await catalog.save_enrichment(
        track_id, facts={"year": 2019, "release_date": "2019-11-18"},
        tags={"language": "Korean", "genres": ["k-pop"], "moods": ["upbeat", "bright"]},
    )
    await catalog.note_play(GUILD, _link(1))
    await catalog.feedback(GUILD, "https://youtu.be/1", "good")
    [track] = await catalog.listing(10)
    assert public(track) == {
        "id": track_id, "title": "Song 1", "artist": "Act", "origin": "growth",
        "addedAt": int(clock.now), "state": "ready", "described": True,
        "url": "https://youtu.be/1", "thumbnail": "https://i.ytimg.com/vi/1/mqdefault.jpg",
        "duration": 200, "released": "2019-11-18", "year": 2019, "language": "Korean",
        "genres": ["k-pop"], "moods": ["bright", "upbeat"], "plays": 1, "up": 1,
    }


async def test_who_brought_a_song_and_whether_it_can_be_played(catalog):  # noqa: F811
    await catalog.add_songs([("Grown", "A")], source="grow")
    await catalog.add_songs([("Candidate", "A")], source="build")
    await catalog.remember("Asked", "A", _link(1), source="play")
    await catalog.mark_dead("Invented", "A")
    await catalog.remember("Bad link", "A", _link(2))
    await catalog.feedback(GUILD, "https://youtu.be/2", "wrong")
    rows = {t["title"]: public(t) for t in await catalog.listing(10)}
    assert {k: (v["origin"], v["state"]) for k, v in rows.items()} == {
        "Grown": ("growth", "waiting"), "Candidate": ("playlist", "waiting"),
        "Asked": ("play", "ready"), "Invented": ("playlist", "missing"),
        "Bad link": ("playlist", "rejected"),
    }
    # A link people rejected is not handed out.
    assert "url" not in rows["Bad link"] and rows["Bad link"]["down"] == 1


async def test_the_link_listed_is_the_one_that_would_be_played(catalog):  # noqa: F811
    for n in (1, 2, 3):
        await catalog.remember("Song", "Act", _link(n))
    await catalog.feedback(GUILD, "https://youtu.be/1", "wrong")
    await catalog.feedback(GUILD, "https://youtu.be/3", "good")
    [track] = await catalog.listing(10)
    assert track["url"] == (await catalog.known_track("Song", "Act"))["url"]
    assert track["url"] == "https://youtu.be/3"


async def test_nothing_about_a_server_or_a_request_is_published(catalog):  # noqa: F811
    await catalog.remember("Song 1", "Act", _link(1))
    await catalog.serve(GUILD, "t_secret", "a private request", ["https://youtu.be/1"])
    await catalog.feedback(GUILD, "https://youtu.be/1", "unfit")
    text = "".join(paginate(await catalog.listing(10)).values())
    assert GUILD not in text and "secret" not in text and "private" not in text


def test_a_full_page_of_the_longest_values_fits_in_a_document():
    track = {
        "title": "가" * 999, "artist": "가" * 999, "source": "grow", "addedAt": 1.8e9,
        "state": "ready", "described": True, "url": "https://x.test/" + "a" * 285,
        "thumbnail": "https://x.test/" + "a" * 285, "duration": 9999,
        "released": "2019-11-18", "year": 2019, "language": "가" * 99,
        "genres": ["g" * 30] * 20, "moods": ["m" * 30] * 20, "plays": 10**6, "up": 1, "down": 1,
        "about": "가" * 999,
    }
    pages = paginate([{**track, "id": n} for n in range(PAGE_IDS)])
    assert list(pages) == ["p0"] and len(pages["p0"].encode()) < 900_000


class PageRepo:
    def __init__(self):
        self.pages: dict[str, dict] = {}
        self.log: list[tuple[str, str]] = []

    async def get_catalog_page(self, page):
        return self.pages.get(page)

    async def set_catalog_page(self, page, data):
        self.log.append(("set", page))
        self.pages[page] = json.loads(json.dumps(data))

    async def delete_catalog_page(self, page):
        self.log.append(("delete", page))
        self.pages.pop(page, None)


async def test_only_the_pages_that_changed_are_written(catalog):  # noqa: F811
    repo = PageRepo()
    await catalog.add_songs([(f"Song {n}", "Act") for n in range(PAGE_IDS + 5)], source="grow")
    publisher = CatalogTracksPublisher(repo, catalog)
    await publisher.job()
    # The index last: it never names a page that is not there yet.
    assert repo.log == [("set", "p1"), ("set", "p0"), ("set", "index")]
    index = repo.pages["index"]
    assert (index["total"], index["listed"]) == (PAGE_IDS + 5, PAGE_IDS + 5)
    assert [p["id"] for p in index["pages"]] == ["p1", "p0"]
    listed = [t for p in index["pages"] for t in json.loads(repo.pages[p["id"]]["tracks"])]
    assert [t["title"] for t in listed][:2] == [f"Song {PAGE_IDS + 4}", f"Song {PAGE_IDS + 3}"]

    repo.log.clear()
    await publisher.job()
    assert repo.log == []
    await catalog.add_songs([("One more", "Act")], source="build")
    await publisher.job()
    assert repo.log == [("set", "p1"), ("set", "index")]
    # A restarted bot finds everything already there.
    repo.log.clear()
    await CatalogTracksPublisher(repo, catalog).job()
    assert repo.log == []


async def test_a_catalog_that_cannot_be_read_does_not_empty_the_list(
    catalog, monkeypatch,  # noqa: F811
):
    repo = PageRepo()
    await catalog.add_songs([("Song", "Act")], source="grow")
    publisher = CatalogTracksPublisher(repo, catalog)
    await publisher.job()
    repo.log.clear()
    await catalog.add_songs([("Other", "Act")], source="grow")

    def broken(limit):
        raise RuntimeError("disk")

    broken.__name__ = "_listing"
    monkeypatch.setattr(catalog, "_listing", broken)
    await publisher.job()
    assert repo.log == []
    monkeypatch.undo()
    await publisher.job()               # and it is tried again
    assert ("set", "p0") in repo.log


async def test_a_catalog_started_over_takes_its_old_pages_down(catalog):  # noqa: F811
    repo = PageRepo()
    repo.pages["index"] = {"pages": [{"id": "p9", "hash": "x"}, "junk"]}
    repo.pages["p9"] = {"tracks": "[]"}
    await catalog.add_songs([("Song", "Act")], source="grow")
    await CatalogTracksPublisher(repo, catalog).job()
    assert repo.log == [("set", "p0"), ("set", "index"), ("delete", "p9")]


# ── each job, once, now ──────────────────────────────────────────────────


async def test_charts_are_read_again_though_none_is_due(catalog, service, clock):  # noqa: F811
    _chart(service, 2)
    grower = _grower(catalog, service, clock, playlists=[CHART])
    await grower.playlists_job()
    _chart(service, 5)
    await grower.playlists_job()
    assert service.loaded == [CHART]                    # not due
    assert await grower.playlists_now() == (
        "Read 1 chart playlist: 3 new entries, being looked up a few a minute."
    )
    # Asked twice before the job got to them: each entry is queued once.
    assert "nothing new" in await grower.playlists_now()
    await grower.playlists_job()
    assert (await catalog.stats())["grown"] == 5


async def test_charts_that_cannot_be_read_are_said_so(catalog, service, clock):  # noqa: F811
    grower = _grower(catalog, service, clock, playlists=[CHART])
    with pytest.raises(NotDone):                        # not a playlist
        await grower.playlists_now()
    service.fail = True
    with pytest.raises(NotDone):
        await grower.playlists_now()


async def test_a_keyword_is_searched_early_but_never_past_the_daily_limit(
    catalog, service, clock,  # noqa: F811
):
    curator = FakeCurator()
    grower = _grower(catalog, service, clock, curator, keywords=["K-pop", "jazz"],
                     daily_searches=2)
    await grower.keywords_job()
    clock.now += 60
    # Neither the one just searched nor its name on every dashboard.
    text = await grower.keywords_now()
    assert text == "Searched the web for one keyword: 4 new songs."
    assert "jazz" in curator.calls[1]["topic"]
    with pytest.raises(NotDone, match="2 web searches are used up"):
        await grower.keywords_now()
    assert len(curator.calls) == 2
    # The next day, though none is due for a week.
    clock.now += 24 * 3600
    await grower.keywords_now()
    assert "K-pop" in curator.calls[2]["topic"]


async def test_a_failed_search_still_counts_and_an_empty_list_costs_nothing(
    catalog, service, clock,  # noqa: F811
):
    curator = FakeCurator()
    grower = _grower(catalog, service, clock, curator, daily_searches=2)
    with pytest.raises(NotDone, match="no keywords"):
        await grower.keywords_now()
    assert curator.calls == []
    grower.set_custom_keywords(["IU"])
    curator.error = CuratorSpentError("no answer", 1)
    with pytest.raises(NotDone, match="failed"):
        await grower.keywords_now()
    assert await grower.searches_today() == 1


async def test_links_are_looked_up_a_larger_handful_at_a_time(catalog, service, clock):  # noqa: F811
    grower = _grower(catalog, service, clock)
    assert "already" in await grower.links_now()
    await catalog.add_songs([(f"Song {n}", "Act") for n in range(LINKS_PER_RUN + 4)],
                            source="grow")
    assert await grower.links_now() == f"Looked up {LINKS_PER_RUN} songs: 0 found."
    service.fail = True
    with pytest.raises(NotDone, match="after 0 songs"):
        await grower.links_now()


async def test_describing_on_request(catalog):  # noqa: F811
    class Tagger:
        async def tag(self, tracks):
            return {i: {"genres": [], "moods": []} for i in range(len(tracks))}

    class Busy:
        async def lookup(self, title, artist):
            raise StoreBusy

    assert "already" in await Enricher(catalog, None, Tagger()).run_now()
    await catalog.add_songs([("Song", "Act")], source="grow")
    with pytest.raises(NotDone, match="20 minutes"):
        await Enricher(catalog, Busy(), Tagger()).run_now()
    assert await Enricher(catalog, None, Tagger()).run_now() == "Described 1 song."


# ── the request, from the button to the job ──────────────────────────────


class RunRepo:
    def __init__(self):
        self.states: list[dict] = []
        self.deleted: list[tuple[str, str]] = []

    async def set_catalog_jobs(self, data):
        self.states.append(data["jobs"])

    async def delete_catalog_run(self, server_id, job):
        self.deleted.append((server_id, job))


async def _idle():
    return 3600


def _runs(clock, **runs):  # noqa: F811
    repo = RunRepo()
    worker = CatalogWorker({"grow-playlists": _idle, "grow-keywords": _idle},
                           clock=clock, start_delay=0)
    return repo, worker, JobRuns(repo, worker, runs, clock=clock)


async def test_a_run_goes_from_queued_to_done_once_and_then_rests(clock):  # noqa: F811
    ran = []

    async def links():
        ran.append(1)
        return "Looked up 1 song: 1 found."

    repo, worker, jobs = _runs(clock, **{"find-links": links})
    assert await jobs.request("find-links")
    # Pressed again, by anyone, while it waits: still one run.
    assert not await jobs.request("find-links")
    await worker.run_due({})
    assert ran == [1]
    assert [s["find-links"]["state"] for s in repo.states] == ["queued", "running", "done"]
    last = repo.states[-1]["find-links"]
    assert last["text"] == "Looked up 1 song: 1 found."
    assert last["readyAt"] == clock.now + COOLDOWN_S
    assert not await jobs.request("find-links")
    clock.now += COOLDOWN_S
    assert await jobs.request("find-links")


async def test_only_a_job_this_bot_has_can_be_asked_for(clock):  # noqa: F811
    repo, worker, jobs = _runs(clock)
    for name in ("describe", "publish-status", "nonsense", ""):
        assert not await jobs.request(name)
    assert repo.states == [] and not worker._once


async def test_a_run_that_fails_says_why_and_harms_nothing(clock):  # noqa: F811
    async def refused():
        raise NotDone("Used up.")

    async def broken():
        raise RuntimeError("secret detail")

    repo, worker, jobs = _runs(clock, **{"grow-keywords": refused, "describe": broken})
    await jobs.request("grow-keywords")
    await jobs.request("describe")
    await worker.run_due({})
    state = repo.states[-1]
    assert (state["grow-keywords"]["state"], state["grow-keywords"]["text"]) == (
        "failed", "Used up.")
    assert state["describe"]["state"] == "failed"
    assert "secret" not in state["describe"]["text"]


async def test_a_keyword_run_does_not_set_off_the_next_paid_search(clock):  # noqa: F811
    async def run():
        return "ok"

    _, worker, jobs = _runs(clock, **{"grow-keywords": run, "grow-playlists": run})
    await jobs.request("grow-keywords")
    await worker._run_once()
    assert "grow-keywords" not in worker._woken_jobs
    # Reading charts does wake the job that looks up what was found.
    await jobs.request("grow-playlists")
    await worker._run_once()
    assert "grow-playlists" in worker._woken_jobs


async def test_a_requested_run_happens_between_two_jobs(clock):  # noqa: F811
    order = []

    async def first():
        order.append("first")

        async def asked():
            order.append("asked")

        worker.once(asked)
        return 3600

    async def second():
        order.append("second")
        return 3600

    worker = CatalogWorker({"first": first, "second": second}, clock=clock)
    await worker.run_due({})
    assert order == ["first", "asked", "second"]


class Loop:
    def call_soon_threadsafe(self, fn, *args):
        fn(*args)


class Bot:
    loop = Loop()

    def get_guild(self, guild_id):
        return object() if str(guild_id) == GUILD else None


def _change(path, at, kind="ADDED"):
    when = datetime.datetime.fromtimestamp(at, datetime.UTC)
    document = type("D", (), {"reference": type("R", (), {"path": path})(),
                              "update_time": when})()
    return type("C", (), {"type": type("T", (), {"name": kind})(), "document": document})()


async def test_the_watcher_takes_requests_and_clears_every_one(clock):  # noqa: F811
    async def run():
        return "ok"

    repo, worker, jobs = _runs(clock, **{"find-links": run, "describe": run})
    watcher = CatalogRunWatcher(Bot(), repo, jobs)
    path = f"servers/{GUILD}/catalogRuns"
    watcher._on_snapshot([], [
        _change(f"{path}/find-links", clock.now),
        _change(f"{path}/describe", clock.now - STALE_S - 1),       # bot was away
        _change(f"{path}/nonsense", clock.now),
        _change("servers/222222222222222222/catalogRuns/describe", clock.now),  # not our guild
        _change(f"{path}/describe", clock.now, "REMOVED"),
        _change("elsewhere/x", clock.now),
        object(),
    ], None)
    for task in list(watcher._tasks):
        await task
    assert sorted(repo.deleted) == sorted([
        (GUILD, "find-links"), (GUILD, "describe"), (GUILD, "nonsense"),
        ("222222222222222222", "describe"),
    ])
    assert jobs.jobs["find-links"]["state"] == "queued"
    assert jobs.jobs["describe"]["state"] == "idle"
