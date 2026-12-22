"""The catalog on the session dashboard: 👍 / 👎 pressed there (trackVote /
trackFeedback on the server document), and the growth panel (keywords people
add, and the status the bot writes back)."""

import asyncio
import datetime

import pytest

from jacky.catalog import Catalog
from jacky.catalog.grow import Grower
from jacky.catalog.worker import CatalogWorker
from jacky.feedback import WEB_VOTE_WINDOW_S, WEB_VOTES_PER_WINDOW, FeedbackHandler
from jacky.state.grow_keywords import (
    PER_SERVER,
    STATUS_EVERY_S,
    Entry,
    GrowKeywordWatcher,
    GrowStatusPublisher,
    accept,
    read_entry,
)
from jacky.state.listener import ServerDocListener
from jacky.state.track_feedback import publish_track_feedback
from tests.conftest import make_track

URL = "https://www.youtube.com/watch?v=now"
TRACK = {"title": "Blueming", "artist": "IU", "url": URL, "thumbnail": "", "duration": 218}


@pytest.fixture
def catalog():
    store = Catalog(":memory:")
    yield store
    store.close()


def _vote(verdict="good", voter="browser-1", url=URL, **extra):
    return {"url": url, "verdict": verdict, "voter": voter, "at": "2026-12-20T10:00:00Z",
            **extra}


# ── a vote from the dashboard ────────────────────────────────────────────


async def test_a_dashboard_vote_counts_for_the_track_that_is_playing(catalog):
    handler = FeedbackHandler(catalog)
    voter, verdict, text = await handler.record_web("123", _vote("wrong"), TRACK)
    assert (voter, verdict) == ("browser-1", "wrong")
    # Plain words: the dashboard does not render Discord's markdown.
    assert "won't be picked for Blueming again" in text and "*" not in text
    assert await catalog.rejected() == {URL}


async def test_a_vote_for_anything_else_is_not_counted(catalog):
    handler = FeedbackHandler(catalog)
    other = _vote("wrong", url="https://www.youtube.com/watch?v=someone-elses")
    _, _, text = await handler.record_web("123", other, TRACK)
    assert "no longer playing" in text
    _, _, text = await handler.record_web("123", _vote("wrong"), None)
    assert "no longer playing" in text
    assert await catalog.rejected() == set()
    assert catalog._one("SELECT COUNT(*) FROM signals")[0] == 0


@pytest.mark.parametrize("vote", [
    None, "good", 7, [], {}, {"url": URL}, _vote(verdict="delete"), _vote(voter=""),
    _vote(voter=None), _vote(url=""), _vote(url=None), _vote(verdict=None),
    {"url": {"a": 1}, "verdict": "good", "voter": "x"},
])
async def test_a_malformed_vote_is_nothing(catalog, vote):
    assert await FeedbackHandler(catalog).record_web("123", vote, TRACK) is None
    assert catalog._one("SELECT COUNT(*) FROM signals")[0] == 0


async def test_one_browser_counts_once_and_a_dashboard_is_rate_limited(catalog):
    now = [0.0]
    handler = FeedbackHandler(catalog, clock=lambda: now[0])
    await handler.record_web("123", _vote("good"), TRACK)
    _, _, text = await handler.record_web("123", _vote("good"), TRACK)
    assert "already" in text
    assert catalog._one("SELECT up FROM votes WHERE url = ?", URL)["up"] == 1
    # Made-up voter names do not get past the per-server limit.
    for n in range(WEB_VOTES_PER_WINDOW + 5):
        _, _, text = await handler.record_web("123", _vote("good", voter=f"v{n}"), TRACK)
    assert "Too many votes" in text
    # Every attempt counts toward the limit, the repeated one included.
    assert catalog._one("SELECT up FROM votes WHERE url = ?", URL)["up"] == (
        WEB_VOTES_PER_WINDOW - 1
    )
    # Another server's dashboard is not affected, and the limit passes.
    _, _, text = await handler.record_web("999", _vote("good", voter="z"), TRACK)
    assert "right track" in text
    now[0] += WEB_VOTE_WINDOW_S + 1
    _, _, text = await handler.record_web("123", _vote("good", voter="later"), TRACK)
    assert "right track" in text


