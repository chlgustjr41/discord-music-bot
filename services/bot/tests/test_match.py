"""Telling a song's own recording from the videos around it (audio/match.py)
and the order the two searches are asked in (audio/finder.py)."""

import pytest

from jacky.audio.finder import MUSIC_FAILURES_BEFORE_REST, LookupFailed, SongFinder
from jacky.audio.match import (
    MUSIC,
    VIDEO,
    bridge_candidate,
    bridge_query,
    match_candidate,
    match_query,
    version_kinds,
)
from jacky.audio.models import LoadResult, to_identifier

from tests.conftest import make_track


def _t(title, author="Channel", length_ms=200_000, **info):
    track = make_track(
        title=title, author=author, length_ms=length_ms,
        url=f"https://www.youtube.com/watch?v={abs(hash((title, author))) % 10**9}",
    )
    track["info"].update(info)
    return track


# The first page of a real YouTube search for "IU Blueming" (2026-12-20):
# the song is in there, behind a live clip and ahead of a cover.
BLUEMING_VIDEOS = [
    _t("[MV] IU(아이유) _ Blueming(블루밍)", "1theK (원더케이)", 222_000),
    _t("[IU] Blueming Live Clip (2019 IU Tour Concert 'Love, poem')",
       "이지금 [IU Official]", 280_000),
    _t("IU(아이유) - Blueming (블루밍) (Audio)", "Rubik Music", 218_000),
    _t("IU(아이유) - Blueming (Sketchbook) | KBS WORLD TV 200918", "KBS WORLD TV", 248_000),
    _t("[4K] SEVENTEEN (세븐틴) - Blueming | IU’s Palette (아이유의 팔레트)",
       "So Hyang TV • Fan Channel", 230_000),
]
# ...and of a YouTube Music search for the same words.
BLUEMING_SONGS = [
    _t("Blueming", "IU", 218_000),
    _t("The Red Shoes (분홍신)", "IU", 255_000),
    _t("Havana", "IU", 250_000),
]


# ── what kind of video a title describes ─────────────────────────────────


@pytest.mark.parametrize("title, kinds", [
    ("Blueming", set()),
    ("NewJeans (뉴진스) 'Ditto' Dance Practice", {"dance"}),
    ("IU 'Blueming' 라이브 (밴드ver.)", {"live"}),
    ("Blueming - IU (Cover by Someone)", {"cover"}),
    ("블루밍 커버", {"cover"}),
    ("Ditto (sped up + reverb)", {"altered"}),
    ("Ditto 1 HOUR LOOP", {"loop"}),
    ("Ditto 1시간", {"loop"}),
    ("NewJeans - Ditto [M/V]", {"mv"}),
    ("IU - Blueming (Color Coded Lyrics Eng/Rom/Han/가사)", {"lyrics"}),
    ("Supernatural (Instrumental)", {"karaoke"}),
    ("Ditto (250 Remix)", {"remix"}),
    ("Ditto MV Reaction", {"mv", "reaction"}),
    ("NewJeans 'Ditto' fancam 직캠", {"live"}),
    ("IU(아이유) - Blueming (Sketchbook) | KBS WORLD TV 200918", {"live"}),
    ("NewJeans - Ditto [Music Bank / 2023.01.06]", {"live"}),
    ("Hype Boy (Acoustic)", {"variant"}),
    ("Ditto MV Teaser", {"mv", "extra"}),
])
def test_the_kind_of_video_is_read_from_its_title(title, kinds):
    assert version_kinds(title) == kinds


def test_kind_words_are_whole_words():
    """'alive' is not live, 'discover' is not a cover, 'lesson' needs the word."""
    assert version_kinds("Stayin' Alive") == set()
    assert version_kinds("Discover Weekly") == set()
    assert version_kinds("Covering nothing, restaged") == set()


# ── a playlist candidate: title + artist ─────────────────────────────────


def test_a_music_result_by_the_artist_is_the_song():
    found = match_candidate("Blueming", "아이유 IU", BLUEMING_SONGS, source=MUSIC)
    assert found.track is BLUEMING_SONGS[0]
    assert found.how == "title+artist" and found.reading.artist == "channel"


def test_a_music_search_never_answers_with_the_artists_other_songs():
    """Asked for a title it does not have, YouTube Music lists the artist's
    hits. None of them is the song."""
    assert match_candidate("Not A Real Song", "IU", BLUEMING_SONGS, source=MUSIC) is None


