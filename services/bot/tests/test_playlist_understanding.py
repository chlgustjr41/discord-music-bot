"""Reading a spoken playlist request before it is built from (a misheard
name corrected, a proper title), and the build told as steps a person can
follow instead of the model's words streaming past."""

import json

import pytest

from jacky.ai_playlist import (
    LIVE_REFRESH_S,
    MODEL_STEPS_MAX,
    STEPS_MAX,
    BuildProgress,
)
from jacky.api.catalog_models import ModelError
from jacky.api.playlist_curator import MAX_POINTS, CuratorLive, live_points
from jacky.api.request_reader import (
    MAX_CORRECTIONS,
    MAX_TITLE_CHARS,
    Reading,
    RequestReader,
    interpret,
)
from jacky.api.voice_actions import Action
from tests.test_ai_playlist import (
    ANSWER,
    FakeCurator,
    _builds,
    _curate_streamed,
    _Http,
    _Resp,
    _row,
    _stream_events,
    _StreamResp,
    _web,
)
from tests.test_ai_playlist import builder as builder  # noqa: F401 — fixtures
from tests.test_ai_playlist import clock as clock  # noqa: F401
from tests.test_ai_playlist import curator as curator  # noqa: F401
from tests.test_ai_playlist import every_tick as every_tick  # noqa: F401


def _answer(names, title="NewJeans Songs", summary="Songs by NewJeans."):
    return {
        "names": [{"heard": h, "name": n, "sure": s} for h, n, s in names],
        "title": title, "summary": summary,
    }


# ── what is kept of the model's answer ───────────────────────────────────


def test_a_misheard_name_is_replaced_in_the_topic_by_code_not_by_the_model():
    got = interpret(
        _answer([("new genes", "NewJeans", True)], "Upbeat NewJeans Songs"),
        "upbeat new genes songs",
    )
    assert got.topic == "upbeat NewJeans songs"
    assert got.corrections == (("new genes", "NewJeans"),) and got.changed
    assert got.title == "Upbeat NewJeans Songs" and got.summary == "Songs by NewJeans."


def test_several_names_are_corrected_and_the_rest_of_the_request_is_untouched():
    got = interpret(
        _answer([("day six", "DAY6", True), ("ten cm", "10CM", True)],
                "DAY6 and 10CM from 2015 to 2020"),
        "Day  Six and ten cm from 2015 to 2020",
    )
    assert got.topic == "DAY6 and 10CM from 2015 to 2020"
    assert got.corrections == (("day six", "DAY6"), ("ten cm", "10CM"))


def test_korean_is_corrected_like_anything_else():
    got = interpret(_answer([("뉴진수", "뉴진스", True)], "뉴진스 노래 모음"), "뉴진수 노래")
    assert got.topic == "뉴진스 노래" and got.corrections == (("뉴진수", "뉴진스"),)


def test_a_guess_the_model_is_not_sure_of_changes_nothing():
    got = interpret(_answer([("xyzzy flurb", "EXO and Blur", False)], "xyzzy flurb"),
                    "xyzzy flurb")
    assert got.topic == "xyzzy flurb" and not got.changed


def test_words_that_were_never_said_cannot_be_corrected():
    # `heard` must really be in the topic, as whole words.
    for heard in ("old genes", "gene", "new genes playlist"):
        got = interpret(_answer([(heard, "NewJeans", True)]), "new genes")
        assert got.topic == "new genes" and not got.changed


def test_the_official_spelling_of_the_same_letters_is_applied_without_fuss():
    got = interpret(
        _answer([("yo a sobi", "YOASOBI", True), ("ive", "IVE", True),
                 ("k pop", "K-pop", True)], "YOASOBI and IVE K-pop"),
        "yo a sobi and ive k pop",
    )
    assert got.topic == "YOASOBI and IVE K-pop"
    # Same letters, properly spelled: not a correction anyone needs telling.
    assert got.corrections == () and not got.changed