async def test_a_dashboard_voter_and_a_discord_user_are_different_people(catalog):
    await catalog.note_play("123", TRACK)
    handler = FeedbackHandler(catalog)
    from jacky.catalog import url_key

    await handler.record(123, 7, "good", url_key(URL))
    await handler.record_web("123", _vote("good", voter="7"), TRACK)
    assert catalog._one("SELECT up FROM votes WHERE url = ?", URL)["up"] == 2


async def test_doesnt_fit_from_the_dashboard_needs_a_playlist_behind_it(catalog):
    handler = FeedbackHandler(catalog)
    _, _, text = await handler.record_web("123", _vote("unfit"), TRACK)
    assert "wasn't chosen for a playlist" in text
    await catalog.remember("Blueming", "IU", TRACK)
    await catalog.serve("123", "t_kpop", "kpop", [URL])
    _, _, text = await handler.record_web("123", _vote("unfit", voter="b2"), TRACK)
    assert "“kpop”" in text and await catalog.unfit("t_kpop") == {"blueming|iu"}


# ── what the dashboard is told ───────────────────────────────────────────


class _Holder:
    def __init__(self, repo, catalog):
        self.repo, self.catalog = repo, catalog


async def test_the_dashboard_is_told_where_the_playing_link_stands(service, sid, catalog):
    holder = _Holder(service.repo, catalog)
    await publish_track_feedback(holder, sid, URL)
    assert service.repo.states[sid]["trackFeedback"] == {
        "url": URL, "up": 0, "down": 0, "rejected": False,
        "canUnfit": False, "label": "", "last": None,
    }
    await catalog.remember("Blueming", "IU", TRACK)
    await catalog.serve(sid, "t_kpop", "kpop", [URL])
    await catalog.feedback(sid, URL, "wrong")
    await publish_track_feedback(holder, sid, URL, last={"voter": "b", "verdict": "wrong",
                                                         "text": "Got it"})
    shown = service.repo.states[sid]["trackFeedback"]
    assert (shown["down"], shown["rejected"], shown["canUnfit"], shown["label"]) == (
        1, True, True, "kpop",
    )
    assert shown["last"]["text"] == "Got it"


async def test_nothing_is_published_without_a_catalog_or_a_link(service, sid, catalog):
    await publish_track_feedback(_Holder(service.repo, None), sid, URL)
    await publish_track_feedback(_Holder(service.repo, catalog), sid, None)
    await publish_track_feedback(_Holder(service.repo, catalog), sid, {"x": 1})
    assert "trackFeedback" not in service.repo.states[sid]


async def test_a_track_that_starts_is_published_with_its_votes(
    service, sid, guild_id, catalog
):
    service.catalog = catalog
    await catalog.feedback(sid, URL, "good")
    track = make_track(title="Blueming", author="IU", url=URL)
    assert await service.start_current_track(guild_id, track, dict(TRACK))
    shown = service.repo.states[sid]["trackFeedback"]
    assert (shown["url"], shown["up"]) == (URL, 1)
    # Without a catalog the field is simply never written.
    service.catalog = None
    del service.repo.states[sid]["trackFeedback"]
    await service.start_current_track(guild_id, track, dict(TRACK))
    assert "trackFeedback" not in service.repo.states[sid]


async def test_a_track_resumed_after_a_restart_keeps_its_buttons(
    service, sid, guild_id, catalog
):
    service.catalog = catalog
    await catalog.feedback(sid, URL, "wrong")
    assert await service.resume_track(guild_id, dict(TRACK), position_ms=30_000)
    shown = service.repo.states[sid]["trackFeedback"]
    assert (shown["url"], shown["down"], shown["rejected"]) == (URL, 1, True)


