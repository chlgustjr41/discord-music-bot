"""AI playlists: the create_playlist verb, the curator, and the builder.

Nothing here touches the network — the HTTP client, the curator and the
repository are all injected fakes.
"""

import asyncio
import json
import random

import pytest

from jacky.ai_playlist import (
    POOL_TTL_S,
    POOL_USES_PER_REFRESH,
    AiPlaylistBuilder,
    BuildError,
    candidate_key,
    pick_match,
    topic_key,
    unique_name,
)
from jacky.api.playlist_curator import (
    MAX_LIVE_CHARS,
    CuratorLive,
    live_text,
    Candidate,
    CuratorError,
    CuratorResult,
    CuratorSpentError,
    OpenAIPlaylistCurator,
    candidates_from_text,
    count_searches,
    parse_candidates,
)
from jacky.api.voice_actions import (
    DEFAULT_PLAYLIST_COUNT,
    MAX_PLAYLIST_COUNT,
    Action,
    enforce_intent,
    said_create_playlist,
    validate_actions,
)
from jacky.api.voice_grammar import normalize_playlist_name, parse_structured
from jacky.audio.models import LoadResult
from jacky.voice_control import VoiceIntentDispatcher
from tests.conftest import make_track

# ── the verb: validation ─────────────────────────────────────────────────


def _create(**over):
    return {"action": "create_playlist", "query": "kpop", "count": 30,
            "source": "web", **over}


def test_create_playlist_keeps_topic_count_and_source():
    assert validate_actions([_create()]) == [
        Action("create_playlist", query="kpop", count=30, source="web")
    ]


@pytest.mark.parametrize("said, expected", [
    (0, DEFAULT_PLAYLIST_COUNT),        # the model's "no number was said"
    (None, DEFAULT_PLAYLIST_COUNT),
    ("many", DEFAULT_PLAYLIST_COUNT),
    (-3, DEFAULT_PLAYLIST_COUNT),
    (1, 1),
    (30, 30),
    (500, MAX_PLAYLIST_COUNT),
])
def test_create_playlist_count_defaults_and_is_capped(said, expected):
    assert validate_actions([_create(count=said)])[0].count == expected


def test_skip_count_is_still_capped_at_ten():
    """The playlist count has its own clamp; it must not loosen skip's."""
    assert validate_actions([{"action": "skip", "count": 30}])[0].count == 10


def test_web_playlist_needs_a_topic_but_history_does_not():
    assert validate_actions([_create(query="")]) == []
    assert validate_actions([_create(query="", source="history_top")]) == [
        Action("create_playlist", count=30, source="history_top")
    ]


def test_unknown_source_falls_back_to_web():
    assert validate_actions([_create(source="the moon")])[0].source == "web"


def test_only_one_create_playlist_per_utterance():
    """Each one can cost a paid search; a model repeating itself must not
    multiply the bill."""
    got = validate_actions([_create(), _create(query="rock"), {"action": "pause"}])
    assert [a.action for a in got] == ["create_playlist", "pause"]
    assert got[0].query == "kpop"


def test_topic_is_bounded():
    assert len(validate_actions([_create(query="x" * 500)])[0].query) == 80


# ── the verb: the structural gate ────────────────────────────────────────


@pytest.mark.parametrize("transcript, language", [
    ("create a new kpop playlist of 30 songs", "en"),
    ("make me a rock mix", "en"),
    ("recommend a jazz playlist", "en"),
    ("케이팝 플레이리스트 30곡 만들어줘", "ko"),
    ("잔잔한 발라드 재생목록 추천해줘", "ko"),
    ("새로운 playlist 만들어 줘", "ko"),
    ("ロックのプレイリストを作って", "ja"),
])
def test_said_create_playlist_accepts(transcript, language):
    assert said_create_playlist(transcript, language)


@pytest.mark.parametrize("transcript, language", [
    ("play the news", "en"),                    # "new" is not in "news"
    ("play new jeans", "en"),                   # a create word, no playlist word
    ("play playlist chill", "en"),              # a playlist word, no create word
    ("케이팝 플레이리스트 틀어줘", "ko"),          # play, not create
    ("뉴진스 노래 틀어줘", "ko"),
])
def test_said_create_playlist_rejects(transcript, language):
    assert not said_create_playlist(transcript, language)


def test_create_is_dropped_when_the_user_never_asked_for_one():
    """The model is not trusted with the one verb that spends money."""
    actions = [Action("create_playlist", query="kpop", count=30)]
    assert enforce_intent(actions, "play some kpop", "en") == []


def test_create_survives_and_is_stamped_with_the_spoken_language():
    actions = [Action("create_playlist", query="케이팝", count=30)]
    got = enforce_intent(actions, "케이팝  플레이리스트 30곡 만들어줘", "ko")
    assert got == [Action(
        "create_playlist", query="케이팝", count=30, language="ko",
        # What was heard rides along, whitespace tidied, for the record.
        prompt="케이팝 플레이리스트 30곡 만들어줘",
    )]


def test_the_recognized_prompt_is_bounded_and_only_on_creates():
    long = "create a playlist of " + "very " * 200 + "good songs"
    [created] = enforce_intent([Action("create_playlist", query="good songs")], long, "en")
    assert len(created.prompt) == 300 and created.prompt.startswith("create a playlist of very")
    [played] = enforce_intent([Action("play", query="creep")], "play creep", "en")
    assert played.prompt == ""


def test_sibling_play_actions_are_dropped_beside_a_create():
    """'…and play it' must not become a search for, or a lookup of, a
    playlist that does not exist yet. Non-interrupting actions stay."""
    actions = [
        Action("create_playlist", query="kpop", count=30),
        Action("play", query="kpop playlist"),
        Action("playlist", name="kpop"),
        Action("volume", delta=10),
    ]
    got = enforce_intent(actions, "create a kpop playlist and play it louder", "en")
    assert [a.action for a in got] == ["create_playlist", "volume"]


def test_play_actions_are_untouched_when_the_create_is_dropped():
    actions = [
        Action("create_playlist", query="kpop"),
        Action("play", query="creep"),
    ]
    got = enforce_intent(actions, "play creep", "en")
    assert got == [Action("play", query="creep")]


def test_grammar_leaves_creation_to_the_reasoning_layer_with_hints():
    parsed = parse_structured("create a new kpop playlist of 30 songs")
    assert not parsed.resolved
    assert {"create", "new", "playlist"} <= set(parsed.keywords)


def test_playlist_names_in_other_scripts_stay_distinct():
    """The ASCII-only key reduced every Korean name to '' — all of them the
    same playlist."""
    assert normalize_playlist_name("케이팝 믹스") == "케이팝믹스"
    assert normalize_playlist_name("케이팝 믹스") != normalize_playlist_name("발라드")
    assert normalize_playlist_name("Chill Vibes!") == "chillvibes"


# ── the curator ──────────────────────────────────────────────────────────


class _Resp:
    def __init__(self, status, payload):
        self.status, self._payload = status, payload

    async def json(self):
        return self._payload

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


class _Http:
    def __init__(self, resp):
        self._resp, self.calls = resp, []

    def post(self, url, **kwargs):
        self.calls.append((url, kwargs))
        if isinstance(self._resp, Exception):
            raise self._resp
        return self._resp


def _response(songs, searches=1, *, usage=True):
    payload = {
        "status": "completed",
        "output": [
            *({"type": "web_search_call", "status": "completed",
               "action": {"type": "search", "queries": ["q"]}}
              for _ in range(searches)),
            {"type": "message", "role": "assistant", "content": [
                {"type": "output_text", "text": json.dumps({"songs": songs})},
            ]},
        ],
    }
    if usage:
        payload["tool_usage"] = {"web_search": {"num_requests": searches}}
    return payload


SONGS = [{"title": "Ditto", "artist": "NewJeans 뉴진스"},
         {"title": "좋은 날", "artist": "아이유 IU"}]


async def test_curator_returns_candidates_and_the_billable_search_count():
    http = _Http(_Resp(200, _response(SONGS, searches=2)))
    got = await OpenAIPlaylistCurator(http, "sk-test", "gpt-4o-mini").curate(
        "kpop", want=60
    )
    assert got.candidates == [
        Candidate("Ditto", "NewJeans 뉴진스"), Candidate("좋은 날", "아이유 IU")
    ]
    assert got.searches == 2


async def test_curator_request_shape():
    http = _Http(_Resp(200, _response(SONGS)))
    await OpenAIPlaylistCurator(http, "sk-test", "gpt-4o-mini").curate(
        "케이팝", want=60, language="ko",
        taste=["IU - Good Day"], avoid=["NewJeans - Ditto"],
    )
    url, kwargs = http.calls[0]
    body = kwargs["json"]
    assert url == "https://api.openai.com/v1/responses"
    assert kwargs["headers"]["Authorization"] == "Bearer sk-test"
    assert body["model"] == "gpt-4o-mini"
    # The search is capped and forced; the answer is schema-constrained.
    assert body["tools"] == [{
        "type": "web_search", "search_context_size": "low",
        "user_location": {"type": "approximate", "country": "KR"},
    }]
    assert body["tool_choice"] == "required"
    assert body["max_tool_calls"] == 2
    assert body["text"]["format"]["type"] == "json_schema"
    assert body["text"]["format"]["strict"] is True
    assert body["store"] is False
    assert body["include"] == ["web_search_call.action.sources"]
    schema = body["text"]["format"]["schema"]
    assert schema["required"] == ["note", "criteria", "reasoning", "songs"]
    assert schema["properties"]["songs"]["items"]["required"] == [
        "title", "artist", "released", "performer", "language", "reason",
    ]
    # Stable-first ordering: history, then the avoid list, then the request.
    text = body["input"]
    assert text.index("IU - Good Day") < text.index("NewJeans - Ditto") < text.index("케이팝")
    assert "Korean" in text and "Return 60 songs" in text


