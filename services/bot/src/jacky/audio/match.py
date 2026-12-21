"""Tell a song's own recording from the videos that surround it.

A YouTube search for a song returns the song — and its dance practice, a
live clip, three covers, a lyric video, a one-hour loop and a reaction. All
of them name the title and the artist, so "the result that names both" is
not enough to mean "the track". This module is the judgement the rest of the
bot uses instead of "the first result":

- `version_kinds` reads what KIND of video a title describes (cover, live,
  dance, …) from a fixed table of words, in the languages the bot is used in.
- `match_candidate` picks the search result that IS a given title + artist,
  for AI playlists. A result of an unasked-for kind is never accepted.
- `match_query` does the same for free text someone asked to play, where
  there is no separate title and artist to check against.

Two kinds of search feed it. A YouTube MUSIC search ("ytm") returns songs:
`title` is the song's title and `author` is the performer. A plain YouTube
search ("yt") returns videos: the title is whatever the uploader wrote and
`author` is the channel. The same rules read both, but they trust different
fields, which is why every function is told which search its results are from.

Pure functions over Lavalink track objects. Nothing here does I/O.
"""

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

MUSIC, VIDEO = "ytm", "yt"

# Search results looked at per lookup, and the length a single song may be.
# Streams and anything outside the range are never accepted for a playlist
# candidate: an hour-long "best of" mix matches every title in it.
CONSIDER = 5
MIN_TRACK_S, MAX_TRACK_S = 60, 12 * 60

_WORD = re.compile(r"\w+")
_KEY_STRIP = re.compile(r"[\W_]+")


def norm(text: str) -> str:
    """Letters and digits only, lower-cased: 'K-Pop' and 'kpop' are equal."""
    return _KEY_STRIP.sub("", text.lower())


def tokens(text: str) -> set[str]:
    """Words worth matching on: two or more characters, or any single
    non-ASCII character (one CJK character is a word; one Latin letter is
    noise)."""
    return {
        w for w in _WORD.findall(text.lower())
        if len(w) > 1 or not w.isascii()
    }


# ── what kind of video a title describes ─────────────────────────────────
# kind -> the words that give it away. ASCII entries are matched as whole
# words in sequence ("live" is not found in "alive"; "m v" finds "M/V");
# the rest are matched as substrings, because Korean, Japanese and Chinese
# are not written with spaces around them.
VERSION_WORDS: dict[str, tuple[str, ...]] = {
    "cover": ("cover", "covers", "covered", "커버", "カバー", "歌ってみた", "翻唱"),
    "dance": (
        "dance practice", "dance cover", "dance ver", "dance version",
        "dance performance", "performance video", "performance ver",
        "choreography", "choreo", "relay dance",
        "안무", "댄스", "ダンス", "踊ってみた", "舞蹈",
    ),
    "live": (
        "live", "concert", "fancam", "fan cam", "stage", "encore",
        "unplugged", "busking",
        "라이브", "콘서트", "직캠", "무대", "앵콜", "버스킹",
        "ライブ", "コンサート", "现场", "現場",
        # Broadcast stages and studio-session series: a performance for the
        # show, not the record, and titled with the show rather than "live".
        "inkigayo", "music bank", "m countdown", "show champion",
        "music core", "sketchbook", "killing voice", "tiny desk",
        "first take", "kbs", "mbc", "sbs", "mnet",
        "인기가요", "뮤직뱅크", "엠카운트다운", "음악중심", "스케치북", "킬링보이스",
    ),
    "reaction": ("reaction", "reacts", "reacting", "리액션", "リアクション", "反应", "反應"),
    "karaoke": (
        "karaoke", "instrumental", "inst", "off vocal", "backing track",
        "minus one", "acapella", "a cappella",
        "노래방", "반주", "カラオケ", "伴奏",
    ),
    "altered": (
        "sped up", "speed up", "slowed", "reverb", "nightcore", "daycore",
        "8d", "bass boosted", "배속", "倍速",
    ),
    "loop": (
        "1 hour", "1hour", "one hour", "10 hours", "hour loop", "loop",
        "1시간", "1時間", "一小时", "一小時",
    ),
    "remix": (
        "remix", "mashup", "mash up", "medley", "megamix",
        "리믹스", "매시업", "메들리", "リミックス", "メドレー",
    ),
    "extra": (
        "teaser", "trailer", "behind", "making", "interview", "vlog",
        "shorts", "preview", "tutorial", "lesson", "how to play",
        "티저", "비하인드", "메이킹", "ティーザー", "メイキング", "预告", "預告",
    ),
    "variant": (
        "acoustic", "piano ver", "piano version", "orchestral",
        "orchestra ver", "8 bit", "8bit", "lofi", "lo fi", "music box",
        "어쿠스틱", "오르골", "アコースティック", "オルゴール",
    ),
    "lyrics": ("lyrics", "lyric", "color coded", "가사", "歌詞", "歌词"),
    "mv": (
        "mv", "m v", "music video", "official video",
        "뮤직비디오", "ミュージックビデオ",
    ),
}
# A lyric video or a music video still plays the studio recording, so these
# two only cost a few points. Every other kind is a different recording, or
# not a recording of the song at all.
SOFT_KINDS = frozenset({"lyrics", "mv"})
HARD_KINDS = frozenset(VERSION_WORDS) - SOFT_KINDS