def test_a_correction_may_not_swallow_words_with_a_meaning_of_their_own():
    # The model names the whole phrase as the game, then gives itself away
    # by keeping "Battle Themes" in its own title.
    got = interpret(
        _answer([("persona five battle themes", "Persona 5", True)],
                "Persona 5 Battle Themes"),
        "persona five battle themes",
    )
    assert got.topic == "persona five battle themes" and not got.changed
    assert got.title == "Persona 5 Battle Themes"
    # Named properly, it is corrected.
    got = interpret(
        _answer([("persona five", "Persona 5", True)], "Persona 5 Battle Themes"),
        "persona five battle themes",
    )
    assert got.topic == "Persona 5 battle themes"


def test_no_more_than_a_few_corrections_and_never_a_link():
    many = [(f"w{n}x", f"Name{n}", True) for n in range(MAX_CORRECTIONS + 3)]
    got = interpret(_answer(many, "Mix"), " ".join(h for h, _, _ in many))
    assert len(got.corrections) == MAX_CORRECTIONS
    got = interpret(
        _answer([("new genes", "https://evil.test/x", True)],
                "https://evil.test", "See www.evil.test"),
        "new genes",
    )
    assert got == Reading("new genes", (), "", "See www.evil.test"[:0] or got.summary)
    assert "://" not in got.summary and not got.title


def test_a_title_that_shares_nothing_with_the_request_is_an_invention():
    got = interpret(_answer([], "EXO and Blur Mix"), "xyzzy flurb")
    assert got.title == ""
    for topic, title in [
        ("kpop", "K-Pop Hits"), ("sad songs for a rainy day", "Rainy Day Blues"),
        ("잔잔한 발라드", "잔잔한 발라드 모음"), ("music for studying", "Study Beats"),
    ]:
        assert interpret(_answer([], title), topic).title == title


def test_a_title_is_one_clean_speakable_line():
    got = interpret(_answer([], '  "NewJeans / Hits" [2024]  ' + "x" * 80), "newjeans hits")
    assert got.title.startswith("NewJeans Hits 2024")
    assert len(got.title) <= MAX_TITLE_CHARS and '"' not in got.title and "/" not in got.title


@pytest.mark.parametrize("parsed", [
    {}, {"names": "new genes"}, {"names": [None, 3, "x", {"heard": 1, "name": [], "sure": True}]},
    {"names": [{"heard": "new genes"}], "title": 5, "summary": {"a": 1}},
    {"names": [{"heard": "", "name": "NewJeans", "sure": True}]},
    {"names": [{"heard": "new genes", "name": "NewJeans", "sure": "yes"}]},
])
def test_any_shape_of_answer_leaves_the_request_as_heard(parsed):
    got = interpret(parsed, "new genes")
    assert got.topic == "new genes" and not got.changed and got.title == ""


# ── the call ─────────────────────────────────────────────────────────────


def _chat(parsed):
    return _Resp(200, {"choices": [{"message": {"content": json.dumps(parsed)}}]})


async def test_the_reader_sends_the_request_and_what_the_server_plays():
    http = _Http(_chat(_answer([("new genes", "NewJeans", True)])))
    got = await RequestReader(http, "sk", "small-model").read(
        topic="new genes", prompt="create a new genes playlist of 20 songs",
        language="en", known=["NewJeans", "IU", "NewJeans", "  "], today="2026-12-21",
    )
    assert got.topic == "NewJeans" and got.title == "NewJeans Songs"
    body = http.calls[0][1]["json"]
    assert body["model"] == "small-model"
    assert body["response_format"]["json_schema"]["strict"] is True
    user = body["messages"][1]["content"]
    assert 'Topic extracted: "new genes"' in user
    assert 'Whole transcript: "create a new genes playlist of 20 songs"' in user
    assert user.endswith("Names this server plays: NewJeans; IU")
    # It waits on a person: a short timeout of its own.
    assert http.calls[0][1]["timeout"].total == 12


