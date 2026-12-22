"""Does a song meet the request? Checked in code, one candidate at a time.

A model reads the request and a model suggests the songs, and either can be
wrong about it: "K-pop idols released in the last six months" was once built
from a list chosen with "no release-year restriction". Whatever CAN be
checked without a model's judgement is checked here, while the playlist is
being filled, so that a song that fails is replaced by the next candidate
instead of being delivered:

  when        released inside the period asked for, and already released
  who         by an artist asked for; never by one asked to be left out
  performer   not by a man when women were asked for, or the reverse
  language    not known to be in another language than the one asked for
  repeats     the same song twice; more than two songs by one artist (that
              one only while there is something else to choose)

Genre and mood are not here. No source states them reliably enough to throw
a song out over, so they stay with the model that chose the songs, and the
playlist's record says so.

WHAT IS NOT KNOWN. A date that cannot be established fails a request about
dates: the point of asking for "the last six months" is lost if anything
undated may pass. An unknown language or performer passes: those are asked
of songs by the search itself, and a gap there is common and harmless.

A CHECK MUST NOT BE ABLE TO EMPTY A PLAYLIST BY BEING WRONG. A name that
speech-to-text misheard ("Aileet") matches no song by the group that was
meant (ILLIT). So the artist check only stands while at least half of what
was found passes it; otherwise the name is the likelier mistake.

Pure: no I/O, no clock. The builder (ai_playlist.py) brings the facts.
"""

import calendar
import dataclasses
import datetime
import hashlib
import re
from collections import Counter
from collections.abc import Sequence
from typing import Any

from jacky.audio.match import norm
from jacky.catalog.retrieve import PlaylistQuery, name_words

# Songs by one artist before others are preferred.
PER_ARTIST = 2
# The artist check stands only while this share of the candidates passes it.
ARTIST_TRUST = 0.5
# A period is filled evenly from this many parts of it.
SPREAD_PARTS = 6
# Store dates and "today" are each in some time zone or other.
_SLACK = datetime.timedelta(days=1)

_LANGUAGE = {
    "en": "English", "ko": "Korean", "ja": "Japanese", "zh": "Chinese",
    "es": "Spanish", "fr": "French", "de": "German", "pt": "Portuguese",
    "it": "Italian",
}
# Genres that name a scene, not a language: K-pop sung in English is K-pop.
_SCENES = {"k-pop", "j-pop", "c-pop"}

Span = tuple[datetime.date, datetime.date]


# ── dates ────────────────────────────────────────────────────────────────


def _day(value: str) -> datetime.date | None:
    try:
        return datetime.date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def released_span(value: object) -> Span | None:
    """The days a release date may mean: one for "2026-07-03", a month for
    "2026-07", a year for "2026" or 2026. None for anything else."""
    match = re.fullmatch(r"(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?", str(value or "").strip())
    if not match or not 1900 <= int(match[1]) <= 2100:
        return None
    year, month, day = int(match[1]), match[2], match[3]
    try:
        if day:
            only = datetime.date(year, int(month), int(day))
            return only, only
        if month:
            last = calendar.monthrange(year, int(month))[1]
            return datetime.date(year, int(month), 1), datetime.date(year, int(month), last)
    except (ValueError, calendar.IllegalMonthError):
        return None
    return datetime.date(year, 1, 1), datetime.date(year, 12, 31)


def _back(today: datetime.date, count: int, unit: str) -> datetime.date | None:
    try:
        if unit == "day":
            return today - datetime.timedelta(days=count)
        if unit == "week":
            return today - datetime.timedelta(weeks=count)
        months = today.year * 12 + today.month - 1 - (count * 12 if unit == "year" else count)
        year, month = divmod(months, 12)
        return datetime.date(
            year, month + 1, min(today.day, calendar.monthrange(year, month + 1)[1])
        )
    except (ValueError, OverflowError, calendar.IllegalMonthError):
        return None


_NUMBER = {word: n for n, word in enumerate((
    "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve",
), 1)}
_SPOKEN = re.compile(
    r"\b(?:last|past|previous)\s+(\d{1,3}|" + "|".join(_NUMBER)
    + r")\s+(day|week|month|year)s?\b", re.IGNORECASE,
)
_SPOKEN_KO = re.compile(r"(?:최근|지난)\s*(\d{1,3})\s*(일|주|개월|달|년)")
_UNIT_KO = {"일": "day", "주": "week", "개월": "month", "달": "month", "년": "year"}
# "not from the last two years", "older than …": the words name a period,
# but not the one asked for. Left to the model that reads the request.
_TURNED = re.compile(
    r"\b(?:not|except|excluding|before|older|other than|without|no)\b|말고|제외|이전", re.IGNORECASE,
)
_TIME_WORDS = re.compile(
    r"\b(?:(?:19|20)\d{2}s?|recent(?:ly)?|latest|newest|newly|nowadays|current(?:ly)?|"
    r"trending|charts?|this (?:year|month|week)|"
    r"(?:last|past) (?:\w+ )?(?:days?|weeks?|months?|years?))\b"
    r"|최근|최신|신곡|요즘|올해|작년|차트|最近|最新|新曲|今年|去年", re.IGNORECASE,
)