# ── the listener: trackVote in, trackFeedback out ────────────────────────


@pytest.fixture
def listener(service, sid, catalog):
    service.catalog = catalog
    service.bot.catalog = catalog
    service.bot.repo = service.repo
    service.bot.feedback = FeedbackHandler(catalog)
    return ServerDocListener(service.bot, service.repo, service, sid)


async def test_a_vote_written_by_the_dashboard_is_placed_answered_and_cleared(
    listener, service, sid, catalog
):
    old = {"currentTrack": TRACK, "trackVote": None}
    new = {"currentTrack": TRACK, "trackVote": _vote("wrong")}
    await service.repo.update_state(sid, new)
    await listener._handle_changes(old, new)
    state = service.repo.states[sid]
    assert state["trackVote"] is None
    assert await catalog.rejected() == {URL}
    shown = state["trackFeedback"]
    assert (shown["url"], shown["down"], shown["rejected"]) == (URL, 1, True)
    assert shown["last"]["voter"] == "browser-1" and shown["last"]["verdict"] == "wrong"
    assert "won't be picked" in shown["last"]["text"]


@pytest.mark.parametrize("vote", ["junk", 7, {"verdict": "good"}, {"url": 3, "voter": []}])
async def test_a_junk_vote_is_cleared_and_changes_nothing(listener, service, sid, catalog, vote):
    await listener._handle_changes({"currentTrack": TRACK}, {"currentTrack": TRACK,
                                                              "trackVote": vote})
    state = service.repo.states[sid]
    assert state["trackVote"] is None and "trackFeedback" not in state
    assert catalog._one("SELECT COUNT(*) FROM signals")[0] == 0


async def test_a_vote_does_not_swallow_a_command_in_the_same_write(
    listener, service, sid, monkeypatch
):
    seen = []

    async def set_volume(guild_id, volume):
        seen.append(volume)

    monkeypatch.setattr(service, "set_volume", set_volume)
    await listener._handle_changes(
        {"currentTrack": TRACK, "volume": 80},
        {"currentTrack": TRACK, "volume": 40, "trackVote": _vote("good")},
    )
    assert seen == [40]


async def test_without_a_catalog_a_vote_is_only_cleared(service, sid):
    listener = ServerDocListener(service.bot, service.repo, service, sid)
    await listener._handle_changes({}, {"currentTrack": TRACK, "trackVote": _vote()})
    assert service.repo.states[sid]["trackVote"] is None


# ── keyword documents ────────────────────────────────────────────────────


class _Stamp:
    def __init__(self, seconds):
        self._seconds = seconds

    def timestamp(self):
        return self._seconds


def _doc(server="111111111111111111", doc="d1", keyword="K-pop", at=100.0, **extra):
    return f"servers/{server}/growKeywords/{doc}", {
        "keyword": keyword, "addedBy": "someone", "addedAt": _Stamp(at), **extra,
    }


def test_a_keyword_document_is_read_without_trusting_any_of_it():
    entry = read_entry(*_doc(status="scheduled", lastAdded=4, hacked=True))
    assert (entry.server_id, entry.doc_id, entry.keyword, entry.added_at) == (
        "111111111111111111", "d1", "K-pop", 100.0,
    )
    assert entry.shown == {"status": "scheduled", "lastAdded": 4}
    # Not a usable keyword: kept (to be marked invalid), never searched.
    assert read_entry(*_doc(keyword="https://evil.test")).keyword == ""
    assert read_entry(*_doc(keyword={"a": 1})).keyword == ""
    # A pending or missing timestamp is "the beginning of time", not a crash.
    path, data = _doc()
    assert read_entry(path, {**data, "addedAt": None}).added_at == 0.0
    # Not one of ours at all.
    for path in ("servers/abc/growKeywords/d1", "elsewhere/1/growKeywords/d1",
                 "servers/111111111111111111/growKeywords/a/b/c", None, 5):
        assert read_entry(path, data) is None
    assert read_entry("servers/111111111111111111/growKeywords/d1", "junk") is None