_TABLE: list[tuple[str, tuple[str, ...] | str]] = [
    (kind, tuple(word.split()) if word.isascii() else word)
    for kind, words in VERSION_WORDS.items()
    for word in words
]


def version_kinds(text: str) -> frozenset[str]:
    """Every kind of version `text` describes. Empty for a plain title."""
    lowered = text.lower()
    words = _WORD.findall(lowered)
    found: set[str] = set()
    for kind, phrase in _TABLE:
        if kind in found:
            continue
        if isinstance(phrase, str):
            if phrase in lowered:
                found.add(kind)
            continue
        size = len(phrase)
        if any(tuple(words[i:i + size]) == phrase
               for i in range(len(words) - size + 1)):
            found.add(kind)
    return frozenset(found)


# ── reading one search result ────────────────────────────────────────────

_TOPIC_SUFFIX = " - topic"
_AUDIO = (("official", "audio"), ("audio",))


def _is_latin(token: str) -> bool:
    return token.isascii()


def _comparable(left: set[str], right: set[str]) -> bool:
    """Can two names be compared word for word? Only when both are written,
    at least in part, in the same script: 'IU' and '아이유' share no word and
    are still the same artist."""
    return (
        (any(map(_is_latin, left)) and any(map(_is_latin, right)))
        or (not all(map(_is_latin, left)) and not all(map(_is_latin, right)))
    )


# Words in the part of a video title before " - " that are not a name.
_NOT_A_NAME = frozenset({
    "official", "audio", "video", "mv", "lyrics", "lyric", "hd", "hq", "4k",
    "8k", "full", "new", "eng", "sub", "가사",
})


def _led_by_another(video_title: str, title: str, artist_tokens: set[str]) -> bool:
    """Is the video titled "Somebody Else - <the song>"?

    Before the dash is where YouTube names the performer, so a different
    name there is another act's version — however prominently the original
    artist is credited later in the title ("SEVENTEEN - Blueming | IU's
    Palette"). No word like "cover" needs to appear for this to be one.
    """
    head, dash, rest = video_title.partition(" - ")
    if not dash or not norm(title) or norm(title) not in norm(rest):
        return False
    lead = {t for t in tokens(head) - _NOT_A_NAME if not t.isdigit()}
    return (
        bool(lead) and bool(artist_tokens) and not lead & artist_tokens
        and _comparable(lead, artist_tokens)
    )


@dataclass(frozen=True)
class Reading:
    """What one search result looks like next to what was asked for. Kept
    with a catalog entry, so that the features a choice was made on can be
    looked at again (and learned from) later."""

    source: str            # MUSIC or VIDEO
    rank: int              # position in the search results, 0 first
    title: bool            # names the song
    artist: str            # "channel", "mention" or ""
    conflict: bool         # performed by somebody else, as far as can be told
    topic: bool            # an auto-generated "Artist - Topic" upload
    audio: bool            # says "audio"
    unasked: tuple[str, ...]   # kinds the video is, that nobody asked for
    missing: tuple[str, ...]   # kinds asked for, that the video is not
    duration: int          # seconds

    @property
    def blocking(self) -> tuple[str, ...]:
        return tuple(k for k in self.unasked if k in HARD_KINDS)

    def features(self) -> dict:
        return {
            "source": self.source, "rank": self.rank, "title": self.title,
            "artist": self.artist, "conflict": self.conflict,
            "topic": self.topic, "audio": self.audio,
            "unasked": list(self.unasked), "missing": list(self.missing),
            "duration": self.duration,
        }


def _info(track: object) -> dict | None:
    info = track.get("info") if isinstance(track, dict) else None
    return info if isinstance(info, dict) else None


def _text(info: dict, key: str) -> str:
    value = info.get(key)
    return value if isinstance(value, str) else ""