@pytest.mark.parametrize("resp", [
    _Resp(500, {}), _Resp(200, {"choices": []}),
    _Resp(200, {"choices": [{"message": {"content": "not json"}}]}),
    _chat({"names": [], "summary": "no title"}), RuntimeError("network"),
])
async def test_no_usable_answer_is_one_failure(resp):
    with pytest.raises(ModelError):
        await RequestReader(_Http(resp), "sk", "m").read(topic="kpop")


# ── the curator's call as points to read ─────────────────────────────────


def test_each_section_of_the_reasoning_is_a_point_under_its_own_heading():
    points = live_points([
        ("thought", "**Planning the search**\n\nThe user wants 2026 girl-group hits. "
                    "I will start with the Melon chart ([melon](https://melon.com/chart))."),
        ("search", "melon chart 2026"),
        ("search", "billboard k-pop 2026"),
        ("thought", "**Comparing the charts**\n\nBoth list Ditto."),
        ("thought", ""),
    ], "")
    assert [title for title, _ in points] == [
        "Planning the search",
        "Searched the web for “melon chart 2026” and 1 more",
        "Comparing the charts",
    ]
    # The detail is the raw text, with links reduced as everywhere else.
    assert points[0][1].startswith("The user wants 2026 girl-group hits.")
    assert "https://" not in points[0][1] and "**" not in points[0][1]
    assert points[1][1] == "“melon chart 2026”\n“billboard k-pop 2026”"


def test_a_section_without_a_heading_is_titled_by_its_first_sentence():
    [(title, detail)] = live_points(
        [("thought", "Looking at this year's charts first. Then the award shows.")], ""
    )
    assert title == "Looking at this year's charts first"
    assert detail.endswith("Then the award shows.")
    long = "word " * 60
    [(title, _)] = live_points([("thought", long)], "")
    assert len(title) <= 91 and title.endswith("…")


def test_a_model_that_gives_no_summary_is_followed_through_its_answer():
    whole = live_points([], ANSWER)
    assert [title for title, _ in whole] == [
        "Read the request", "Searched the Melon chart", "Dropped two older songs",
        "Writing the list — 2 songs so far",
    ]
    assert "• K-pop" in whole[-1][1] and whole[-1][1].startswith("Searched Melon")
    # Part-way: the note is being written, no songs yet.
    early = live_points([], ANSWER[:ANSWER.index('"reasoning"')])
    assert [title for title, _ in early] == ["Deciding what belongs"]
    # With a summary, the answer's retelling of the same working is not
    # shown a second time.
    both = live_points([("thought", "**Searching**\n\nMelon first.")], ANSWER)
    assert [title for title, _ in both] == ["Searching", "Writing the list — 2 songs so far"]


def test_only_the_newest_points_are_kept_and_junk_never_raises():
    many = [("thought", f"**Step {n}**\n\ntext") for n in range(MAX_POINTS + 5)]
    points = live_points(many, "")
    assert len(points) == MAX_POINTS and points[-1][0] == f"Step {MAX_POINTS + 4}"
    assert live_points(
        [("search", ""), ("thought", "** **"), ("other", "x"), ("thought", "Just this.")], "{"
    ) == (("Just this", ""),)


async def test_a_streamed_call_reports_its_points_as_they_arrive(every_tick):  # noqa: F811
    events = _stream_events(summary="**Planning the search**\n\nCharts first.")
    _, seen = await _curate_streamed(_Http(_StreamResp(events)))
    outlines = [[title for title, _ in live.points] for live in seen]
    assert ["Planning the search"] in outlines
    assert outlines[-1] == [
        "Planning the search", "Searched the web for “melon chart 2026”",
        "Writing the list — 2 songs so far",
    ]
    assert seen[-1].points[0][1] == "Charts first."


# ── the build's steps ────────────────────────────────────────────────────


class _Repo:
    def __init__(self):
        self.writes = []

    async def set_ai_build(self, sid, data):
        self.writes.append(data)