def test_a_music_result_by_another_performer_is_a_cover():
    songs = [
        _t("MEGALOVANIA", "Gecko&Tokage Parade", 165_000),
        _t("MEGALOVANIA", "Toby Fox", 156_000),
    ]
    found = match_candidate("Megalovania", "Toby Fox", songs, source=MUSIC)
    assert found.track is songs[1]
    assert match_candidate("Megalovania", "Toby Fox", songs[:1], source=MUSIC) is None


def test_among_videos_the_live_clip_and_the_cover_are_passed_over():
    found = match_candidate("Blueming", "아이유 IU", BLUEMING_VIDEOS)
    # The audio upload outranks the music video; neither the live clip on
    # the artist's own channel nor the cover is ever the answer.
    assert found.track is BLUEMING_VIDEOS[2]
    assert found.how == "title+artist"
    passed = dict(found.passed_over)
    assert passed["[IU] Blueming Live Clip (2019 IU Tour Concert 'Love, poem')"] == ("live",)
    only_wrong = [BLUEMING_VIDEOS[1], BLUEMING_VIDEOS[4]]
    assert match_candidate("Blueming", "아이유 IU", only_wrong) is None


def test_another_act_named_before_the_dash_is_a_cover_without_the_word():
    """"SEVENTEEN - Blueming | IU's Palette" credits IU and says "cover"
    nowhere. The name before the dash is the performer."""
    cover = BLUEMING_VIDEOS[4]
    assert match_candidate("Blueming", "아이유 IU", [cover]) is None
    # The artist's own name there, in either script, is the song itself.
    own = _t("아이유 - Blueming", "Some Uploader")
    assert match_candidate("Blueming", "아이유 IU", [own]).how == "title+artist"
    # ...and a tag before the dash is not a name.
    tagged = _t("[Official Audio] - Blueming by IU", "Some Uploader")
    assert match_candidate("Blueming", "IU", [tagged]) is not None


def test_a_dance_practice_is_never_the_song_even_alone():
    videos = [_t("NewJeans (뉴진스) 'Ditto' Dance Practice", "NewJeans")]
    assert match_candidate("Ditto", "NewJeans", videos) is None


def test_a_version_the_candidate_names_is_the_one_wanted():
    videos = [
        _t("NewJeans - Ditto (Official Audio)", "NewJeans"),
        _t("NewJeans - Ditto (250 Remix)", "NewJeans"),
    ]
    assert match_candidate("Ditto (250 Remix)", "NewJeans", videos).track is videos[1]
    assert match_candidate("Ditto", "NewJeans", videos).track is videos[0]


def test_a_song_whose_title_holds_a_kind_word_is_not_penalised_for_it():
    videos = [_t("One Direction - Live While We're Young", "One Direction")]
    assert match_candidate("Live While We're Young", "One Direction", videos) is not None


def test_a_topic_upload_beats_a_lyric_video():
    videos = [
        _t("IU - Blueming (Lyrics)", "LyricsHub"),
        _t("Blueming", "IU - Topic"),
    ]
    found = match_candidate("Blueming", "IU", videos)
    assert found.track is videos[1] and found.reading.topic


def test_a_blocked_link_is_never_chosen():
    """A video people marked as the wrong version."""
    bad = BLUEMING_SONGS[0]["info"]["uri"]
    assert match_candidate(
        "Blueming", "IU", BLUEMING_SONGS, source=MUSIC, blocked=[bad]
    ) is None
    found = match_candidate(
        "Blueming", "IU", BLUEMING_VIDEOS, blocked=[BLUEMING_VIDEOS[2]["info"]["uri"]]
    )
    assert found.track is BLUEMING_VIDEOS[0]


def test_a_known_length_breaks_a_tie():
    videos = [
        _t("IU - Blueming", "IU", 262_000),       # with a spoken intro
        _t("IU - Blueming", "IU", 218_000),
    ]
    assert match_candidate("Blueming", "IU", videos).track is videos[0]
    assert match_candidate("Blueming", "IU", videos, duration=218).track is videos[1]


def test_the_reading_is_kept_as_plain_data():
    found = match_candidate("Blueming", "IU", BLUEMING_SONGS, source=MUSIC)
    features = found.reading.features()
    assert features["source"] == "ytm" and features["rank"] == 0
    assert features["title"] is True and features["unasked"] == []


# ── free text someone asked to play ──────────────────────────────────────


def test_a_music_result_is_taken_when_it_accounts_for_every_word():
    assert match_query("IU Blueming", BLUEMING_SONGS, source=MUSIC).track is BLUEMING_SONGS[0]
    assert match_query("blueming by iu", BLUEMING_SONGS, source=MUSIC).track is BLUEMING_SONGS[0]
    # A request the music search only half answers is left to the videos.
    assert match_query("some chill jazz", [_t("Some", "Chill Band")], source=MUSIC) is None
    assert match_query("아이유 블루밍", BLUEMING_SONGS, source=MUSIC) is None