def read_result(
    info: dict, *, title: str, artist: str, asked: frozenset[str],
    source: str, rank: int,
) -> Reading:
    """Compare one result with the wanted `title` and `artist`. `asked` is
    the kinds of version the request itself named."""
    video_title, author = _text(info, "title"), _text(info, "author")
    topic = author.lower().endswith(_TOPIC_SUFFIX)
    if topic:
        author = author[:-len(_TOPIC_SUFFIX)]

    title_norm, title_tokens = norm(title), tokens(title)
    haystack = f"{video_title} {author}"
    hay_norm, hay_tokens = norm(haystack), tokens(haystack)
    names_title = bool(title_norm) and (
        title_norm in hay_norm
        or (bool(title_tokens)
            and len(title_tokens & hay_tokens) * 2 >= len(title_tokens))
    )

    artist_tokens, author_tokens = tokens(artist), tokens(author)
    other_act = False
    if artist_tokens & author_tokens:
        names_artist = "channel"
    elif _led_by_another(video_title, title, artist_tokens):
        names_artist, other_act = "", True
    elif artist_tokens & tokens(video_title):
        names_artist = "mention"
    else:
        names_artist = ""
    # A music result's `author` IS the performer. A video's is whoever
    # uploaded it — a label, a lyrics channel — so a different name there
    # only counts against it when the artist is not named in the title either.
    conflict = other_act or (
        not names_artist and bool(artist_tokens) and bool(author_tokens)
        and _comparable(artist_tokens, author_tokens)
    )

    kinds = version_kinds(video_title)
    words = _WORD.findall(video_title.lower())
    audio = any(
        tuple(words[i:i + len(phrase)]) == phrase
        for phrase in _AUDIO for i in range(len(words) - len(phrase) + 1)
    )
    length = info.get("length")
    return Reading(
        source=source, rank=rank, title=names_title, artist=names_artist,
        conflict=conflict, topic=topic, audio=audio,
        unasked=tuple(sorted(kinds - asked)),
        missing=tuple(sorted(asked - kinds)),
        duration=(length if isinstance(length, int) else 0) // 1000,
    )


def score(reading: Reading, *, duration: int | None = None) -> float:
    """How good a pick this result is, among results that are acceptable at
    all. Higher is better. The weights are hand-set; once enough thumbs have
    been collected they are what a trained model would replace."""
    value = 0.0
    value += 30 if reading.title else 0
    value += {"channel": 40, "mention": 20}.get(reading.artist, 0)
    # The studio recording, as plainly as YouTube labels one.
    value += 15 if reading.source == MUSIC or reading.topic else 0
    value += 8 if reading.audio else 0
    value -= 8 if "lyrics" in reading.unasked else 0
    value -= 5 if "mv" in reading.unasked else 0
    value -= 25 * len(reading.missing)
    value -= 2 * reading.rank
    if duration and reading.duration:
        off = abs(reading.duration - duration)
        if off <= 3:
            value += 10
        elif off <= 10:
            value += 4
        elif off > max(30, duration * 0.15):
            value -= 20
    return value


@dataclass(frozen=True)
class Match:
    track: dict
    how: str                 # "title+artist" | "title" | "artist" | "query"
    score: float
    reading: Reading
    # Results passed over for being the wrong kind of video, as
    # (video title, kinds) — the build record can say what was avoided.
    passed_over: tuple[tuple[str, tuple[str, ...]], ...] = field(default=())


def _url(info: dict) -> str:
    return _text(info, "uri")


def _weight(title: str) -> int:
    """How much of a name a title is. One CJK character counts for two
    letters: "봄날" is a whole title, "Go" names half of YouTube."""
    return sum(1 if c.isascii() else 2 for c in norm(title))