def test_each_server_gets_its_oldest_ten_and_duplicates_count_once():
    entries = [read_entry(*_doc(doc=f"d{n:02d}", keyword=f"genre {n:02d}", at=n))
               for n in range(PER_SERVER + 3)]
    entries.append(read_entry(*_doc(doc="dup", keyword="GENRE 00", at=999)))
    entries.append(read_entry(*_doc(doc="bad", keyword="x", at=0)))
    entries.append(read_entry(*_doc(server="222222222222222222", doc="o", keyword="jazz", at=5)))
    accepted = accept(entries)
    by_id = {e.doc_id: e.accepted for e in entries}
    assert sum(by_id[f"d{n:02d}"] for n in range(PER_SERVER + 3)) == PER_SERVER
    assert by_id["d00"] and not by_id[f"d{PER_SERVER:02d}"]
    # The same keyword again takes no extra place; junk takes none; another
    # server has its own ten.
    assert by_id["dup"] and not by_id["bad"] and by_id["o"]
    assert len(accepted) == PER_SERVER + 2


class _Loop:
    def call_soon_threadsafe(self, fn, *args):
        fn(*args)


class _Bot:
    def __init__(self, guilds=(111111111111111111,)):
        self.loop = _Loop()
        self._guilds = set(guilds)

    def get_guild(self, guild_id):
        return object() if guild_id in self._guilds else None


class _Snap:
    def __init__(self, path, data):
        self.reference = type("Ref", (), {"path": path})()
        self._data = data

    def to_dict(self):
        if isinstance(self._data, Exception):
            raise self._data
        return self._data


class _Worker:
    def __init__(self):
        self.woken: list[str] = []

    def wake(self, name):
        self.woken.append(name)


def _grower(catalog, **kwargs):
    kwargs.setdefault("daily_searches", 2)
    return Grower(catalog, None, object(), clock=lambda: 1_800_000_000.0, **kwargs)


def test_keywords_added_on_a_dashboard_reach_the_grower_and_wake_it(catalog):
    grower, worker = _grower(catalog, keywords=["K-pop"]), _Worker()
    watcher = GrowKeywordWatcher(_Bot(), None, grower, worker)
    docs = [
        _Snap(*_doc(doc="a", keyword="IU")),
        _Snap(*_doc(doc="b", keyword="game soundtracks", at=200)),
        _Snap(*_doc(server="999999999999999999", doc="c", keyword="polka")),   # not our guild
        _Snap("servers/111111111111111111/growKeywords/d", RuntimeError("boom")),
        _Snap("junk", {}),
    ]
    watcher._on_snapshot(docs, None, None)
    assert list(grower.all_keywords().values()) == ["K-pop", "IU", "game soundtracks"]
    assert [e.doc_id for e in watcher.entries] == ["a", "b"]
    assert worker.woken == ["grow-keywords", "publish-status"]
    # The same documents again (the bot's own status write echoes back):
    # nothing to search, only the status to look at.
    worker.woken.clear()
    watcher._on_snapshot(docs, None, None)
    assert worker.woken == ["publish-status"]
    # Removed on the dashboard: gone from the grower.
    watcher._on_snapshot(docs[1:], None, None)
    assert list(grower.all_keywords().values()) == ["K-pop", "game soundtracks"]