def test_among_videos_the_first_that_is_not_another_kind_is_played():
    videos = [BLUEMING_VIDEOS[1], BLUEMING_VIDEOS[3], BLUEMING_VIDEOS[0]]
    assert match_query("IU Blueming", videos).track is videos[2]


def test_a_version_asked_for_by_name_is_what_plays():
    assert match_query("IU Blueming live", BLUEMING_VIDEOS).track is BLUEMING_VIDEOS[1]


def test_when_every_video_is_another_kind_the_first_still_plays():
    """A request to play something plays something."""
    videos = [BLUEMING_VIDEOS[1], _t("IU 'Blueming' Dance Practice", "Fan")]
    assert match_query("IU Blueming", videos).track is videos[0]
    assert match_query("anything", []) is None


def test_long_videos_and_streams_are_fine_for_a_direct_request():
    mix = _t("lofi hip hop radio - beats to relax/study to", "Lofi Girl", 0, isStream=True)
    assert match_query("lofi hip hop radio", [mix]).track is mix


# ── the same song under its other name ───────────────────────────────────

# Real results (2026-12-20): YouTube Music lists 봄날 only as "Spring Day".
SPRING_DAY_SONGS = [
    _t("Spring Day", "BTS", 275_000),
    _t("Mikrokosmos", "BTS", 225_000),
]
SPRING_DAY_VIDEOS = [
    _t("BTS (방탄소년단) '봄날 (Spring Day)' Official MV", "HYBE LABELS", 329_000),
    _t("방탄소년단(BTS) - 봄날 [가사/Lyrics]", "Lyrics Channel", 275_000),
    _t("BTS - 봄날 Spring Day (MV)", "BTS", 329_000),
]


def test_a_song_listed_under_its_other_name_is_found_through_the_videos():
    assert match_candidate("봄날", "방탄소년단 BTS", SPRING_DAY_SONGS, source=MUSIC) is None
    video = match_candidate("봄날", "방탄소년단 BTS", SPRING_DAY_VIDEOS).track
    found = bridge_candidate("봄날", "방탄소년단 BTS", SPRING_DAY_SONGS, video)
    assert found.track is SPRING_DAY_SONGS[0] and found.reading.source == MUSIC
    # Not by a different act, and not a song the video does not name.
    other = [_t("Spring Day", "Some Tribute Band", 275_000)]
    assert bridge_candidate("봄날", "방탄소년단 BTS", other, video) is None
    assert bridge_candidate("봄날", "방탄소년단 BTS", SPRING_DAY_SONGS[1:], video) is None


def test_a_spoken_request_in_another_script_is_bridged_when_videos_agree():
    songs = [_t("Ditto", "NewJeans", 186_000), _t("Get Up", "NewJeans", 37_000)]
    videos = [
        _t("NewJeans 'Ditto' Lyrics (뉴진스 Ditto 가사)", "Jaeguchi"),
        _t("NewJeans (뉴진스) 'Ditto' Performance Video", "HYBE LABELS"),
        _t("NewJeans (뉴진스) 'Ditto' Official MV (side A)", "HYBE LABELS"),
    ]
    assert bridge_query("뉴진스 디토", songs, videos).track is songs[0]
    # One video is not agreement, and no songs means nothing to bridge to.
    assert bridge_query("뉴진스 디토", songs, videos[:1]) is None
    assert bridge_query("뉴진스 디토", [], videos) is None


async def test_the_finder_plays_the_song_rather_than_the_video_that_named_it():
    search = Searches(SPRING_DAY_SONGS, SPRING_DAY_VIDEOS)
    found = await SongFinder(search).find_candidate("봄날", "방탄소년단 BTS")
    assert found.track is SPRING_DAY_SONGS[0]
    search = Searches(SPRING_DAY_SONGS, SPRING_DAY_VIDEOS)
    result = await SongFinder(search).find_query("방탄소년단 봄날")
    assert result.first is SPRING_DAY_SONGS[0]
    assert search.calls == [("방탄소년단 봄날", True), ("방탄소년단 봄날", False)]


# ── which search is asked, and when ──────────────────────────────────────


def test_text_becomes_the_search_that_was_asked_for():
    assert to_identifier("iu blueming") == "ytsearch:iu blueming"
    assert to_identifier("iu blueming", search="ytmsearch") == "ytmsearch:iu blueming"
    assert to_identifier("iu blueming", search="anything-else") == "ytsearch:iu blueming"
    # A link is a link whichever search was named.
    assert to_identifier("https://evil.test/x", search="ytmsearch") is None