def match_candidate(
    title: str, artist: str, tracks: Sequence, *,
    source: str = VIDEO, blocked: Iterable[str] = (),
    duration: int | None = None, allow_artist_only: bool | None = None,
) -> Match | None:
    """The search result that IS `title` by `artist`, or None.

    A result is acceptable on one of three grounds, best first:

    - "title+artist": it names the song, and the artist is its performer or
      channel, or is named in its title;
    - "title": it names the song and nothing says someone else performs it;
    - "artist": it is the FIRST result and at least names the artist — which
      keeps a song listed under its Korean title findable from its English
      one, at the cost that a made-up title by a real artist becomes some
      other song by that artist. Only for a video search: a music search
      answers an unknown title with the artist's other songs, every time.

    Among results on the same ground, the highest `score` wins. Never
    accepted, on any ground: a stream, a result outside
    MIN_TRACK_S..MAX_TRACK_S, a link in `blocked` (videos people have marked
    as the wrong version), and a result of a kind the request did not ask
    for — a cover, a live cut, a dance practice. No match at all is better
    than one of those: the playlist has other candidates.
    """
    if allow_artist_only is None:
        allow_artist_only = source == VIDEO
    blocked = set(blocked)
    asked = version_kinds(f"{title} {artist}")
    # A title must be a real word's worth before it can stand without the
    # artist.
    title_long_enough = _weight(title) >= 4

    best: tuple[int, float, int] | None = None
    chosen: Match | None = None
    passed: list[tuple[str, tuple[str, ...]]] = []
    first_usable = True
    for rank, track in enumerate(tracks[:CONSIDER]):
        info = _info(track)
        if info is None or info.get("isStream"):
            continue
        length_s = (info.get("length") or 0) // 1000
        if not MIN_TRACK_S <= length_s <= MAX_TRACK_S:
            continue
        is_first, first_usable = first_usable, False
        if _url(info) in blocked:
            continue
        reading = read_result(
            info, title=title, artist=artist, asked=asked,
            source=source, rank=rank,
        )
        if reading.blocking:
            if reading.title:
                passed.append((_text(info, "title"), reading.blocking))
            continue
        if reading.title and reading.artist:
            tier, how = 2, "title+artist"
        elif reading.title and title_long_enough and not reading.conflict:
            tier, how = 1, "title"
        elif allow_artist_only and is_first and reading.artist:
            tier, how = 0, "artist"
        else:
            continue
        value = score(reading, duration=duration)
        key = (tier, value, -rank)
        if best is None or key > best:
            best = key
            chosen = Match(track, how, value, reading)
    if chosen is None:
        return None
    return Match(chosen.track, chosen.how, chosen.score, chosen.reading, tuple(passed))


# Words in a spoken or typed request that are not part of the song's name.
_FILLER = frozenset({
    "by", "the", "a", "an", "of", "and", "song", "songs", "music", "track",
    "feat", "ft", "official", "audio",
    "노래", "곡",
})


def asks_for_a_version(query: str) -> bool:
    """Does the request itself name a kind of video ("… live", "… dance
    practice")? Then a music search, which only knows songs, cannot answer."""
    return bool(version_kinds(query))


def match_query(
    query: str, tracks: Sequence, *, source: str = VIDEO,
    blocked: Iterable[str] = (),
) -> Match | None:
    """The result to play for free text someone asked for, or None.

    From a MUSIC search a result is taken only when it accounts for every
    word of the request (title and performer together): then it is the named
    song, as a clean recording. Anything looser is left to the video search,
    because a music search answers "some jazz" with a song called that.

    From a VIDEO search the answer is the first result that is not a kind of
    video nobody asked for — so the search's own ranking still decides, minus
    the covers and live clips ahead of the song. When every result is one,
    the first is played anyway: a request to play something should play
    something.
    """
    blocked = set(blocked)
    asked = version_kinds(query)
    wanted = tokens(query) - _FILLER
    fallback: Match | None = None
    passed: list[tuple[str, tuple[str, ...]]] = []
    for rank, track in enumerate(tracks[:CONSIDER]):
        info = _info(track)
        if info is None or _url(info) in blocked:
            continue
        reading = read_result(
            info, title=query, artist="", asked=asked, source=source, rank=rank,
        )
        match = Match(track, "query", score(reading), reading)
        if source == MUSIC:
            said = tokens(f"{_text(info, 'title')} {_text(info, 'author')}")
            if wanted and wanted <= said and not reading.blocking:
                return match
            continue
        if not reading.blocking and not reading.missing:
            return Match(track, "query", match.score, reading, tuple(passed))
        passed.append((_text(info, "title"), reading.blocking))
        if fallback is None:
            fallback = match
    return fallback


# ── the same song under its other name ───────────────────────────────────
# A song asked for in one script is often listed on YouTube Music in
# another: "봄날" is there as "Spring Day", "뉴진스 디토" as "Ditto" by
# NewJeans. The words do not match, so the music search seems to have
# missed. But video titles usually carry BOTH names — "BTS - 봄날 Spring
# Day (MV)" — which makes the video search a bridge: when a video that
# answers the request also spells out a music result's title, that music
# result is the same song, and it is the cleaner recording of the two.


def _bridgeable(info: dict, asked: frozenset[str], blocked: set[str]) -> bool:
    if info.get("isStream") or _url(info) in blocked:
        return False
    if not MIN_TRACK_S <= (info.get("length") or 0) // 1000 <= MAX_TRACK_S:
        return False
    title = _text(info, "title")
    return _weight(title) >= 4 and not (version_kinds(title) - asked) & HARD_KINDS