def _progress():
    return BuildProgress(_Repo(), "1", Action("create_playlist", query="kpop"), "kpop", 0.0)


async def test_a_step_is_added_once_and_rewritten_in_place():
    progress = _progress()
    progress.step("search", "Searching the web")
    progress.step("pick", "Finding each song on YouTube", "0 of 10 found.")
    progress.step("search", "Searched the web — 1 search")
    await progress.update()
    assert [(s["key"], s["title"]) for s in progress.repo.writes[-1]["steps"]] == [
        ("search", "Searched the web — 1 search"), ("pick", "Finding each song on YouTube"),
    ]
    # What was published does not change when the build moves on.
    progress.step("pick", "Finding each song on YouTube", "5 of 10 found.")
    assert progress.repo.writes[-1]["steps"][1]["detail"] == "0 of 10 found."
    for n in range(STEPS_MAX + 5):
        progress.step(f"k{n}", "x" * 500, "y" * 5000)
    steps = progress.data["steps"]
    assert len(steps) == STEPS_MAX
    assert len(steps[-1]["title"]) <= 110 and len(steps[-1]["detail"]) <= 700


def test_the_models_points_stand_where_the_search_is_and_say_when_they_change():
    progress = _progress()
    progress.step("request", "K-pop hits")
    progress.step("search", "Searching the web")
    assert progress.model_steps([("Planning", "a"), ("Searched for “x”", "")]) is True
    progress.step("found", "Found 60 songs")
    # The same outline with more words behind it: nothing new to announce.
    assert progress.model_steps([("Planning", "a, and b"), ("Searched for “x”", "")]) is False
    assert progress.model_steps(
        [("Planning", "a"), ("Searched for “x”", ""), ("Comparing", "c")]
    ) is True
    assert [s["title"] for s in progress.data["steps"]] == [
        "K-pop hits", "Searching the web", "Planning", "Searched for “x”", "Comparing",
        "Found 60 songs",
    ]
    progress.model_steps([(f"P{n}", "") for n in range(20)] + [None, ("", "x"), "junk"])
    kept = [s for s in progress.data["steps"] if s["key"].startswith("m:")]
    assert len(kept) == MODEL_STEPS_MAX and kept[-1]["title"] == "P19"
    assert progress.model_steps(()) is True and len(progress.data["steps"]) == 3


# ── the builder, reading first ───────────────────────────────────────────


class FakeReader:
    def __init__(self, reading=None, error=None):
        self.reading, self.error, self.calls = reading, error, []

    async def read(self, **kwargs):
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return self.reading or Reading(kwargs["topic"], (), "K-pop Hits", "Popular K-pop songs.")


def _heard(topic="new genes", **over):
    return _web(10, topic, prompt=f"create a {topic} playlist of 10 songs", **over)


async def test_a_misheard_topic_is_built_from_what_was_meant(
    builder, curator, service, sid, guild_id  # noqa: F811
):
    builder.reader = FakeReader(Reading(
        "NewJeans", (("new genes", "NewJeans"),), "NewJeans Songs", "Songs by NewJeans.",
    ))
    service.repo.music_rows = {sid: [_row(n) for n in range(1, 4)]}
    outcome = await builder.build(guild_id, _heard())

    # The search, the topic pool and the name are all the corrected one.
    assert curator.calls[0]["topic"] == "NewJeans"
    [pool] = service.repo.topic_pools
    assert pool.startswith("t_newjeans_")       # …for these very words
    assert outcome.name == "NewJeans Songs"
    # The reader was given what was said and what this server plays — the
    # artists, never who asked for them.
    call = builder.reader.calls[0]
    assert call["topic"] == "new genes" and call["prompt"].startswith("create a new genes")
    assert call["known"] == ["Band 1", "Band 2", "Band 3"]
    # The record keeps both.
    saved = service.repo.ai_playlists[sid]["NewJeans Songs"]
    assert (saved["topic"], saved["heard"], saved["summary"]) == (
        "NewJeans", "new genes", "Songs by NewJeans.",
    )
    assert saved["log"][0] == {
        "t": 0.0, "kind": "understand", "heard": "new genes", "topic": "NewJeans",
        "changed": True, "title": "NewJeans Songs", "summary": "Songs by NewJeans.",
        "corrections": [{"heard": "new genes", "meant": "NewJeans"}],
    }