async def test_keywords_seen_before_discord_is_ready_are_picked_up_after(catalog):
    # The first snapshot can beat the gateway: no guild is known yet.
    grower, worker, bot = _grower(catalog), _Worker(), _Bot(guilds=())
    watcher = GrowKeywordWatcher(bot, None, grower, worker)
    watcher._on_snapshot([_Snap(*_doc(doc="a", keyword="IU"))], None, None)
    assert grower.all_keywords() == {} and watcher.entries == []
    assert worker.woken == ["publish-status"]
    bot._guilds.add(111111111111111111)
    repo = _Repo()
    await GrowStatusPublisher(repo, catalog, grower, watcher).job()
    assert list(grower.all_keywords().values()) == ["IU"]
    assert worker.woken[-1] == "grow-keywords"
    assert [doc for _, doc, _ in repo.keyword_updates] == ["a"]
    # And a server the bot leaves stops being searched for.
    bot._guilds.clear()
    await GrowStatusPublisher(repo, catalog, grower, watcher).job()
    assert grower.all_keywords() == {}


async def test_a_status_with_fewer_fields_is_not_rewritten_forever(catalog):
    grower = _grower(catalog, keyword_every_s=7 * 86400)
    watcher = GrowKeywordWatcher(_Bot(), None, grower, _Worker())
    # Searched once, and now pushed over the limit by older documents: the
    # document still carries the numbers from when it was searched.
    stale = read_entry(*_doc(doc="zz", keyword="late one", at=999, status="scheduled",
                             lastRunAt=5.0, lastAdded=3, nextRunAt=9.0))
    older = [read_entry(*_doc(doc=f"d{n:02d}", keyword=f"genre {n:02d}", at=n))
             for n in range(PER_SERVER)]
    watcher.apply([*older, stale])
    repo = _Repo()
    publisher = GrowStatusPublisher(repo, catalog, grower, watcher)
    await publisher.job()
    assert ("111111111111111111", "zz", {"status": "over-limit"}) in repo.keyword_updates
    # The write echoes back as a snapshot with every old field still there.
    repo.keyword_updates.clear()
    echoed = read_entry(*_doc(doc="zz", keyword="late one", at=999, status="over-limit",
                              lastRunAt=5.0, lastAdded=3, nextRunAt=9.0))
    watcher.apply([*older, echoed])
    await publisher.job()
    assert [doc for _, doc, _ in repo.keyword_updates if doc == "zz"] == []


# ── what the bot writes back ─────────────────────────────────────────────


class _Repo:
    def __init__(self):
        self.status: list[dict] = []
        self.keyword_updates: list[tuple[str, str, dict]] = []

    async def set_catalog_status(self, data):
        self.status.append(data)

    async def update_grow_keyword(self, server_id, doc_id, data):
        self.keyword_updates.append((server_id, doc_id, data))


async def test_the_dashboard_is_shown_the_catalog_and_its_schedule(catalog):
    await catalog.add_songs([("Song A", "Act"), ("Song B", "Act")], source="grow")
    await catalog.remember("Blueming", "IU", TRACK)
    grower = _grower(catalog, keywords=["K-pop"], keyword_every_s=7 * 86400)
    repo = _Repo()
    publisher = GrowStatusPublisher(repo, catalog, grower, interval_hours=168)
    assert await publisher.job() == STATUS_EVERY_S
    [status] = repo.status
    assert (status["songs"], status["playable"], status["grown"]) == (3, 1, 2)
    # Anyone can read this document, so it names no song.
    assert status["addedLately"] == 3 and status["recent"] == []
    assert "Blueming" not in str(status)
    assert status["schedule"] == {
        "keywordsEnabled": True, "intervalHours": 168, "dailySearches": 2,
        "searchesToday": 0, "perServerLimit": PER_SERVER,
    }
    assert status["builtinKeywords"] == [{
        "keyword": "K-pop", "lastRunAt": 0.0, "lastAdded": 0, "nextRunAt": 0.0,
        "status": "queued",
    }]
    assert status["playlists"] == []
    # Nothing changed: nothing is written again.
    await publisher.job()
    assert len(repo.status) == 1
    await catalog.add_songs([("Song C", "Act")], source="grow")
    await publisher.job()
    assert len(repo.status) == 2 and repo.status[-1]["songs"] == 4