def bridge_candidate(
    title: str, artist: str, songs: Sequence, video: dict, *,
    blocked: Iterable[str] = (),
) -> Match | None:
    """The music result that is the same song as `video` (the video already
    matched to `title` by `artist`), or None. It must be by the artist, and
    the video's title must spell its title out."""
    blocked = set(blocked)
    asked = version_kinds(f"{title} {artist}")
    video_info = _info(video) or {}
    video_norm = norm(_text(video_info, "title"))
    artist_tokens = tokens(artist)
    for rank, song in enumerate(songs[:CONSIDER]):
        info = _info(song)
        if info is None or not _bridgeable(info, asked, blocked):
            continue
        if not artist_tokens & tokens(_text(info, "author")):
            continue
        if norm(_text(info, "title")) not in video_norm:
            continue
        reading = read_result(
            info, title=_text(info, "title"), artist=artist, asked=asked,
            source=MUSIC, rank=rank,
        )
        return Match(song, "title+artist", score(reading), reading)
    return None


def bridge_query(
    query: str, songs: Sequence, videos: Sequence, *,
    blocked: Iterable[str] = (), need: int = 2,
) -> Match | None:
    """The music result that the video results for the same request agree
    on, or None: at least `need` of the videos must spell out both its title
    and its performer."""
    blocked = set(blocked)
    asked = version_kinds(query)
    seen = []
    for video in videos[:CONSIDER]:
        info = _info(video)
        if info is not None:
            text = f"{_text(info, 'title')} {_text(info, 'author')}"
            seen.append((norm(_text(info, "title")), tokens(text)))
    for rank, song in enumerate(songs[:CONSIDER]):
        info = _info(song)
        if info is None or not _bridgeable(info, asked, blocked):
            continue
        title_norm = norm(_text(info, "title"))
        performer = tokens(_text(info, "author"))
        agreeing = sum(
            1 for video_norm, video_tokens in seen
            if title_norm in video_norm and performer & video_tokens
        )
        if performer and agreeing >= need:
            reading = read_result(
                info, title=query, artist="", asked=asked, source=MUSIC, rank=rank,
            )
            return Match(song, "query", score(reading), reading)
    return None


# ── a chart entry, as the song it lists ──────────────────────────────────
# A chart or a "new releases" playlist lists VIDEOS: "IVE 아이브 'Looks Can
# Kill' MV" on the channel "STARSHIP and IVE". The song is in there, but
# not as data. Searching YouTube Music for the entry's title and keeping the
# result that the entry itself spells out — title and performer both —
# yields the song as a clean record ("Looks Can Kill" by IVE) with the
# recording to play. An entry that names no music result this way (a
# translated title, a medley, a compilation) is left alone: nothing is
# guessed into the catalog.

_BRACKETED = re.compile(r"\s*[(\[（【][^)\]）】]*[)\]）】]")


def _core(title: str) -> str:
    """A song title without its bracketed asides — "(feat. …)", "[2026
    Remaster]" — which a video title words differently or not at all."""
    return _BRACKETED.sub("", title).strip() or title


def match_listing(video: object, songs: Sequence, *, blocked: Iterable[str] = ()) -> Match | None:
    """The music result that is the song the playlist entry `video` lists,
    or None. `songs` are the results of a music search for its title."""
    video_info = _info(video)
    if video_info is None:
        return None
    video_title = _text(video_info, "title")
    if version_kinds(video_title) & HARD_KINDS:
        return None                 # the entry is itself a cover, a live clip…
    blocked = set(blocked)
    video_norm = norm(video_title)
    video_words = set(_WORD.findall(video_title.lower()))
    video_tokens = tokens(f"{video_title} {_text(video_info, 'author')}")
    for rank, song in enumerate(songs[:CONSIDER]):
        info = _info(song)
        if info is None or info.get("isStream") or _url(info) in blocked:
            continue
        if not MIN_TRACK_S <= (info.get("length") or 0) // 1000 <= MAX_TRACK_S:
            continue
        song_title, performer = _text(info, "title"), _text(info, "author")
        if version_kinds(song_title) & HARD_KINDS:
            continue
        core = _core(song_title)
        if not norm(core) or norm(core) not in video_norm:
            continue
        # A short title ("BAD") is found inside many words; it has to stand
        # in the entry as a word of its own.
        if _weight(core) < 4 and not set(_WORD.findall(core.lower())) <= video_words:
            continue
        if not tokens(performer) & video_tokens:
            continue
        reading = read_result(
            info, title=song_title, artist=performer, asked=frozenset(),
            source=MUSIC, rank=rank,
        )
        return Match(song, "title+artist", score(reading), reading)
    return None