# "Recent" with no number to it. How far back that is, is decided here: asked
# in December 2026, the model once answered September 2023.
RECENT_DAYS = 90
_RECENT = re.compile(
    r"\b(?:recent(?:ly)?|latest|newest|newly|new releases?|brand new)\b"
    r"|최근|최신|신곡|最近|最新|新曲", re.IGNORECASE,
)
_YEAR = re.compile(r"(?<!\d)(?:19|20)\d{2}(?!\d)")


def vaguely_recent(prompt: str) -> bool:
    """Do the words ask for recent songs without saying how recent?"""
    return bool(_RECENT.search(prompt)) and not (
        _SPOKEN.search(prompt) or _SPOKEN_KO.search(prompt)
        or _YEAR.search(prompt) or _TURNED.search(prompt)
    )


# What has to be said for a request to be for women, or for men. "Idols" is
# neither, though a model has read it as women.
_SAID_PERFORMER = {
    "female": re.compile(
        r"\b(?:girls?|females?|wom[ae]n|lad(?:y|ies)|sisters?|divas?)\b"
        r"|걸\s?그룹|여자|여성|여돌|女", re.IGNORECASE),
    "male": re.compile(
        r"\b(?:boys?|males?|m[ae]n|guys?|brothers?)\b"
        r"|보이\s?그룹|남자|남성|남돌|男", re.IGNORECASE),
}
_SAID_SCENE = re.compile(r"\b[kjc][\s-]?pop\b|케이팝|제이팝|아이돌", re.IGNORECASE)
_SAID_LANGUAGE = re.compile(
    r"\b(?:korean|japanese|chinese|mandarin|english|spanish|french|german|"
    r"portuguese|italian)\b|한국|일본|중국|영어|팝송|韓国|日本|中国", re.IGNORECASE)


def grounded(query: PlaylistQuery, said: str) -> PlaylistQuery:
    """The model's reading, less what the user's words do not bear out.

    Everything in it can get a song refused, so a condition nobody stated is
    as harmful as a lost one: "K-pop idols" read as women only would drop
    every boy group."""
    changes: dict[str, Any] = {}
    asked = _SAID_PERFORMER.get(query.performer)
    other = _SAID_PERFORMER["male" if query.performer == "female" else "female"]
    if asked and (not asked.search(said) or other.search(said)):
        changes["performer"] = ""       # not said, or both were
    if _SAID_LANGUAGE.search(said) and not _SAID_SCENE.search(said):
        # "Korean ballads" names a language; the scene was the model's idea.
        changes["genres"] = tuple(g for g in query.genres if g not in _SCENES)
    if vaguely_recent(said) and query.artists:
        # "The latest by IU" is whatever she released last, however long ago.
        changes["date_from"] = changes["date_to"] = ""
    return dataclasses.replace(query, **changes) if changes else query


def spoken_window(prompt: str, today: str) -> tuple[str, str] | None:
    """(from, to) for a period said outright as "the last N months", or left
    at "recent", worked out by the calendar rather than by a model. None when
    none was said, or when it was said in order to be avoided."""
    now = _day(today)
    if now is None or _TURNED.search(prompt):
        return None
    if match := _SPOKEN.search(prompt):
        count = _NUMBER.get(match[1].lower()) or int(match[1])
        start = _back(now, count, match[2].lower())
    elif match := _SPOKEN_KO.search(prompt):
        start = _back(now, int(match[1]), _UNIT_KO[match[2]])
    elif vaguely_recent(prompt):
        start = now - datetime.timedelta(days=RECENT_DAYS)
    else:
        return None
    return (start.isoformat(), today) if start and start < now else None


def mentions_time(prompt: str) -> bool:
    """Do the user's words say anything about when? Used only to be careful:
    such a request is never answered from an earlier one's songs, even when
    no period could be read from it."""
    return bool(_TIME_WORDS.search(prompt))


# ── keys ─────────────────────────────────────────────────────────────────