class Searches:
    """A fake PlayerService.search: canned answers, every call recorded."""

    def __init__(self, music=(), video=()):
        self.music, self.video = list(music), list(video)
        self.calls: list[tuple[str, bool]] = []
        self.music_error: Exception | None = None

    async def __call__(self, text, *, music=False):
        self.calls.append((text, music))
        if music:
            if self.music_error:
                raise self.music_error
            return LoadResult(kind="search", tracks=self.music)
        return LoadResult(kind="search" if self.video else "empty", tracks=self.video)


async def test_a_candidate_found_as_a_song_costs_one_search():
    search = Searches(BLUEMING_SONGS, BLUEMING_VIDEOS)
    found = await SongFinder(search).find_candidate("Blueming", "IU")
    assert found.track is BLUEMING_SONGS[0]
    assert search.calls == [("IU Blueming", True)]


async def test_a_candidate_the_music_search_does_not_settle_goes_to_videos():
    search = Searches(BLUEMING_SONGS[1:], BLUEMING_VIDEOS)
    found = await SongFinder(search).find_candidate("Blueming", "IU")
    assert found.track is BLUEMING_VIDEOS[2] and found.reading.source == VIDEO
    assert search.calls == [("IU Blueming", True), ("IU Blueming", False)]


async def test_a_played_query_leads_with_the_song():
    search = Searches(BLUEMING_SONGS, BLUEMING_VIDEOS)
    result = await SongFinder(search).find_query("IU Blueming")
    assert result.first is BLUEMING_SONGS[0] and len(result.tracks) == 3


async def test_a_query_naming_a_version_skips_the_music_search():
    search = Searches(BLUEMING_SONGS, BLUEMING_VIDEOS)
    result = await SongFinder(search).find_query("IU Blueming live")
    assert result.first is BLUEMING_VIDEOS[1]
    assert search.calls == [("IU Blueming live", False)]
    # The rest of the results are still there, in their order.
    assert result.tracks[1:] == [BLUEMING_VIDEOS[0], *BLUEMING_VIDEOS[2:]]


async def test_a_broken_music_search_costs_nothing_and_is_left_alone_for_a_while():
    now = [0.0]
    search = Searches(BLUEMING_SONGS, BLUEMING_VIDEOS)
    search.music_error = RuntimeError("GET /loadtracks?identifier=ytmsearch%3Asecret")
    finder = SongFinder(search, clock=lambda: now[0])
    for _ in range(MUSIC_FAILURES_BEFORE_REST):
        assert (await finder.find_query("IU Blueming")).first is BLUEMING_VIDEOS[0]
    asked = len(search.calls)
    # Resting: only the video search is asked.
    await finder.find_query("IU Blueming")
    assert search.calls[asked:] == [("IU Blueming", False)]
    # ...and it is tried again later.
    now[0] += 11 * 60
    search.music_error = None
    assert (await finder.find_query("IU Blueming")).first is BLUEMING_SONGS[0]


async def test_a_search_youtube_did_not_answer_is_not_no_such_song():
    """What Lavalink really sends then: HTTP 200, loadType "error"."""
    async def search(text, *, music=False):
        return LoadResult.from_response({"loadType": "error", "data": {
            "message": "Something went wrong while looking up the track.",
            "severity": "fault", "cause": "FriendlyException",
        }})

    with pytest.raises(LookupFailed):
        await SongFinder(search).find_candidate("Blueming", "IU")
    with pytest.raises(LookupFailed) as failure:
        await SongFinder(search).find_query("IU Blueming")
    # Shown to people, and logged: never what was asked for.
    assert "Blueming" not in str(failure.value)


async def test_a_failing_video_search_is_the_lookups_failure():
    async def search(text, *, music=False):
        if music:
            return LoadResult(kind="empty")
        raise RuntimeError("node down")

    with pytest.raises(RuntimeError):
        await SongFinder(search).find_candidate("Blueming", "IU")


async def test_play_requests_go_through_the_finder_and_links_do_not(service):
    service.node.load_results["ytmsearch:IU Blueming"] = LoadResult(
        kind="search", tracks=BLUEMING_SONGS,
    )
    result = await service.resolve_play("IU Blueming")
    assert result.first is BLUEMING_SONGS[0]
    await service.resolve_play("https://youtu.be/abc123")
    assert service.node.loads == ["ytmsearch:IU Blueming", "https://youtu.be/abc123"]
    # A link is never turned into a search.
    assert (await service.search("https://evil.test/x")).unsupported
    assert (await service.resolve_play("https://evil.test/x")).unsupported
    assert len(service.node.loads) == 2