async def test_each_keyword_document_is_told_where_it_stands_once(catalog):
    grower = _grower(catalog, keyword_every_s=7 * 86400)
    watcher = GrowKeywordWatcher(_Bot(), None, grower, _Worker())
    entries = [read_entry(*_doc(doc=f"d{n:02d}", keyword=f"genre {n:02d}", at=n))
               for n in range(PER_SERVER + 1)]
    entries.append(read_entry(*_doc(doc="bad", keyword="x")))
    watcher.apply(entries)
    repo = _Repo()
    publisher = GrowStatusPublisher(repo, catalog, grower, watcher)
    await publisher.job()
    written = {doc: data for _, doc, data in repo.keyword_updates}
    assert written["d00"] == {"status": "queued", "lastRunAt": 0.0, "lastAdded": 0,
                              "nextRunAt": 0.0}
    assert written[f"d{PER_SERVER:02d}"] == {"status": "over-limit"}
    assert written["bad"] == {"status": "invalid"}
    # Only what changed is written the next time round.
    repo.keyword_updates.clear()
    await publisher.job()
    assert repo.keyword_updates == []
    await catalog.set_grow_state("kw:genre00", at=1_800_000_000.0, count=7)
    await publisher.job()
    assert repo.keyword_updates == [("111111111111111111", "d00", {
        "status": "scheduled", "lastRunAt": 1_800_000_000.0, "lastAdded": 7,
        "nextRunAt": 1_800_000_000.0 + 7 * 86400,
    })]


async def test_keywords_are_marked_off_when_this_bot_cannot_search(catalog):
    grower = Grower(catalog, None, None, daily_searches=2)        # no model key
    watcher = GrowKeywordWatcher(_Bot(), None, grower, _Worker())
    watcher.apply([read_entry(*_doc())])
    repo = _Repo()
    await GrowStatusPublisher(repo, catalog, grower, watcher).job()
    assert repo.keyword_updates == [("111111111111111111", "d1", {"status": "off"})]
    assert repo.status[0]["schedule"]["keywordsEnabled"] is False


# ── waking the worker ────────────────────────────────────────────────────


async def test_a_woken_job_runs_now_instead_of_waiting_out_its_pause():
    ran: list[str] = []
    again = asyncio.Event()

    async def slow():
        ran.append("slow")
        if len(ran) > 1:
            again.set()
        return 3600

    worker = CatalogWorker({"slow": slow}, start_delay=0)
    worker.start()
    for _ in range(50):
        await asyncio.sleep(0.01)
        if ran:
            break
    assert ran == ["slow"]
    worker.wake("not-a-job")                    # ignored
    worker.wake("slow")
    await asyncio.wait_for(again.wait(), timeout=2)
    assert ran == ["slow", "slow"]
    await worker.stop()


async def test_a_job_woken_while_it_runs_comes_straight_back():
    # A keyword added while the keyword job is mid-search: the job could not
    # have seen it, so its "come back in half an hour" must not stand.
    worker = None
    ran: list[int] = []

    async def job():
        ran.append(len(ran))
        if len(ran) == 1:
            worker.wake("job")
        return 3600

    now = [100.0]
    worker = CatalogWorker({"job": job}, start_delay=0, clock=lambda: now[0])
    due: dict[str, float] = {}
    assert await worker.run_due(due) == 1.0
    now[0] += 1.0
    assert await worker.run_due(due) == 3600
    assert ran == [0, 1]


def test_dates_are_plain_numbers_the_dashboard_can_read(catalog):
    # Epoch seconds, as `searchedAt` in a playlist's record already is.
    stamp = _Stamp(datetime.datetime(2026, 12, 20, tzinfo=datetime.UTC).timestamp())
    path, data = _doc()
    assert read_entry(path, {**data, "addedAt": stamp}).added_at == 1797724800.0
    assert isinstance(Entry("1", "d", "k", 0.0).shown, dict)