def conditions_key(query: PlaylistQuery, today: str) -> str:
    """A short fixed text for the request's hard conditions, "" when it has
    none. A period that ends today is keyed by its length, so "the last six
    months" is the same request tomorrow."""
    start, end = _day(query.date_from), _day(query.date_to)
    now = _day(today)
    when = f"{query.date_from}:{query.date_to}"
    if start and now and end and abs((end - now).days) <= 1:
        when = f"last{(end - start).days // 7}w"
    parts = [
        ",".join(sorted(norm(a) for a in query.artists)),
        ",".join(sorted(norm(a) for a in query.exclude_artists)),
        "" if when == ":" else when, query.performer,
        ",".join(sorted(languages_asked(query))),
    ]
    return digest("|".join(parts)) if any(parts) else ""


def digest(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:12]


def languages_asked(query: PlaylistQuery) -> tuple[str, ...]:
    """The languages a song can be refused over. "K-pop" is read as Korean
    too, which helps a search but is no reason to refuse a K-pop song sung
    in English."""
    return () if _SCENES & set(query.genres) else query.languages


# ── the checks ───────────────────────────────────────────────────────────


def _same_artist(entry: dict) -> str:
    return norm(entry.get("artist") or "") or norm(entry.get("title") or "")


def _song(title: str) -> str:
    """A title without its bracketed parts: "Magnetic (Original Version)"
    is "Magnetic"."""
    return norm(re.sub(r"[(\[<（【].*?[)\]>）】]", " ", title)) or norm(title)