async def test_the_dashboard_is_told_what_was_heard_and_what_was_understood(
    builder, service, sid, guild_id  # noqa: F811
):
    builder.reader = FakeReader(Reading(
        "NewJeans", (("new genes", "NewJeans"),), "NewJeans Songs", "Songs by NewJeans.",
    ))
    await builder.build(guild_id, _heard())
    writes = _builds(service.repo, sid)
    first = writes[0]
    assert (first["label"], first["title"], first["heard"]) == ("new genes playlist", "", "")
    assert [s["title"] for s in first["steps"]] == ["Understanding the request"]
    read = writes[1]
    assert (read["label"], read["title"], read["topic"], read["heard"], read["summary"]) == (
        "NewJeans Songs", "NewJeans Songs", "NewJeans", "new genes", "Songs by NewJeans.",
    )
    assert read["steps"] == [{
        "key": "request", "title": "Understood “new genes” as NewJeans",
        "detail": "Songs by NewJeans.\nHeard: “create a new genes playlist of 10 songs”",
    }]
    assert read["status"] == "starting"            # nothing searched for yet


async def test_a_request_heard_right_is_titled_and_otherwise_left_alone(
    builder, curator, service, sid, guild_id  # noqa: F811
):
    builder.reader = FakeReader()
    outcome = await builder.build(guild_id, _heard("kpop"))
    assert curator.calls[0]["topic"] == "kpop" and outcome.name == "K-pop Hits"
    saved = service.repo.ai_playlists[sid]["K-pop Hits"]
    assert saved["heard"] == "" and saved["log"][0]["changed"] is False
    step = _builds(service.repo, sid)[1]["steps"][0]
    assert step["title"] == "Popular K-pop songs."
    assert step["detail"] == "Heard: “create a kpop playlist of 10 songs”"
    # A second playlist on the topic does not take the first one's name.
    assert (await builder.build(guild_id, _heard("kpop"))).name == "K-pop Hits 2"


@pytest.mark.parametrize("error", [ModelError("model call failed: 500"), RuntimeError("x")])
async def test_a_reading_that_fails_changes_nothing(
    builder, curator, service, sid, guild_id, error  # noqa: F811
):
    builder.reader = FakeReader(error=error)
    outcome = await builder.build(guild_id, _heard())
    assert curator.calls[0]["topic"] == "new genes" and outcome.name == "new genes"
    saved = service.repo.ai_playlists[sid]["new genes"]
    assert saved["heard"] == "" and saved["log"][0]["kind"] != "understand"
    assert _builds(service.repo, sid)[1]["steps"][0]["title"] == "Making a playlist of new genes"


async def test_a_title_the_reader_could_not_give_falls_back_to_the_topic(
    builder, service, sid, guild_id  # noqa: F811
):
    builder.reader = FakeReader(Reading("NewJeans", (("new genes", "NewJeans"),), "", ""))
    outcome = await builder.build(guild_id, _heard())
    assert outcome.name == "NewJeans"
    assert _builds(service.repo, sid)[1]["label"] == "NewJeans playlist"


async def test_history_playlists_are_not_read_and_keep_their_names(
    builder, service, sid, guild_id  # noqa: F811
):
    builder.reader = FakeReader()
    service.repo.music_rows = {sid: [_row(n) for n in range(1, 31)]}
    outcome = await builder.build(
        guild_id, Action("create_playlist", count=5, source="history_top")
    )
    assert outcome.name == "Most Played" and builder.reader.calls == []
    assert [s["title"] for s in _builds(service.repo, sid)[-1]["steps"]] == [
        "Collected this server's most played songs",
        "Saved as “Most Played” — 5 songs, added to the queue",
    ]


