"""Ask the catalog for songs that fit a request, and rank them.

A request such as "upbeat girl-group K-pop from the last two years, but not
BLACKPINK" has two kinds of content, and they are handled differently:

- HARD requirements — who, when, in which language. These are filters: a
  song from 2015 is not "from the last two years" by any amount of
  similarity. They are applied exactly, on the release date and performer
  the catalog holds.
- SOFT ones — the sound, the mood, the setting. These are a ranking: tag
  overlap with the request, plus how close the song is to the request's
  wording (their embeddings: one of the song's tags, one of the sentences on
  how it sounds, which count the same), nudged by what people said with the
  buttons and by what this server was served recently.

What comes out is a shortlist, best first — not the playlist. A model reads
the shortlist and makes the final choice (catalog/librarian.py), because
"does this song really fit" is a judgement, and a shortlist of 150 is cheap
to judge where a catalog of thousands is not.

Pure functions over rows from Catalog.search. No I/O.
"""

import datetime
import math
import operator
import random
from collections.abc import Sequence
from dataclasses import dataclass, field

from jacky.audio.match import _WORD

SHORTLIST = 150
# Below this similarity a description is not "about" the request at all.
SIMILARITY_FLOOR = 0.30
# How long a song stays less likely after a server was served it.
RECENT_DAYS = 21

W_GENRE, W_MOOD = 0.25, 0.25
W_PLAYS, W_FIT, W_RECENT, W_JITTER = 0.02, 0.10, 0.30, 0.03
W_TASTE = 0.03          # the most a server's own taste adds (catalog/taste.py)


@dataclass(frozen=True)
class PlaylistQuery:
    """A playlist request, as the catalog can be asked it. Produced from the
    user's words by api/catalog_models.RequestParser."""

    artists: tuple[str, ...] = ()            # any of these performers
    exclude_artists: tuple[str, ...] = ()
    date_from: str = ""                      # YYYY-MM-DD, inclusive; "" = open
    date_to: str = ""
    genres: tuple[str, ...] = ()
    moods: tuple[str, ...] = ()
    languages: tuple[str, ...] = ()
    vibe: str = ""                           # the sound asked for, in a phrase
    # The request turns on something a list of songs cannot know: today's
    # charts, what is trending. Then the web is asked, not the catalog.
    needs_web: bool = False
    # "female" or "male" when the request is for one of them ("girl groups").
    performer: str = ""
    criteria: tuple[str, ...] = field(default=())   # for people and the picker

    @property
    def years(self) -> tuple[int | None, int | None]:
        return (
            int(self.date_from[:4]) if self.date_from else None,
            int(self.date_to[:4]) if self.date_to else None,
        )

    @property
    def has_hard_filters(self) -> bool:
        return bool(self.artists or self.date_from or self.date_to or self.languages)

    def filters(self) -> dict:
        """What the request was read as — for the playlist's record."""
        return {
            "artists": list(self.artists), "excludeArtists": list(self.exclude_artists),
            "dateFrom": self.date_from, "dateTo": self.date_to,
            "genres": list(self.genres), "moods": list(self.moods),
            "languages": list(self.languages), "vibe": self.vibe,
            "performer": self.performer,
        }

    def text(self, topic: str = "") -> str:
        """The request as one line — what is embedded and compared with the
        songs' descriptions (catalog/enrich.card)."""
        parts = [self.vibe or topic]
        if self.genres:
            parts.append("Genres: " + ", ".join(self.genres))
        if self.moods:
            parts.append("Mood: " + ", ".join(self.moods))
        return ". ".join(p for p in parts if p)


def name_words(text: object) -> set[str]:
    """Every word of a performer's name — single letters and digits too,
    unlike match.tokens: here "V" and the "1" of "Artist 1" are the name."""
    return set(_WORD.findall(text.lower())) if isinstance(text, str) else set()


def _by(track_words: set[str], names: Sequence[set[str]]) -> bool:
    """Is the track by any of the named performers? A name matches when all
    of its words are among the artist's: "IU" finds "아이유 IU", "Red
    Velvet" does not find "Red"."""
    return any(words and words <= track_words for words in names)