class Guard:
    """One build's checks, and the count of what they turned away. Carried
    through every draw of the build, so a song from the catalog and the same
    song from the web are seen to be one."""

    def __init__(
        self, query: PlaylistQuery | None = None, *, today: str = "",
        per_artist: int = PER_ARTIST,
    ) -> None:
        self.query = query or PlaylistQuery()
        self.today = _day(today)
        start, end = _day(self.query.date_from), _day(self.query.date_to)
        if start and self.today and start > self.today:
            start = end = None          # a period that has not begun is a misreading
        self.start, self.end = start, end
        self.languages = languages_asked(self.query)
        self.wanted = [name_words(a) for a in self.query.artists]
        self.unwanted = [name_words(a) for a in self.query.exclude_artists]
        # Several songs by one artist are the point when it was asked for.
        self.per_artist = 0 if self.wanted else per_artist
        self.trusts_artists = bool(self.wanted)
        self.rejected: Counter[str] = Counter()
        self.passed = 0
        self.confirmed = 0              # dates a music store confirmed
        self._by_artist: Counter[str] = Counter()
        self._songs: dict[str, list[set[str]]] = {}

    @property
    def dated(self) -> bool:
        return self.start is not None or self.end is not None

    def window(self) -> str:
        if self.start and self.end:
            return f"{self.start} to {self.end}"
        return f"since {self.start}" if self.start else f"up to {self.end}"

    def rules(self) -> list[str]:
        """What is checked, as sentences — for the search, which is told to
        hold to them, and for the playlist's record."""
        out = []
        if self.dated:
            verb = "Released from" if self.start and self.end else "Released"
            out.append(f"{verb} {self.window()}")
        if self.wanted and self.trusts_artists:
            out.append("By: " + ", ".join(self.query.artists))
        if self.unwanted:
            out.append("Not by: " + ", ".join(self.query.exclude_artists))
        if self.query.performer:
            out.append(f"By {self.query.performer} artists")
        if self.languages:
            out.append("Language: " + ", ".join(_LANGUAGE.get(c, c) for c in self.languages))
        return out

    # ── before a draw ────────────────────────────────────────────────────

    def _is_wanted(self, entry: dict) -> bool:
        words = name_words(entry.get("artist"))
        return any(w and w <= words for w in self.wanted)

    def survey(self, entries: Sequence[dict]) -> None:
        """Decide whether the artists' names can be held against these."""
        if self.wanted and entries:
            share = sum(map(self._is_wanted, entries)) / len(entries)
            self.trusts_artists = share >= ARTIST_TRUST

    def spread(self, entries: Sequence[dict], facts: Any) -> list[dict]:
        """The entries in an order that takes from every part of the period
        in turn, rather than all from its newest week. Order within a part is
        kept; undated entries come last. `facts(entry)` is what is known of
        one."""
        if self.start is None:
            return list(entries)
        end = self.end or self.today or self.start
        days = max(1, (end - self.start).days + 1)
        parts: list[list[dict]] = [[] for _ in range(SPREAD_PARTS)]
        undated = []
        for entry in entries:
            span = self._spans(entry, facts(entry))
            if not span:
                undated.append(entry)
                continue
            at = (span[-1][1] - self.start).days * SPREAD_PARTS // days
            parts[min(max(at, 0), SPREAD_PARTS - 1)].append(entry)
        out: list[dict] = []
        parts.reverse()                 # newest part first, within each turn
        for turn in range(max(map(len, parts))):
            out.extend(part[turn] for part in parts if turn < len(part))
        return out + undated

    # ── one candidate ────────────────────────────────────────────────────

    def _spans(self, entry: dict, facts: dict) -> list[Span]:
        """The release dates known for a song: the search's, then a store's.
        A bare year in the catalog may be a model's recollection, so it only
        counts when there is nothing better."""
        said = released_span(entry.get("released"))
        store = released_span(facts.get("release_date"))
        found = [s for s in (said, store) if s]
        if not found and (year := released_span(facts.get("year"))):
            found = [year]
        return found

    def _date_problem(self, entry: dict, facts: dict) -> tuple[str, str] | None:
        spans = self._spans(entry, facts)
        if self.today and any(s[0] > self.today + _SLACK for s in spans):
            return "unreleased", f"due {max(s[0] for s in spans)}"
        if not self.dated:
            return None
        low = self.start or datetime.date.min
        high = self.end or datetime.date.max
        # Every known date must agree. Two that do not are a reissue or a
        # mistake, and there is no telling which: the song is passed over.
        for first, last in spans:
            if last < low or first > high:
                return "date", (
                    f"released {first}" if first == last else f"released {first.year}"
                )
        if any(first >= low and last <= high for first, last in spans):
            return None
        return "no-date", "its release date could not be established"

    def problem(self, entry: dict, facts: dict | None = None) -> tuple[str, str] | None:
        """(why, in a few words) this song may not be in the playlist, or
        None. Counts nothing: see `reject` and `accept`."""
        facts = facts or {}
        words = name_words(entry.get("artist"))
        if any(w and w <= words for w in self.unwanted):
            return "excluded", "by an artist you asked to leave out"
        if self.trusts_artists and not self._is_wanted(entry):
            return "artist", "not by an artist you asked for"
        if found := self._date_problem(entry, facts):
            return found
        performer = entry.get("performer")
        if self.query.performer and performer in ("female", "male") \
                and performer != self.query.performer:
            return "performer", f"by {performer} artists"
        language = entry.get("language") or facts.get("language")
        if self.languages and language and language not in self.languages:
            return "language", f"in {_LANGUAGE.get(language, language)}"
        if self._repeats(entry):
            return "duplicate", "the same song is already in the playlist"
        return None

    def _repeats(self, entry: dict) -> bool:
        words = name_words(entry.get("artist"))
        return any(
            words & other or not words
            for other in self._songs.get(_song(entry.get("title") or ""), ())
        )

    def crowded(self, entry: dict) -> bool:
        """Does the playlist already have its share of this artist?"""
        return bool(self.per_artist) and (
            self._by_artist[_same_artist(entry)] >= self.per_artist
        )

    def reject(self, why: str) -> None:
        # A repeat is housekeeping, not a song that failed the request.
        if why != "duplicate":
            self.rejected[why] += 1

    def accept(self, entry: dict, facts: dict | None = None) -> None:
        self.passed += 1
        if self.dated and (facts or {}).get("release_date"):
            self.confirmed += 1
        self._by_artist[_same_artist(entry)] += 1
        self._songs.setdefault(_song(entry.get("title") or ""), []).append(
            name_words(entry.get("artist"))
        )

    # ── the outcome ──────────────────────────────────────────────────────

    def why_short(self, no_match: int = 0) -> str:
        """Why there were not enough songs, as one sentence. Built from
        counts and dates only — never from what was said, because it is
        posted to a channel."""
        gone = self.rejected
        said = [
            (gone["date"], f"released outside the period asked for ({self.window()})"
             if self.dated else ""),
            (gone["no-date"], "without a release date that could be confirmed"),
            (gone["unreleased"], "not out yet"),
            (gone["artist"], "by other artists"),
            (gone["excluded"], "by artists asked to be left out"),
            (gone["performer"], f"not by {self.query.performer} artists"),
            (gone["language"], "in another language"),
            (no_match, "without a matching video on YouTube"),
        ]
        parts = [f"{n} {text}" for n, text in said if n and text]
        if not parts:
            return "No more songs that fit were found."
        return "Left out: " + ", ".join(parts) + "."