async def test_a_web_build_is_told_as_steps_in_the_order_things_happened(
    builder, curator, service, sid, guild_id  # noqa: F811
):
    builder.reader = FakeReader()
    curator.says = [CuratorLive("…", (), (("Planning the search", "Charts first."),))]
    await builder.build(guild_id, _heard("kpop"))
    writes = _builds(service.repo, sid)
    searching = next(w for w in writes if w["status"] == "searching" and len(w["steps"]) == 3)
    assert [s["title"] for s in searching["steps"]] == [
        "Popular K-pop songs.", "Searching the web", "Planning the search",
    ]
    assert searching["steps"][-1]["detail"] == "Charts first."
    done = writes[-1]
    assert [s["key"] for s in done["steps"]] == [
        "request", "search", "m:0", "found", "pick", "end",
    ]
    titles = {s["key"]: s["title"] for s in done["steps"]}
    assert titles["search"] == "Searched the web — 1 search"
    assert titles["found"] == "Found 60 songs to choose from"
    assert titles["end"] == "Saved as “K-pop Hits” — 10 songs, added to the queue"
    pick = next(s for s in done["steps"] if s["key"] == "pick")
    assert pick["detail"] == "10 of 10 found."


async def test_a_build_that_fails_says_so_as_its_last_step(
    builder, curator, service, sid, guild_id  # noqa: F811
):
    from jacky.ai_playlist import BuildError
    from jacky.api.playlist_curator import CuratorError

    curator.error = CuratorError("curation failed: 500")
    with pytest.raises(BuildError):
        await builder.build(guild_id, _web(10))
    last = _builds(service.repo, sid)[-1]
    assert last["status"] == "failed"
    assert last["steps"][-1]["title"] == "Stopped: the song search failed. Try again."


async def test_the_models_words_are_not_pushed_faster_than_they_can_be_read(
    builder, curator, service, sid, guild_id, clock  # noqa: F811
):
    """A new point is published at once; more words behind the same points
    only every few seconds."""
    def live(n, *titles):
        return CuratorLive(f"words {n}", (), tuple((t, f"detail {n}") for t in titles))

    class Paced(FakeCurator):
        async def curate(self, topic, *, on_progress=None, **kwargs):
            for n, (wait, view) in enumerate([
                (0.0, live(0, "Planning")), (1.0, live(1, "Planning")),
                (1.0, live(2, "Planning")), (1.0, live(3, "Planning", "Comparing")),
                (LIVE_REFRESH_S, live(4, "Planning", "Comparing")),
            ]):
                clock.now += wait
                await on_progress(view)
                self.seen = n
            return await super().curate(topic, **kwargs)

    builder.curator = Paced()
    await builder.build(guild_id, _web(10))
    during = [w["thinking"] for w in _builds(service.repo, sid)
              if w["status"] == "searching" and w["thinking"]]
    assert list(dict.fromkeys(during)) == ["words 0", "words 3", "words 4"]


async def test_the_catalogs_part_is_a_step_too(builder, service, sid, guild_id):  # noqa: F811
    from jacky.catalog import Catalog
    from jacky.catalog.librarian import CatalogAnswer

    class Librarian:
        async def ask(self, **kwargs):
            return CatalogAnswer("needs-web", size=40, matched=3)

    service.catalog = Catalog(":memory:")
    builder.librarian = Librarian()
    await builder.build(guild_id, _web(10))
    steps = _builds(service.repo, sid)[-1]["steps"]
    catalog = next(s for s in steps if s["key"] == "catalog")
    assert catalog["title"] == "The song catalog does not have enough that fits yet"
    assert catalog["detail"] == "3 of its 40 described songs matched."
    assert [s["key"] for s in steps][:2] == ["catalog", "search"]
    service.catalog.close()