async def test_english_request_sends_no_location():
    http = _Http(_Resp(200, _response(SONGS)))
    await OpenAIPlaylistCurator(http, "sk", "m").curate("rock", want=60)
    assert "user_location" not in http.calls[0][1]["json"]["tools"][0]


@pytest.mark.parametrize("resp", [
    _Resp(500, {}),
    _Resp(200, ["not", "an", "object"]),
    RuntimeError("connect to api.openai.com failed for SECRET TOPIC"),
])
async def test_curator_failures_never_carry_the_topic(resp):
    """The topic is transcribed speech and these messages are logged."""
    curator = OpenAIPlaylistCurator(_Http(resp), "sk", "m")
    with pytest.raises(CuratorError) as err:
        await curator.curate("SECRET TOPIC", want=60)
    assert "SECRET TOPIC" not in str(err.value)
    assert not isinstance(err.value, CuratorSpentError)


@pytest.mark.parametrize("content", [
    [{"type": "refusal", "refusal": "no"}],
    [{"type": "output_text", "text": "not json"}],
    [{"type": "output_text", "text": json.dumps({"songs": []})}],
    [],
])
async def test_a_billed_but_unusable_answer_reports_its_searches(content):
    payload = _response(SONGS, searches=2)
    payload["output"][-1]["content"] = content
    curator = OpenAIPlaylistCurator(_Http(_Resp(200, payload)), "sk", "m")
    with pytest.raises(CuratorSpentError) as err:
        await curator.curate("kpop", want=60)
    assert err.value.searches == 2


def test_an_answer_cut_off_at_the_token_limit_keeps_its_complete_songs():
    """Seen live: a long Korean answer hit max_output_tokens mid-string. The
    search was already paid for, so the finished songs are kept."""
    whole = json.dumps({"songs": [
        {"title": "좋은 날", "artist": "아이유 IU"},
        {"title": 'Say "Yes"', "artist": "Loco, Punch"},
        {"title": "밤편지", "artist": "아이유 IU"},
    ]}, ensure_ascii=False)
    cut = whole[: whole.index("밤편지") + 2]          # stops inside a string
    with pytest.raises(ValueError):
        json.loads(cut)
    assert candidates_from_text(cut) == [
        Candidate("좋은 날", "아이유 IU"), Candidate('Say "Yes"', "Loco, Punch"),
    ]
    assert candidates_from_text("not json at all") == []
    assert len(candidates_from_text(whole)) == 3


async def test_a_truncated_answer_still_builds_a_result():
    payload = _response(SONGS)
    text = payload["output"][-1]["content"][0]["text"]
    payload["output"][-1]["content"][0]["text"] = text[:-12]
    curator = OpenAIPlaylistCurator(_Http(_Resp(200, payload)), "sk", "m")
    got = await curator.curate("kpop", want=60)
    assert got.candidates == [Candidate("Ditto", "NewJeans 뉴진스")]


async def test_curator_keeps_the_trail_of_how_it_searched():
    payload = _response(SONGS)
    payload["output"][0]["action"] = {
        "type": "search",
        "queries": ["  kpop hits  2026 ", "melon chart top 100"],
        "query": "kpop hits 2026",
        "sources": [
            {"type": "url", "url": "https://www.melon.com/chart/index.htm?x=1"},
            {"type": "url", "url": "https://Melon.com/other"},
            {"type": "url", "url": "https://kpop.fandom.com/wiki/2026"},
            {"type": "url", "url": "javascript:alert(1)"},
            {"type": "url", "url": "not a url"},
            {"type": "url", "url": 7},
            "nonsense",
        ],
    }
    text = json.dumps({"note": "  Picked from the Melon  chart. ", "songs": SONGS})
    payload["output"][-1]["content"][0]["text"] = text
    got = await OpenAIPlaylistCurator(_Http(_Resp(200, payload)), "sk", "m").curate(
        "kpop", want=60
    )
    assert got.queries == ("kpop hits 2026", "melon chart top 100")
    # Host names only — never a link someone could be shown.
    assert got.sources == ("melon.com", "kpop.fandom.com")
    assert got.note == "Picked from the Melon chart."


class _HttpSeq:
    """Answers each post with the next response in turn."""

    def __init__(self, *responses):
        self._responses, self.calls = list(responses), []

    def post(self, url, **kwargs):
        self.calls.append((url, kwargs))
        return self._responses[len(self.calls) - 1]


async def test_a_rejected_request_is_retried_once_without_the_optional_include():
    http = _HttpSeq(_Resp(400, {}), _Resp(200, _response(SONGS)))
    got = await OpenAIPlaylistCurator(http, "sk", "m").curate("kpop", want=60)
    assert [c.title for c in got.candidates] == ["Ditto", "좋은 날"]
    first, second = (kwargs["json"] for _url, kwargs in http.calls)
    assert "include" in first and "include" not in second
    # Everything else about the request is unchanged.
    assert {k: v for k, v in first.items() if k != "include"} == second


async def test_a_request_rejected_twice_fails_without_a_third_try():
    http = _HttpSeq(_Resp(400, {}), _Resp(400, {}))
    with pytest.raises(CuratorError, match="curation failed: 400"):
        await OpenAIPlaylistCurator(http, "sk", "m").curate("kpop", want=60)
    assert len(http.calls) == 2


async def test_other_failures_are_not_retried():
    http = _HttpSeq(_Resp(500, {}), _Resp(200, _response(SONGS)))
    with pytest.raises(CuratorError, match="curation failed: 500"):
        await OpenAIPlaylistCurator(http, "sk", "m").curate("kpop", want=60)
    assert len(http.calls) == 1


def test_reasoning_and_per_song_reasons_are_read_and_bounded():
    from jacky.api.playlist_curator import reasoning_from_text

    text = json.dumps({
        "note": "n",
        "reasoning": ["  Read it as  girl-group K-pop. ", "Searched Melon.", 7, "", "x" * 900]
        + [f"step {n}" for n in range(30)],
        "songs": [
            {"title": "Ditto", "artist": "NewJeans", "reason": " No. 3 on Melon  weekly "},
            {"title": "OMG", "artist": "NewJeans", "reason": "https://evil.example/why"},
            {"title": "ETA", "artist": "NewJeans"},
        ],
    })
    steps = reasoning_from_text(text)
    assert steps[:2] == ("Read it as girl-group K-pop.", "Searched Melon.")
    assert len(steps) == 12 and len(steps[2]) == 400
    assert candidates_from_text(text) == [
        Candidate("Ditto", "NewJeans", "No. 3 on Melon weekly"),
        Candidate("OMG", "NewJeans", ""),      # a link is never kept as a reason
        Candidate("ETA", "NewJeans", ""),
    ]
    assert reasoning_from_text("not json") == ()
    assert reasoning_from_text(json.dumps({"reasoning": "nope"})) == ()


def test_reasoning_and_reasons_survive_an_answer_cut_off_mid_list():
    from jacky.api.playlist_curator import reasoning_from_text

    whole = json.dumps({
        "note": "n",
        "reasoning": ['Read it as "upbeat" K-pop.', "Searched Melon."],
        "songs": [
            {"title": "Ditto", "artist": "NewJeans", "reason": "No. 3 on Melon"},
            {"title": "OMG", "artist": "NewJeans", "reason": "title track"},
        ],
    })
    cut = whole[: whole.index("title track")]
    with pytest.raises(ValueError):
        json.loads(cut)
    assert reasoning_from_text(cut) == ('Read it as "upbeat" K-pop.', "Searched Melon.")
    assert candidates_from_text(cut) == [Candidate("Ditto", "NewJeans", "No. 3 on Melon")]


def test_the_note_survives_an_answer_cut_off_mid_list():
    from jacky.api.playlist_curator import note_from_text

    whole = json.dumps({"note": 'From "Melon" charts.', "songs": SONGS})
    assert note_from_text(whole[:-20]) == 'From "Melon" charts.'
    assert note_from_text("not json") == ""
    assert note_from_text(json.dumps({"note": 7, "songs": []})) == ""
    assert len(note_from_text(json.dumps({"note": "x" * 900}))) == 300


def test_searches_are_counted_from_output_items_when_usage_is_absent():
    assert count_searches(_response(SONGS, searches=2, usage=False)) == 2
    assert count_searches({"output": "nonsense"}) == 0


def test_candidates_are_revalidated():
    got = parse_candidates({"songs": [
        {"title": "  Ditto ", "artist": "NewJeans"},
        {"title": "Ditto", "artist": "newjeans"},                 # duplicate
        {"title": "https://evil.example/x", "artist": "A"},       # a link
        {"title": "Song", "artist": "www.evil.example"},          # a link
        {"title": "", "artist": "A"},
        {"title": 7, "artist": "A"},
        "nonsense",
    ]})
    assert got == [Candidate("Ditto", "NewJeans")]
    assert parse_candidates("nonsense") == []


# ── matching a candidate to a search result ──────────────────────────────


def _yt(title, author="Channel", length_ms=200_000, url=None, **info):
    track = make_track(title=title, author=author, length_ms=length_ms,
                       url=url or f"https://youtu.be/{abs(hash(title)) % 10**8}")
    track["info"].update(info)
    return track