def _in_dates(row: dict, query: PlaylistQuery) -> bool:
    if not (query.date_from or query.date_to):
        return True
    day, year = row.get("release_date"), row.get("year")
    if isinstance(day, str) and len(day) == 10:
        return (not query.date_from or day >= query.date_from) and (
            not query.date_to or day <= query.date_to
        )
    if not isinstance(year, int):
        return False                # no date at all: cannot be shown to fit
    # Only the year is known. It fits a span of whole years; for a span
    # that cuts through a year ("the last 90 days") it cannot be shown to.
    year_from, year_to = query.years
    if year_from is not None and (year < year_from or (
        year == year_from and query.date_from[5:] != "01-01"
    )):
        return False
    if year_to is not None and (year > year_to or (
        year == year_to and query.date_to[5:] != "12-31"
    )):
        return False
    return True


def cosine(left: Sequence[float], right: Sequence[float]) -> float:
    if not left or len(left) != len(right):
        return 0.0
    dot = sum(map(operator.mul, left, right))
    size = math.sqrt(sum(map(operator.mul, left, left)) * sum(map(operator.mul, right, right)))
    return dot / size if size else 0.0


def _cosine(left: Sequence[float], left_size: float, right: Sequence[float]) -> float:
    """`cosine`, with the request's own length worked out once, not per song."""
    if not left_size or len(left) != len(right):
        return 0.0
    right_size = math.sqrt(sum(map(operator.mul, right, right)))
    return sum(map(operator.mul, left, right)) / (left_size * right_size) \
        if right_size else 0.0


def _similarity(vector: Sequence[float], size: float, row: dict) -> float:
    """How close a song is to the request: the mean of its two embeddings'
    similarity, or that of the one it has."""
    both = [
        _cosine(vector, size, row[key])
        for key in ("embedding", "about_embedding") if row.get(key)
    ]
    return sum(both) / len(both) if both else 0.0


def rank(
    rows: Sequence[dict], query: PlaylistQuery, vector: Sequence[float] = (),
    *, now: float, rng: random.Random | None = None, limit: int = SHORTLIST,
) -> list[dict]:
    """The rows that meet the request's hard requirements, best first, at
    most `limit` of them. Each is a copy of its row with `score`, and
    `relevant`: whether anything beyond the hard filters ties it to the
    request (a shared tag, or a description close to the request's wording).
    """
    rng = rng or random.Random()
    vector = list(vector)
    size = math.sqrt(sum(map(operator.mul, vector, vector)))
    want_genres, want_moods = set(query.genres), set(query.moods)
    languages = set(query.languages)
    wanted = [name_words(name) for name in query.artists]
    unwanted = [name_words(name) for name in query.exclude_artists]
    out: list[dict] = []
    for row in rows:
        if wanted or unwanted:
            words = name_words(row.get("artist"))
            if wanted and not _by(words, wanted):
                continue
            if _by(words, unwanted):
                continue
        # A language is only held against a song whose language is known.
        if languages and row.get("language") and row["language"] not in languages:
            continue
        if not _in_dates(row, query):
            continue
        fit = row.get("fit") or 0
        if fit < 0:
            continue                # voted out of this request by its listeners
        genre = len(want_genres & set(row.get("genres") or ())) / len(want_genres) \
            if want_genres else 0.0
        mood = len(want_moods & set(row.get("moods") or ())) / len(want_moods) \
            if want_moods else 0.0
        similarity = _similarity(vector, size, row)
        score = similarity + W_GENRE * genre + W_MOOD * mood
        score += W_PLAYS * math.log1p(row.get("plays") or 0)
        score += W_FIT * min(fit, 3)
        score += W_TASTE * (row.get("taste") or 0)
        served_at = row.get("served_at")
        if served_at:
            age_days = (now - served_at) / 86400
            if age_days < RECENT_DAYS:
                score -= W_RECENT * (1 - age_days / RECENT_DAYS)
        score += W_JITTER * rng.random()
        item = {k: v for k, v in row.items() if not k.endswith("embedding")}
        item["score"] = score
        item["relevant"] = bool(genre or mood or similarity >= SIMILARITY_FLOOR)
        out.append(item)
    out.sort(key=lambda item: item["score"], reverse=True)
    return out[:limit]


def parse_day(value: object) -> str:
    """A YYYY-MM-DD string if `value` is a real date in a sane range, else ""."""
    if not isinstance(value, str):
        return ""
    try:
        day = datetime.date.fromisoformat(value.strip()[:10])
    except ValueError:
        return ""
    return day.isoformat() if 1900 <= day.year <= 2100 else ""