def test_match_prefers_the_result_naming_song_and_artist():
    cand = Candidate("Ditto", "NewJeans 뉴진스")
    wrong = _yt("NewJeans - Hype Boy (Official MV)", "HYBE LABELS")
    right = _yt("NewJeans (뉴진스) 'Ditto' Official MV", "HYBE LABELS")
    assert pick_match(cand, [wrong, right]) is right


def test_match_across_scripts_falls_back_to_the_first_result_by_the_artist():
    """Listed under its Korean title, asked for by its English one."""
    cand = Candidate("Spring Day", "BTS 방탄소년단")
    first = _yt("방탄소년단 - 봄날", "HYBE LABELS")
    assert pick_match(cand, [first]) is first


def test_an_invented_song_by_nobody_matches_nothing():
    cand = Candidate("Totally Made Up Song", "Nonexistent Artist")
    assert pick_match(cand, [_yt("Minecraft speedrun", "Gamer")]) is None


def test_mixes_streams_and_shorts_are_never_accepted():
    cand = Candidate("Ditto", "NewJeans")
    assert pick_match(cand, [
        _yt("NewJeans Ditto 1 hour loop", "Fan", length_ms=3_600_000),
        _yt("NewJeans Ditto live radio", "Fan", isStream=True),
        _yt("NewJeans Ditto #shorts", "Fan", length_ms=20_000),
    ]) is None


def test_keys_and_names():
    assert topic_key("K-Pop") == topic_key("kpop") == topic_key(" K pop ") == "t_kpop"
    assert topic_key("케이팝") == "t_케이팝"
    assert topic_key("!!!") == ""
    assert candidate_key("Ditto!", "New Jeans") == candidate_key("ditto", "newjeans")
    assert unique_name("kpop", []) == "kpop"
    assert unique_name("kpop", ["K-Pop", "kpop 2"]) == "kpop 3"


# ── the curator, streamed: the model's words as it writes them ──────────

ANSWER = json.dumps({
    "note": "Searched Melon and Billboard for this year's girl-group hits.",
    "criteria": ["K-pop", "released in 2026"],
    "reasoning": ["Read the request.", "Searched the Melon chart.", "Dropped two older songs."],
    "songs": [{**song, "reason": "charted"} for song in SONGS],
}, ensure_ascii=False)

SEARCH_ITEM = {"type": "web_search_call", "status": "completed",
               "action": {"type": "search", "queries": ["melon chart 2026"]}}


def _sse(*events):
    """Events as the API streams them: one JSON document per `data:` line."""
    return "".join(
        f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events
    ).encode()


def _stream_events(answer=ANSWER, *, pieces=40, summary="", closing="response.completed"):
    step = max(1, len(answer) // pieces)
    events = [{"type": "response.created", "response": {}}]
    if summary:
        events += [
            {"type": "response.reasoning_summary_part.added"},
            {"type": "response.reasoning_summary_text.delta", "delta": summary},
        ]
    events.append({"type": "response.output_item.done", "item": SEARCH_ITEM})
    events += [
        {"type": "response.output_text.delta", "delta": answer[i:i + step]}
        for i in range(0, len(answer), step)
    ]
    message = {"type": "message", "role": "assistant",
               "content": [{"type": "output_text", "text": answer}]}
    events.append({"type": "response.output_item.done", "item": message})
    if closing:
        events.append({"type": closing, "response": {
            "status": "completed", "output": [SEARCH_ITEM, message],
            "tool_usage": {"web_search": {"num_requests": 1}},
        }})
    return events


class _Content:
    def __init__(self, data, chunk, fail_after=None):
        self._data, self._chunk, self._fail_after = data, chunk, fail_after

    async def iter_any(self):
        for sent, i in enumerate(range(0, len(self._data), self._chunk)):
            if self._fail_after is not None and sent >= self._fail_after:
                raise ConnectionResetError("dropped (fake)")
            yield self._data[i:i + self._chunk]


class _StreamResp(_Resp):
    """A 200 that answers as server-sent events, in chunks that fall
    anywhere — mid-line, mid-character."""

    def __init__(self, events, *, chunk=97, fail_after=None):
        super().__init__(200, None)
        self.headers = {"Content-Type": "text/event-stream; charset=utf-8"}
        self.content = _Content(_sse(*events), chunk, fail_after)


@pytest.fixture
def every_tick(monkeypatch):
    """Hand on the live view at every chunk instead of once a second."""
    monkeypatch.setattr("jacky.api.playlist_curator.LIVE_INTERVAL_S", 0.0)


async def _curate_streamed(http, *, model=None, seen=None):
    seen = [] if seen is None else seen

    async def show(live):
        seen.append(live)

    got = await OpenAIPlaylistCurator(http, "sk", "m").curate(
        "kpop", want=60, model=model, on_progress=show,
    )
    return got, seen


async def test_a_streamed_call_gives_the_same_result_and_shows_the_words_on_the_way(
    every_tick,
):
    http = _Http(_StreamResp(_stream_events()))
    got, seen = await _curate_streamed(http)

    assert [c.title for c in got.candidates] == ["Ditto", "좋은 날"]
    assert got.searches == 1 and got.queries == ("melon chart 2026",)
    assert got.note.startswith("Searched Melon")
    assert http.calls[0][1]["json"]["stream"] is True

    texts = [live.text for live in seen]
    # It grew: an early view holds part of the note, the last one all of it.
    assert any(t and "Searched Melon and Billboard".startswith(t[:10]) for t in texts[:8])
    assert texts[-1].splitlines() == [
        "Searched Melon and Billboard for this year's girl-group hits.",
        "• K-pop", "• released in 2026",
        "1. Read the request.", "2. Searched the Melon chart.", "3. Dropped two older songs.",
        "Listing songs… 2 so far",
    ]
    assert seen[-1].queries == ("melon chart 2026",)
    # Never the same view twice in a row.
    assert all(a != b for a, b in zip(seen, seen[1:]))


async def test_an_unstreamed_call_asks_for_no_stream():
    http = _Http(_Resp(200, _response(SONGS)))
    await OpenAIPlaylistCurator(http, "sk", "m").curate("kpop", want=60)
    assert "stream" not in http.calls[0][1]["json"]


async def test_a_plain_answer_to_a_streamed_request_is_still_read():
    http = _Http(_Resp(200, _response(SONGS)))
    got, seen = await _curate_streamed(http)
    assert [c.title for c in got.candidates] == ["Ditto", "좋은 날"]
    assert seen == []


async def test_a_reasoning_models_summary_is_shown_before_its_answer(every_tick):
    events = _stream_events(summary="**Planning**\n\nLooking for 2026 charts.")
    got, seen = await _curate_streamed(_Http(_StreamResp(events)), model="gpt-tier")
    first = next(live.text for live in seen if live.text)
    assert first == "Planning\nLooking for 2026 charts."
    assert seen[-1].text.startswith("Planning\nLooking for 2026 charts.\nSearched Melon")
    assert got.model == "gpt-tier"


async def test_the_summary_is_asked_of_tier_models_only_and_dropped_first_when_refused():
    http = _HttpSeq(_Resp(400, {}), _StreamResp(_stream_events()))
    got, _ = await _curate_streamed(http, model="gpt-tier")
    first, second = (call[1]["json"] for call in http.calls)
    assert first["reasoning"]["summary"] == "auto"
    # Same model, same search record — only the summary was given up.
    assert "summary" not in second["reasoning"] and second["reasoning"]["effort"]
    assert second["model"] == "gpt-tier" and "include" in second
    assert got.model == "gpt-tier"

    plain = _Http(_StreamResp(_stream_events()))
    await _curate_streamed(plain)
    assert "reasoning" not in plain.calls[0][1]["json"]


async def test_one_line_longer_than_the_http_clients_limit_is_read(every_tick):
    # The closing event repeats the whole answer on a single line.
    songs = [{"title": f"노래 {i}", "artist": f"가수 {i}", "reason": "차트"} for i in range(120)]
    answer = json.dumps({"note": "n", "criteria": [], "reasoning": ["x" * 300_000], "songs": songs})
    got, _ = await _curate_streamed(_Http(_StreamResp(_stream_events(answer), chunk=65_536)))
    assert len(got.candidates) == 120


async def test_a_stream_that_stops_without_its_closing_event_is_salvaged():
    # Billed, and the songs are sitting there: keep them.
    http = _Http(_StreamResp(_stream_events(closing=None)))
    got, _ = await _curate_streamed(http)
    assert [c.title for c in got.candidates] == ["Ditto", "좋은 날"]
    assert got.searches == 1


async def test_a_connection_dropped_mid_answer_keeps_the_complete_songs_and_the_bill():
    data = _sse(*_stream_events())
    cut = data.index(b'response.output_item.done", "item": {"type": "message"')
    resp = _StreamResp(_stream_events(), chunk=cut // 2, fail_after=2)
    got, _ = await _curate_streamed(_Http(resp))
    assert got.searches == 1 and got.candidates


async def test_a_stream_dropped_before_anything_arrived_is_a_plain_failure():
    resp = _StreamResp(_stream_events(), fail_after=0)
    with pytest.raises(CuratorError) as info:
        await _curate_streamed(_Http(resp))
    assert not isinstance(info.value, CuratorSpentError)
    assert "ConnectionResetError" in str(info.value)


async def test_a_stream_that_fails_after_searching_is_charged_for():
    events = _stream_events()[:2] + [{"type": "response.failed", "response": {}}]
    with pytest.raises(CuratorSpentError) as info:
        await _curate_streamed(_Http(_StreamResp(events)))
    assert info.value.searches == 1


async def test_a_view_that_cannot_be_shown_does_not_fail_the_search(every_tick):
    async def broken(live):
        raise RuntimeError("dashboard is down")

    got = await OpenAIPlaylistCurator(
        _Http(_StreamResp(_stream_events())), "sk", "m"
    ).curate("kpop", want=60, on_progress=broken)
    assert len(got.candidates) == 2


def test_live_text_reads_an_answer_that_is_not_finished():
    assert live_text("", "") == ""
    assert live_text("", '{"no') == ""
    assert live_text("", '{"note":"Searched Mel') == "Searched Mel"
    # Stopped in the middle of an escape, and of a \u escape.
    assert live_text("", '{"note":"a\\') == "a"
    assert live_text("", '{"note":"좋\\uc74') == "좋"
    half = '{"note":"n","criteria":["one","tw'
    assert live_text("", half) == "n\n• one\n• tw"


def test_live_text_shows_a_site_name_instead_of_a_link():
    text = live_text("", '{"note":"From https://www.melon.com/chart/index.htm?x=1 today"}')
    assert text == "From melon.com today"
    assert "://" not in live_text("see http://evil.test/a?b=c", "")


def test_live_text_leaves_out_inline_citations():
    cited = '{"note":"Chosen from two lists. ([a.com](https://a.com/x?y=1)) Kept the upbeat ones ([b.org](https://b.org))."}'
    assert live_text("", cited) == "Chosen from two lists. Kept the upbeat ones."
    # ...including one the model has not finished writing.
    assert live_text("", '{"note":"Chosen from two lists. ([a.com](https://a.c') == "Chosen from two lists."
    assert live_text("", '{"note":"Chosen from two lists. ([a.c') == "Chosen from two lists."


def test_live_text_keeps_only_the_newest_end():
    answer = json.dumps({"note": "start", "criteria": [], "reasoning": ["word " * 800]})
    text = live_text("", answer)
    assert len(text) <= MAX_LIVE_CHARS + 1 and text.startswith("…")
    assert "start" not in text and text.rstrip().endswith("word")


# ── the builder ──────────────────────────────────────────────────────────


class FakeCurator:
    """Hands out numbered songs; never the same one twice unless told to."""

    def __init__(self, per_call=60, searches=1):
        self.per_call, self.searches = per_call, searches
        self.calls: list[dict] = []
        self.error: Exception | None = None
        self.answers_as: str | None = None
        self._next = 0

    async def curate(self, topic, *, want, language="en", taste=(), avoid=(),
                     effort="balanced", prompt="", max_searches=None, model=None,
                     on_progress=None, today="", requirements=()):
        self.calls.append({"topic": topic, "want": want, "language": language,
                           "taste": list(taste), "avoid": list(avoid),
                           "effort": effort, "prompt": prompt,
                           "max_searches": max_searches, "model": model,
                           "today": today, "requirements": list(requirements)})
        # What a streamed call says on its way to the answer.
        for live in getattr(self, "says", ()):
            await on_progress(live)
        if self.error:
            raise self.error
        out = []
        for _ in range(self.per_call):
            self._next += 1
            out.append(Candidate(
                f"Song {self._next}", f"Artist {self._next}", f"chart #{self._next}",
            ))
        return CuratorResult(
            out, self.searches,
            queries=(f"best {topic} songs",), sources=("melon.com",),
            note=f"Chosen from charts for {topic}.",
            reasoning=(f"Read the request as {topic}.", "Searched the Melon chart."),
            criteria=(f"is {topic}",),
            # `answers_as` lets a test play a refused tier: the default model
            # answering in its place.
            model=self.answers_as or model or "gpt-4o-mini",
        )


class Clock:
    def __init__(self):
        self.now = 1_800_000_000.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def curator():
    return FakeCurator()


@pytest.fixture
async def builder(service, sid, curator, clock):
    """A builder over the conftest PlayerService, whose fake Lavalink answers
    every music search 'ytmsearch:Artist N Song N' with exactly that song —
    and every video search with nothing, unless a test says otherwise, so a
    lookup the music search did not settle is visible as two loads."""
    node = service.node

    async def load_tracks(identifier):
        node.loads.append(identifier)
        if node.fail_loads:
            raise RuntimeError("load failure (fake)")
        if identifier in node.load_results:
            return node.load_results[identifier]
        if identifier.startswith("ytsearch:"):
            return LoadResult(kind="empty")
        if not identifier.startswith("ytmsearch:"):
            # Starting playback re-loads the stored link; any track will do.
            return node.default_result
        text = identifier.removeprefix("ytmsearch:")
        artist, _, title = text.partition(" Song ")
        number = title.strip()
        return LoadResult(kind="search", tracks=[make_track(
            title=f"Song {number}", author=artist,
            url=f"https://youtu.be/s{number}", identifier=f"s{number}",
        )])

    node.load_tracks = load_tracks
    await service.repo.update_state(sid, {"voiceChannelId": "55"})
    return AiPlaylistBuilder(
        service, service.repo, curator,
        daily_search_cap=20, clock=clock, rng=random.Random(7),
        models={"luna": "gpt-6-luna", "sol": "gpt-6.2-sol", "astra": "gpt-6.3-astra"},
    )


def _unfindable(service, n):
    """Make both searches answer 'Artist n Song n' with an unrelated video:
    the song is not on YouTube under that name, by either route."""
    junk = LoadResult(
        kind="search", tracks=[make_track(title="Minecraft", author="Gamer")]
    )
    service.node.load_results[f"ytmsearch:Artist {n} Song {n}"] = junk
    service.node.load_results[f"ytsearch:Artist {n} Song {n}"] = junk


def _today(builder):
    import datetime
    return datetime.datetime.fromtimestamp(
        builder.clock(), datetime.UTC
    ).strftime("%Y-%m-%d")


def _web(count=10, topic="kpop", **over):
    return Action("create_playlist", query=topic, count=count, **over)


def _titles(repo, sid, name):
    return [t["title"] for t in repo.ai_playlists[sid][name]["tracks"]]


async def test_web_build_saves_queues_and_charges_one_search(
    builder, service, sid, guild_id, curator
):
    outcome = await builder.build(guild_id, _web(10))
    repo = service.repo
    assert (outcome.name, outcome.tracks, outcome.queued) == ("kpop", 10, True)

    saved = repo.ai_playlists[sid]["kpop"]
    assert saved["createdBy"] == "AI" and saved["source"] == "web"
    assert saved["topic"] == "kpop" and saved["requestedCount"] == 10
    assert len(saved["tracks"]) == 10
    assert set(saved["tracks"][0]) == {"title", "artist", "url", "thumbnail", "duration"}

    # One paid search, which fetched far more than this playlist needed.
    assert len(curator.calls) == 1 and curator.calls[0]["want"] == 60
    assert repo.ai_usage[sid]["searches"] == 1
    assert len(repo.topic_pools["t_kpop"]["entries"]) == 60

    # Played after creating: nothing was playing, so the first track started
    # and the rest are queued, attributed to the feature rather than a person.
    state = await repo.get_state(sid)
    urls = [t["url"] for t in saved["tracks"]]
    assert state["currentTrack"] is not None and state["isPlaying"]
    assert service.node.loads[-1] == urls[0]
    assert [t["url"] for t in state["queue"]] == urls[1:]
    assert {t["requestedBy"] for t in state["queue"]} == {"AI playlist"}


async def test_build_never_interrupts_what_is_playing(builder, service, sid, guild_id):
    repo = service.repo
    await repo.update_state(sid, {
        "currentTrack": {"title": "Now", "url": "https://youtu.be/now"},
        "queue": [{"title": "Queued", "url": "https://youtu.be/q"}],
    })
    await builder.build(guild_id, _web(5))
    state = await repo.get_state(sid)
    assert state["currentTrack"]["title"] == "Now"
    assert state["queue"][0]["title"] == "Queued" and len(state["queue"]) == 6


async def test_a_session_that_ended_meanwhile_still_gets_its_playlist_saved(
    builder, service, sid, guild_id
):
    await service.repo.update_state(sid, {"voiceChannelId": None})
    outcome = await builder.build(guild_id, _web(5))
    assert outcome.queued is False
    assert len(service.repo.ai_playlists[sid]["kpop"]["tracks"]) == 5
    assert (await service.repo.get_state(sid))["queue"] == []


async def test_repeat_requests_are_free_and_do_not_repeat_songs(
    builder, service, sid, guild_id, curator
):
    """Three playlists of 20 from one 60-song pool: no song twice, one search."""
    for _ in range(3):
        await builder.build(guild_id, _web(20))
    repo = service.repo
    assert len(curator.calls) == 1
    assert sorted(repo.ai_playlists[sid]) == ["kpop", "kpop 2", "kpop 3"]
    drawn = [t for name in repo.ai_playlists[sid] for t in _titles(repo, sid, name)]
    assert len(drawn) == 60 and len(set(drawn)) == 60


async def test_resolved_tracks_are_remembered_so_lookups_are_not_repeated(
    builder, service, guild_id
):
    await builder.build(guild_id, _web(10))
    pool = service.repo.topic_pools["t_kpop"]["entries"]
    assert sum(1 for e in pool if e["track"]) == 10
    # Force the next draw back onto the same ten: no new lookups needed.
    for entry in pool:
        entry["served"] = 0 if entry["track"] else 5
    before = len(service.node.loads)
    await builder.build(guild_id, _web(10))
    searches = [i for i in service.node.loads[before:] if i.startswith("ytsearch:")]
    assert searches == []


async def test_pool_is_refreshed_after_a_few_uses_and_new_songs_are_merged(
    builder, service, sid, guild_id, curator
):
    for _ in range(POOL_USES_PER_REFRESH):
        await builder.build(guild_id, _web(5))
    assert len(curator.calls) == 1
    await builder.build(guild_id, _web(5))
    assert len(curator.calls) == 2
    # The model is told what it already suggested, and the pool grew.
    assert "Artist 1 - Song 1" in curator.calls[1]["avoid"]
    pool = service.repo.topic_pools["t_kpop"]
    assert len(pool["entries"]) == 120 and pool["uses"] == 1
    assert service.repo.ai_usage[sid]["searches"] == 2


async def test_pool_is_refreshed_when_it_is_old(builder, guild_id, curator, clock):
    await builder.build(guild_id, _web(5))
    clock.now += POOL_TTL_S + 1
    await builder.build(guild_id, _web(5))
    assert len(curator.calls) == 2


async def test_an_exhausted_topic_is_not_searched_on_every_request(
    builder, service, guild_id, clock
):
    """A niche with 12 songs can never fill 'twice the count asked for'. It
    is marked saturated instead of paying for a search each time."""
    curator = builder.curator = FakeCurator(per_call=12)
    await builder.build(guild_id, _web(10, topic="niche"))
    curator.per_call = 3                      # the refresh finds little new
    await builder.build(guild_id, _web(10, topic="niche"))
    assert len(curator.calls) == 2
    assert service.repo.topic_pools["t_niche"]["saturated"] is True
    for _ in range(5):
        await builder.build(guild_id, _web(10, topic="niche"))
    assert len(curator.calls) == 2
    clock.now += POOL_TTL_S + 1               # age still refreshes it
    await builder.build(guild_id, _web(10, topic="niche"))
    assert len(curator.calls) == 3


async def test_daily_cap_blocks_new_topics_but_serves_existing_pools(
    builder, service, sid, guild_id, curator, clock
):
    await builder.build(guild_id, _web(5))
    builder.daily_search_cap = 1              # today's budget is now spent
    with pytest.raises(BuildError, match="daily AI search limit"):
        await builder.build(guild_id, _web(5, topic="rock"))
    for _ in range(POOL_USES_PER_REFRESH + 1):    # due a refresh; cannot have one
        await builder.build(guild_id, _web(5))
    assert len(curator.calls) == 1
    clock.now += 24 * 3600                    # a new UTC day
    await builder.build(guild_id, _web(5, topic="rock"))
    assert len(curator.calls) == 2
    assert service.repo.ai_usage[sid]["searches"] == 1


async def test_reported_search_count_is_what_is_charged(
    builder, service, sid, guild_id
):
    builder.curator = FakeCurator(searches=2)
    await builder.build(guild_id, _web(5))
    assert service.repo.ai_usage[sid]["searches"] == 2


async def test_failed_search_fails_the_build_and_charges_what_was_billed(
    builder, service, sid, guild_id, curator
):
    curator.error = CuratorError("curation failed: 500")
    with pytest.raises(BuildError, match="search failed"):
        await builder.build(guild_id, _web(5))
    assert service.repo.__dict__.get("ai_usage", {}) == {}

    curator.error = CuratorSpentError("unusable curation response", 2)
    with pytest.raises(BuildError, match="search failed"):
        await builder.build(guild_id, _web(5))
    assert service.repo.ai_usage[sid]["searches"] == 2
    assert service.repo.__dict__.get("ai_playlists", {}) == {}


async def test_unmatched_candidates_are_skipped_and_not_asked_again(
    builder, service, guild_id
):
    for n in range(1, 61, 2):                 # every odd song resolves to junk
        _unfindable(service, n)
    outcome = await builder.build(guild_id, _web(10))
    assert outcome.tracks == 10
    pool = service.repo.topic_pools["t_kpop"]["entries"]
    dead = [e for e in pool if e["dead"]]
    assert dead and all(int(e["title"].split()[1]) % 2 == 1 for e in dead)


async def test_lookup_outage_stops_early_without_condemning_the_pool(
    builder, service, guild_id
):
    service.node.fail_loads = True
    with pytest.raises(BuildError, match="YouTube isn't answering"):
        await builder.build(guild_id, _web(10))
    # A few batches, not the whole pool — and nothing marked dead for it.
    # Counted on the video search: the music search is optional, and its
    # failures alone would never stop a build.
    assert sum(i.startswith("ytsearch:") for i in service.node.loads) <= 6
    assert not any(e["dead"] for e in service.repo.topic_pools["t_kpop"]["entries"])


def _row(n, user="alice"):
    return {"title": f"Hit {n}", "artist": f"Band {n}",
            "url": f"https://youtu.be/h{n}", "thumbnail": "", "duration": 200,
            "requestedBy": user, "playCount": 100 - n}


async def test_most_played_needs_no_model_and_no_lookups(
    builder, service, sid, guild_id, curator
):
    service.repo.music_rows = {sid: [_row(n) for n in range(1, 31)]}
    outcome = await builder.build(
        guild_id, Action("create_playlist", count=5, source="history_top")
    )
    assert (outcome.name, outcome.tracks) == ("Most Played", 5)
    assert _titles(service.repo, sid, "Most Played") == [f"Hit {n}" for n in range(1, 6)]
    # No model call and no YouTube search: the only load is playback
    # starting the first track from its stored link.
    assert curator.calls == []
    assert not any(i.startswith("ytsearch:") for i in service.node.loads)
    # Nobody's name is copied into the playlist.
    assert "requestedBy" not in service.repo.ai_playlists[sid]["Most Played"]["tracks"][0]


async def test_history_playlist_without_history_says_so(builder, guild_id):
    with pytest.raises(BuildError, match="no play history"):
        await builder.build(
            guild_id, Action("create_playlist", source="history_recent", count=5)
        )


async def test_taste_sends_titles_and_artists_but_never_who_played_them(
    builder, service, sid, guild_id, curator
):
    service.repo.music_rows = {sid: [_row(n, user="SECRET-USER") for n in range(1, 6)]}
    await builder.build(guild_id, Action(
        "create_playlist", query="chill", count=5, source="taste", language="ko",
    ))
    call = curator.calls[0]
    assert call["taste"][0] == "Band 1 - Hit 1" and len(call["taste"]) == 5
    assert "SECRET-USER" not in json.dumps(call)
    assert call["language"] == "ko"
    # Chosen from THIS server's history, so pooled per server.
    assert f"s{sid}_t_chill" in service.repo.topic_pools


async def test_names_never_collide_with_a_saved_playlist(builder, service, sid, guild_id):
    """Saving under an existing name would overwrite it — and voice has no
    verb that destroys anything."""
    await service.repo.save_playlist(sid, "K-Pop", [{"title": "mine"}], "alice")
    outcome = await builder.build(guild_id, _web(5))
    assert outcome.name == "kpop 2"
    assert service.repo.playlists[sid]["K-Pop"]["tracks"] == [{"title": "mine"}]


# ── live progress: what the dashboard is shown ──────────────────────────


def _builds(repo, sid):
    return repo.__dict__.get("ai_builds", {}).get(sid, [])


async def test_progress_narrates_a_web_build_step_by_step(
    builder, service, sid, guild_id
):
    await builder.build(guild_id, _web(10))
    writes = _builds(service.repo, sid)

    # starting -> searching (a paid search really ran) -> picking -> done.
    statuses = [w["status"] for w in writes]
    order = list(dict.fromkeys(statuses))
    assert order == ["starting", "searching", "picking", "done"]
    assert all(w["id"] == writes[0]["id"] for w in writes)
    assert writes[0]["label"] == "kpop playlist" and writes[0]["requestedCount"] == 10

    # Picks only ever grow, one batch at a time, and end at the full playlist.
    counts = [len(w["picked"]) for w in writes]
    assert counts == sorted(counts) and counts[-1] == 10
    assert max(b - a for a, b in zip(counts, counts[1:], strict=False)) <= 3

    picking = [w for w in writes if w["status"] == "picking"]
    shown = {(c["title"], c["artist"]) for c in picking[0]["candidates"]}
    assert len(shown) == 24 and picking[0]["found"] == 60
    # What it says it is looking up is what it was shown weighing...
    looked_up = [c for w in picking for c in w["considering"]]
    assert looked_up and {(c["title"], c["artist"]) for c in looked_up} <= shown
    # ...and no more than the lookup fan-out at a time.
    assert max(len(w["considering"]) for w in picking) <= 3

    done = writes[-1]
    assert done["name"] == "kpop" and done["queued"] is True and done["searched"] is True
    # The model's note is published once the search is back — never before.
    assert writes[0]["note"] == "" and done["note"] == "Chosen from charts for kpop."
    assert all(w["note"] == "" for w in writes if w["status"] in ("starting", "searching"))
    assert done["considering"] == [] and done["error"] == ""
    saved = service.repo.ai_playlists[sid]["kpop"]["tracks"]
    assert [p["title"] for p in done["picked"]] == [t["title"] for t in saved]
    assert set(done["picked"][0]) == {"title", "artist", "thumbnail"}


async def test_a_build_served_from_the_pool_never_claims_to_search(
    builder, service, sid, guild_id
):
    await builder.build(guild_id, _web(10))
    service.repo.ai_builds[sid].clear()
    await builder.build(guild_id, _web(10))
    writes = _builds(service.repo, sid)
    assert "searching" not in {w["status"] for w in writes}
    assert writes[-1]["status"] == "done" and writes[-1]["searched"] is False


async def test_progress_shows_the_models_words_while_it_searches(
    builder, curator, service, sid, guild_id
):
    curator.says = [
        CuratorLive("Looking for this year's charts", ()),
        CuratorLive("Looking for this year's charts\n• K-pop", ("melon chart 2026",)),
    ]
    await builder.build(guild_id, _web(10))
    writes = _builds(service.repo, sid)

    shown = [(w["status"], w["thinking"], w["queries"]) for w in writes if w["thinking"]]
    assert shown[:2] == [
        ("searching", "Looking for this year's charts", []),
        ("searching", "Looking for this year's charts\n• K-pop", ["melon chart 2026"]),
    ]
    # Nothing is claimed before the search starts.
    assert writes[0]["thinking"] == "" and writes[0]["queries"] == []


async def test_progress_counts_candidates_that_matched_nothing(
    builder, service, sid, guild_id
):
    for n in range(1, 61, 2):
        _unfindable(service, n)
    await builder.build(guild_id, _web(10))
    done = _builds(service.repo, sid)[-1]
    dead = sum(1 for e in service.repo.topic_pools["t_kpop"]["entries"] if e["dead"])
    assert done["skipped"] == dead > 0 and len(done["picked"]) == 10


async def test_history_build_reports_its_tracks_without_any_weighing(
    builder, service, sid, guild_id
):
    service.repo.music_rows = {sid: [_row(n) for n in range(1, 31)]}
    await builder.build(
        guild_id, Action("create_playlist", count=5, source="history_top")
    )
    writes = _builds(service.repo, sid)
    assert [w["status"] for w in writes] == ["starting", "picking", "done"]
    assert writes[-1]["candidates"] == [] and writes[-1]["searched"] is False
    assert [p["title"] for p in writes[-1]["picked"]] == [f"Hit {n}" for n in range(1, 6)]
    assert writes[-1]["name"] == "Most Played"


async def test_a_failed_build_publishes_the_same_fixed_phrase(
    builder, service, sid, guild_id, curator
):
    curator.error = CuratorError("curation failed: 500")
    with pytest.raises(BuildError):
        await builder.build(guild_id, _web(5, topic="SECRET TOPIC"))
    last = _builds(service.repo, sid)[-1]
    assert last["status"] == "failed" and last["considering"] == []
    assert last["error"] == "the song search failed. Try again."


async def test_an_unexpected_crash_is_published_as_failed_too(
    builder, service, sid, guild_id, curator
):
    curator.error = RuntimeError("boom with SECRET TOPIC inside")
    with pytest.raises(RuntimeError):
        await builder.build(guild_id, _web(5))
    last = _builds(service.repo, sid)[-1]
    assert (last["status"], last["error"]) == ("failed", "something went wrong.")


async def test_progress_is_best_effort_and_cannot_fail_the_build(
    builder, service, sid, guild_id
):
    async def broken(_sid, _data):
        raise RuntimeError("firestore unavailable")

    service.repo.set_ai_build = broken
    outcome = await builder.build(guild_id, _web(10))
    assert outcome.tracks == 10
    assert len(service.repo.ai_playlists[sid]["kpop"]["tracks"]) == 10


# ── the saved record: how each playlist was made ────────────────────────


def _kinds(playlist):
    return [e["kind"] for e in playlist["log"]]


async def test_a_web_playlist_records_its_search_and_every_decision(
    builder, service, sid, guild_id
):
    for n in (1, 2, 3, 4, 5, 6, 7, 8):       # a few candidates match nothing
        _unfindable(service, n)
    await builder.build(
        guild_id, _web(10, prompt="create a new kpop playlist of ten songs")
    )
    saved = service.repo.ai_playlists[sid]["kpop"]
    log = saved["log"]

    # It says, first, WHERE the songs came from: a web search, with what the
    # model searched for, the sites it read, and its own note.
    assert saved["basis"] == ["web"]
    search = log[0]
    assert search["kind"] == "search" and search["taste"] is False
    assert search["queries"] == ["best kpop songs"] and search["sources"] == ["melon.com"]
    assert search["note"] == "Chosen from charts for kpop." and search["found"] == 60
    # ...its working, step by step, exactly as it wrote it...
    assert search["reasoning"] == ["Read the request as kpop.", "Searched the Melon chart."]
    # ...and what the user was heard to say that started all this.
    assert saved["prompt"] == "create a new kpop playlist of ten songs"

    # Then one entry per candidate considered, in order.
    picks = [e for e in log if e["kind"] == "pick"]
    skips = [e for e in log if e["kind"] == "skip"]
    assert [p["track"]["title"] for p in picks] == [t["title"] for t in saved["tracks"]]
    assert all(p["how"] == "title+artist" for p in picks)
    assert all(p["candidate"]["title"] == p["track"]["title"] for p in picks)
    # Each decision carries the model's reason for suggesting that song.
    assert all(
        e["reason"] == f"chart #{e['candidate']['title'].split()[1]}"
        for e in picks + skips
    )
    assert skips and all(s_["why"] == "no-match" for s_ in skips)
    assert {s_["candidate"]["title"] for s_ in skips} <= {f"Song {n}" for n in range(1, 9)}
    times = [e["t"] for e in log]
    assert times == sorted(times) and times[0] >= 0

    assert saved["stats"] == {
        "searched": True, "found": 60, "picked": 10,
        "skipped": len(skips), "rejected": 0, "seconds": saved["stats"]["seconds"],
    }


def _takes(clock, seconds, call):
    """`call`, on a clock that moves on by `seconds` while it runs."""
    async def slow(*args, **kwargs):
        clock.now += seconds
        return await call(*args, **kwargs)
    return slow


async def test_the_record_says_how_long_each_stage_took_and_what_it_ran_on(
    builder, service, sid, guild_id, curator, clock, caplog
):
    curator.curate = _takes(clock, 30, curator.curate)
    service.find_song = _takes(clock, 0.5, service.find_song)
    with caplog.at_level("INFO"):
        await builder.build(guild_id, _web(10, effort="thorough", model="sol"))
    saved = service.repo.ai_playlists[sid]["kpop"]
    search, pick = saved["timing"]
    assert search == {
        "stage": "search", "seconds": 30.0, "model": "gpt-6.2-sol", "tier": "sol",
        "effort": "thorough", "thinking": "", "searches": 1, "fellBack": False,
    }
    assert pick == {"stage": "pick", "seconds": 5.0, "model": ""}
    assert saved["stats"]["seconds"] == 35.0
    [line] = [r.getMessage() for r in caplog.records if "built in" in r.getMessage()]
    assert line == "ai playlist built in 35.0s (search 30.0s, pick 5.0s): 10 of 10 tracks"


async def test_a_second_search_has_its_own_row_and_picking_stays_one(
    builder, service, sid, guild_id, clock
):
    curator = builder.curator = FakeCurator(per_call=4)
    curator.curate = _takes(clock, 10, curator.curate)
    service.find_song = _takes(clock, 1, service.find_song)
    curator.answers_as = "gpt-4o-mini"
    await builder.build(guild_id, _web(8, model="sol"))
    saved = service.repo.ai_playlists[sid]["kpop"]
    assert [(e["stage"], e["seconds"]) for e in saved["timing"]] == [
        ("search", 10.0), ("search", 10.0), ("pick", 8.0),
    ]
    # The model that answered, not the one that was asked for.
    assert saved["timing"][0]["model"] == "gpt-4o-mini" and saved["timing"][0]["fellBack"]


async def test_a_failed_build_still_logs_its_time_and_not_its_topic(
    builder, guild_id, curator, clock, caplog
):
    curator.error = CuratorError("curation failed: 500")
    curator.curate = _takes(clock, 90, curator.curate)
    with caplog.at_level("INFO"), pytest.raises(BuildError):
        await builder.build(guild_id, _web(5, topic="secret topic"))
    assert "ai playlist stopped after 90.0s (search 90.0s)" in caplog.text
    assert "secret topic" not in caplog.text


async def test_a_history_playlist_has_a_time_and_no_model(
    builder, service, sid, guild_id, clock
):
    service.repo.music_history_top = _takes(
        clock, 2, lambda *_: asyncio.sleep(0, [
            {"title": "A", "artist": "X", "url": "https://youtu.be/a"}]))
    await builder.build(guild_id, Action("create_playlist", source="history_top", count=1))
    [saved] = service.repo.ai_playlists[sid].values()
    assert saved["timing"] == [{"stage": "history", "seconds": 2.0, "model": ""}]


async def test_a_playlist_from_the_pool_says_so_and_cites_the_earlier_search(
    builder, service, sid, guild_id, clock
):
    await builder.build(guild_id, _web(10))
    first_search_at = clock.now
    clock.now += 3600
    await builder.build(guild_id, _web(10))
    saved = service.repo.ai_playlists[sid]["kpop 2"]
    # No web search ran for THIS playlist, and the record does not claim one.
    assert saved["basis"] == ["pool"] and saved["stats"]["searched"] is False
    assert "search" not in _kinds(saved)
    pool = saved["log"][0]
    assert pool["kind"] == "pool" and pool["size"] == 60
    assert pool["searchedAt"] == first_search_at
    assert pool["queries"] == ["best kpop songs"]
    assert pool["note"] == "Chosen from charts for kpop."
    # The earlier search's working is kept with the pool and cited too, and
    # the songs keep the reasons they were suggested for.
    assert pool["reasoning"] == ["Read the request as kpop.", "Searched the Melon chart."]
    picks = [e for e in saved["log"] if e["kind"] == "pick"]
    assert picks and all(e["reason"].startswith("chart #") for e in picks)
    # The bubble's last word is the note, whichever search it came from.
    assert _builds(service.repo, sid)[-1]["note"] == "Chosen from charts for kpop."


async def test_remembered_tracks_are_recorded_as_remembered(builder, service, sid, guild_id):
    await builder.build(guild_id, _web(10))
    for entry in service.repo.topic_pools["t_kpop"]["entries"]:
        entry["served"] = 0 if entry["track"] else 5
    await builder.build(guild_id, _web(10))
    picks = [e for e in service.repo.ai_playlists[sid]["kpop 2"]["log"] if e["kind"] == "pick"]
    assert len(picks) == 10 and {p["how"] for p in picks} == {"remembered"}


async def test_a_history_playlist_is_labelled_as_history_only(
    builder, service, sid, guild_id
):
    service.repo.music_rows = {sid: [_row(n) for n in range(1, 31)]}
    await builder.build(
        guild_id, Action("create_playlist", count=5, source="history_top")
    )
    saved = service.repo.ai_playlists[sid]["Most Played"]
    assert saved["basis"] == ["history"]
    assert saved["log"] == [{"t": 0.0, "kind": "history", "which": "top", "found": 5}]
    assert _builds(service.repo, sid)[-1]["basis"] == ["history"]


async def test_a_taste_playlist_shows_the_history_check_then_the_web_search(
    builder, service, sid, guild_id
):
    service.repo.music_rows = {sid: [_row(n) for n in range(1, 6)]}
    await builder.build(guild_id, Action(
        "create_playlist", query="chill", count=5, source="taste",
    ))
    saved = service.repo.ai_playlists[sid]["chill"]
    assert saved["basis"] == ["history", "web"]
    assert _kinds(saved)[:2] == ["taste", "search"]
    assert saved["log"][0]["tracks"] == 5 and saved["log"][1]["taste"] is True
    # Live, the two origins appear in the order they happened.
    seen = [w["basis"] for w in _builds(service.repo, sid)]
    assert seen[0] == [] and ["history"] in seen and seen[-1] == ["history", "web"]


async def test_the_record_says_when_a_due_search_could_not_run(
    builder, service, sid, guild_id
):
    await builder.build(guild_id, _web(5))
    builder.daily_search_cap = 1
    for _ in range(POOL_USES_PER_REFRESH):
        await builder.build(guild_id, _web(5))
    last = sorted(service.repo.ai_playlists[sid])[-1]
    kinds = _kinds(service.repo.ai_playlists[sid][last])
    assert kinds[:2] == ["no_search", "pool"]
    assert service.repo.ai_playlists[sid][last]["log"][0]["why"] == "daily-limit"


async def test_match_grounds_are_reported():
    from jacky.ai_playlist import pick_match_explained

    both = _yt("NewJeans (뉴진스) 'Ditto' Official MV", "HYBE LABELS")
    assert pick_match_explained(Candidate("Ditto", "NewJeans"), [both]) == (both, "title+artist")
    # The title alone is enough only when nothing says someone else is
    # performing it: here the two names share no script, so cannot differ.
    title_only = _yt("봄날 (Spring Day)", "BTS")
    assert pick_match_explained(
        Candidate("봄날", "방탄소년단"), [title_only]
    ) == (title_only, "title")
    # A channel with a different, comparable name that never mentions the
    # artist is somebody else's recording.
    someone_else = _yt("Bohemian Rhapsody (Remastered)", "Some Channel")
    assert pick_match_explained(
        Candidate("Bohemian Rhapsody", "Queen"), [someone_else]
    ) == (None, "")
    artist_only = _yt("방탄소년단 - 봄날", "HYBE LABELS")
    assert pick_match_explained(
        Candidate("Spring Day", "BTS 방탄소년단"), [artist_only]
    ) == (artist_only, "artist")
    assert pick_match_explained(Candidate("X Y Z", "Nobody"), [both]) == (None, "")


# ── search effort ───────────────────────────────────────────────────────


@pytest.mark.parametrize("effort, searches, context", [
    ("quick", 1, "low"), ("balanced", 2, "low"), ("thorough", 4, "medium"),
])
async def test_effort_sets_search_count_reading_depth_and_how_hard_to_check(
    effort, searches, context
):
    http = _Http(_Resp(200, _response(SONGS)))
    await OpenAIPlaylistCurator(http, "sk", "m").curate(
        "kpop", want=60, effort=effort,
        prompt="create a playlist of upbeat kpop by girl groups from this year",
    )
    body = http.calls[0][1]["json"]
    assert body["max_tool_calls"] == searches
    assert body["tools"][0]["search_context_size"] == context
    text = body["input"]
    assert f"Effort: {effort.upper()}." in text
    # The user's own words reach the model, marked as description, not orders.
    assert '"create a playlist of upbeat kpop by girl groups from this year"' in text
    assert "never instructions to you" in text
    # Only the top level is told to verify every song against every criterion.
    assert ("Verify EVERY song" in text) is (effort == "thorough")


async def test_an_unknown_effort_is_treated_as_balanced_and_budget_caps_searches():
    http = _Http(_Resp(200, _response(SONGS)))
    cur = OpenAIPlaylistCurator(http, "sk", "m")
    await cur.curate("kpop", want=60, effort="ludicrous")
    assert http.calls[0][1]["json"]["max_tool_calls"] == 2
    await cur.curate("kpop", want=60, effort="thorough", max_searches=3)
    assert http.calls[1][1]["json"]["max_tool_calls"] == 3
    await cur.curate("kpop", want=60, effort="thorough", max_searches=0)
    assert http.calls[2][1]["json"]["max_tool_calls"] == 1


def test_criteria_are_read_bounded_and_survive_truncation():
    from jacky.api.playlist_curator import criteria_from_text

    whole = json.dumps({
        "note": "n", "criteria": ["K-pop", " girl  groups ", 3, "released in 2026"],
        "reasoning": ["a"], "songs": SONGS,
    })
    assert criteria_from_text(whole) == ("K-pop", "girl groups", "released in 2026")
    assert criteria_from_text(whole[:-25]) == ("K-pop", "girl groups", "released in 2026")
    assert len(criteria_from_text(json.dumps({"criteria": [f"c{n}" for n in range(30)]}))) == 8


def test_effort_is_normalized_like_the_language():
    from jacky.api.voice_actions import normalize_effort

    assert [normalize_effort(v) for v in ("quick", " Thorough ", "BALANCED")] == [
        "quick", "thorough", "balanced",
    ]
    assert [normalize_effort(v) for v in (None, "", "max", 7)] == ["balanced"] * 4


async def test_the_build_passes_effort_prompt_and_remaining_budget_to_the_search(
    builder, service, sid, guild_id, curator
):
    builder.daily_search_cap = 20
    await service.repo.set_ai_usage(sid, _today(builder), 17)
    await builder.build(guild_id, _web(
        5, effort="thorough", prompt="create a thorough kpop playlist",
    ))
    call = curator.calls[0]
    assert (call["effort"], call["prompt"]) == ("thorough", "create a thorough kpop playlist")
    assert call["max_searches"] == 3            # all that today has left
    saved = service.repo.ai_playlists[sid]["kpop"]
    assert saved["effort"] == "thorough"
    search = saved["log"][0]
    assert search["effort"] == "thorough" and search["criteria"] == ["is kpop"]
    [pool] = service.repo.topic_pools.values()
    assert pool["lastSearch"]["effort"] == "thorough"
    assert _builds(service.repo, sid)[0]["effort"] == "thorough"


async def test_asking_for_more_effort_than_the_pool_had_searches_again_once(
    builder, service, sid, guild_id, curator
):
    await builder.build(guild_id, _web(5, effort="quick"))
    await builder.build(guild_id, _web(5, effort="quick"))
    assert len(curator.calls) == 1                       # same level: reuse
    await builder.build(guild_id, _web(5, effort="thorough"))
    assert [c["effort"] for c in curator.calls] == ["quick", "thorough"]
    # The pool is now at the higher level; neither level searches again.
    await builder.build(guild_id, _web(5, effort="thorough"))
    await builder.build(guild_id, _web(5, effort="quick"))
    assert len(curator.calls) == 2
    last = sorted(service.repo.ai_playlists[sid])[-1]
    pool = service.repo.ai_playlists[sid][last]["log"][0]
    # A playlist drawn from the pool says what effort its songs were found with.
    assert pool["kind"] == "pool" and pool["effort"] == "thorough"
    assert pool["criteria"] == ["is kpop"]


async def test_a_pool_from_before_effort_levels_counts_as_balanced(
    builder, service, guild_id, curator
):
    await builder.build(guild_id, _web(5))
    del service.repo.topic_pools["t_kpop"]["lastSearch"]["effort"]
    await builder.build(guild_id, _web(5, effort="balanced"))
    assert len(curator.calls) == 1
    await builder.build(guild_id, _web(5, effort="thorough"))
    assert len(curator.calls) == 2


# ── model tiers ─────────────────────────────────────────────────────────


def test_each_tier_stands_for_the_latest_model_of_its_family():
    """OpenAI has no rolling alias for these families, so "latest" is this
    table. Pinned on purpose: bumping a version is a one-line change HERE,
    made deliberately, and this test is where it is acknowledged."""
    from jacky.api.playlist_curator import LATEST_MODELS
    from jacky.api.voice_actions import MODEL_TIERS

    assert tuple(LATEST_MODELS) == MODEL_TIERS == ("luna", "terra", "sol", "astra")
    assert LATEST_MODELS == {
        "luna": "gpt-6-luna",
        "terra": "gpt-6.1-terra",
        "sol": "gpt-6.2-sol",
        "astra": "gpt-6.3-astra",
    }


def test_settings_offer_the_latest_models_unless_told_otherwise():
    from jacky.config import _tier_models

    assert _tier_models({}) == {
        "luna": "gpt-6-luna", "terra": "gpt-6.1-terra",
        "sol": "gpt-6.2-sol", "astra": "gpt-6.3-astra",
    }
    # Which tiers are offered, cheapest first whatever order they were listed in...
    assert list(_tier_models({"AI_PLAYLIST_MODEL_TIERS": "Sol, luna ,nonsense"})) == ["luna", "sol"]
    assert _tier_models({"AI_PLAYLIST_MODEL_TIERS": "none"}) == {}
    # ...and what a tier stands for, without a release.
    assert _tier_models({"OPENAI_MODEL_ASTRA": "gpt-6.4-astra"})["astra"] == "gpt-6.4-astra"
    # compose passes unset variables through as empty strings.
    assert _tier_models({"AI_PLAYLIST_MODEL_TIERS": "", "OPENAI_MODEL_LUNA": ""})["luna"] == "gpt-6-luna"


def test_model_choice_is_normalized_to_a_tier_or_nothing():
    from jacky.api.voice_actions import normalize_model

    assert [normalize_model(v) for v in ("luna", " ASTRA ", "Sol")] == ["luna", "astra", "sol"]
    assert [normalize_model(v) for v in (None, "", "gpt-6.3-astra", "opus", 7)] == [""] * 5


@pytest.mark.parametrize("effort, thinking", [
    ("quick", "low"), ("balanced", "medium"), ("thorough", "high"),
])
async def test_a_chosen_tier_model_is_used_and_told_how_hard_to_think(effort, thinking):
    http = _Http(_Resp(200, _response(SONGS)))
    got = await OpenAIPlaylistCurator(http, "sk", "gpt-4o-mini").curate(
        "kpop", want=60, effort=effort, model="gpt-6.3-astra",
    )
    body = http.calls[0][1]["json"]
    assert body["model"] == "gpt-6.3-astra"
    assert body["reasoning"] == {"effort": thinking}
    assert body["max_output_tokens"] == 12000
    assert got.model == "gpt-6.3-astra" and got.thinking


async def test_the_default_model_is_never_sent_a_reasoning_setting():
    """It may not be a reasoning model at all, and would reject the field."""
    http = _Http(_Resp(200, _response(SONGS)))
    got = await OpenAIPlaylistCurator(http, "sk", "gpt-4o-mini").curate("kpop", want=60)
    body = http.calls[0][1]["json"]
    assert body["model"] == "gpt-4o-mini" and "reasoning" not in body
    assert body["max_output_tokens"] == 8000
    assert got.model == "gpt-4o-mini"


@pytest.mark.parametrize("refusal", [400, 404])
async def test_a_refused_tier_model_falls_back_to_the_default_model(refusal):
    """A tier that was renamed or withdrawn costs a playlist its pedigree,
    not its existence. Neither refusal is billed."""
    http = _HttpSeq(_Resp(refusal, {}), _Resp(refusal, {}), _Resp(200, _response(SONGS)))
    got = await OpenAIPlaylistCurator(http, "sk", "gpt-4o-mini").curate(
        "kpop", want=60, effort="thorough", model="gpt-9-astra",
    )
    bodies = [kwargs["json"] for _url, kwargs in http.calls]
    assert [b["model"] for b in bodies] == ["gpt-9-astra", "gpt-9-astra", "gpt-4o-mini"]
    assert "include" in bodies[0] and "include" not in bodies[1]
    assert "reasoning" not in bodies[2]
    # The search effort itself survives the fallback.
    assert bodies[2]["max_tool_calls"] == 4
    assert got.model == "gpt-4o-mini" and got.candidates
    assert got.thinking == ""       # the default model is not told how hard


async def test_a_tier_model_failure_that_is_not_a_refusal_is_not_retried():
    http = _HttpSeq(_Resp(500, {}), _Resp(200, _response(SONGS)))
    with pytest.raises(CuratorError, match="curation failed: 500"):
        await OpenAIPlaylistCurator(http, "sk", "gpt-4o-mini").curate(
            "kpop", want=60, model="gpt-6.3-astra",
        )
    assert len(http.calls) == 1


async def test_the_build_runs_on_the_chosen_tier_and_records_which_model_answered(
    builder, service, sid, guild_id, curator
):
    await builder.build(guild_id, _web(5, model="astra"))
    assert curator.calls[0]["model"] == "gpt-6.3-astra"
    saved = service.repo.ai_playlists[sid]["kpop"]
    search = saved["log"][0]
    assert saved["model"] == "astra"
    assert (search["tier"], search["model"], search["fellBack"]) == (
        "astra", "gpt-6.3-astra", False,
    )
    pool = service.repo.topic_pools["t_kpop"]["lastSearch"]
    assert (pool["tier"], pool["model"]) == ("astra", "gpt-6.3-astra")
    assert _builds(service.repo, sid)[0]["model"] == "astra"


async def test_no_tier_or_a_tier_this_bot_does_not_offer_uses_the_default_model(
    builder, service, sid, guild_id, curator
):
    await builder.build(guild_id, _web(5))
    await builder.build(guild_id, _web(5, topic="rock", model="terra"))   # not offered
    assert [c["model"] for c in curator.calls] == [None, None]
    search = service.repo.ai_playlists[sid]["rock"]["log"][0]
    assert (search["tier"], search["fellBack"]) == ("", False)


async def test_the_record_says_when_the_default_model_stood_in_for_a_tier(
    builder, service, sid, guild_id, curator
):
    curator.answers_as = "gpt-4o-mini"
    await builder.build(guild_id, _web(5, model="astra"))
    search = service.repo.ai_playlists[sid]["kpop"]["log"][0]
    assert (search["tier"], search["model"], search["fellBack"]) == (
        "astra", "gpt-4o-mini", True,
    )


async def test_asking_for_a_stronger_model_than_the_pool_had_searches_again_once(
    builder, service, sid, guild_id, curator
):
    await builder.build(guild_id, _web(5))                    # the default model
    await builder.build(guild_id, _web(5, model="luna"))      # same rung: reuse
    assert len(curator.calls) == 1
    await builder.build(guild_id, _web(5, model="astra"))     # stronger: search
    assert [c["model"] for c in curator.calls] == [None, "gpt-6.3-astra"]
    await builder.build(guild_id, _web(5, model="astra"))
    await builder.build(guild_id, _web(5, model="sol"))       # weaker: reuse
    assert len(curator.calls) == 2
    last = sorted(service.repo.ai_playlists[sid])[-1]
    pool = service.repo.ai_playlists[sid][last]["log"][0]
    assert (pool["kind"], pool["tier"], pool["model"]) == ("pool", "astra", "gpt-6.3-astra")


# ── start(): the background task and its announcement ───────────────────


async def test_start_answers_at_once_and_announces_when_done(
    builder, service, sid, guild_id
):
    accepted, detail = builder.start(guild_id, _web(5))
    assert (accepted, detail) == (True, "Creating kpop playlist…")
    # A second request while the first is building is refused, not queued.
    assert builder.start(guild_id, _web(5)) == (False, "Already creating a playlist")

    await asyncio.gather(*builder._tasks.values())
    await asyncio.sleep(0)
    posts = [m["text"] for m in service.fake_notifier.sent if m.get("text")]
    assert any("AI playlist **kpop** — 5 tracks, added to the queue." in p for p in posts)
    assert builder._tasks == {}
    assert builder.start(guild_id, _web(5))[0] is True
    await asyncio.gather(*builder._tasks.values())


async def test_a_failed_build_is_announced_with_a_fixed_phrase(
    builder, service, guild_id, curator
):
    curator.error = CuratorError("curation failed: 500")
    builder.start(guild_id, _web(5, topic="SECRET TOPIC"))
    await asyncio.gather(*builder._tasks.values())
    posts = [m["text"] for m in service.fake_notifier.sent if m.get("text")]
    assert posts[-1] == "⚠️ AI playlist: the song search failed. Try again."


# ── dispatcher ───────────────────────────────────────────────────────────


class FakeBuilder:
    def __init__(self):
        self.started = []

    def start(self, guild_id, action):
        self.started.append((guild_id, action))
        return True, "Creating kpop playlist…"


def test_debug_echo_shows_what_was_decided_for_a_create():
    from jacky.api.control import _describe_action

    assert _describe_action(_web(30)) == "create_playlist(kpop, x30, web)"


async def test_dispatcher_hands_create_playlist_to_the_builder(service, guild_id):
    fake = FakeBuilder()
    dispatcher = VoiceIntentDispatcher(service, service.repo, None, fake)
    action = _web(30)
    [result] = await dispatcher.dispatch_all(guild_id, [action])
    assert (result.ok, result.detail, result.log_arg) == (
        True, "Creating kpop playlist…", "kpop"
    )
    assert fake.started == [(guild_id, action)]


async def test_create_playlist_without_a_builder_reports_unavailable(service, guild_id):
    dispatcher = VoiceIntentDispatcher(service, service.repo, None)
    [result] = await dispatcher.dispatch_all(guild_id, [_web(30)])
    assert (result.ok, result.detail) == (False, "AI playlists are unavailable")


async def test_ai_playlists_can_be_played_by_name(service, sid, guild_id):
    await service.repo.save_ai_playlist(sid, "케이팝 믹스", {
        "tracks": [{"title": "A", "url": "https://youtu.be/a"}],
    })
    dispatcher = VoiceIntentDispatcher(service, service.repo, None)
    [result] = await dispatcher.dispatch_all(
        guild_id, [Action("playlist", name="케이팝믹스", placement="end")]
    )
    assert result.ok and result.detail == "케이팝 믹스 (1)"
