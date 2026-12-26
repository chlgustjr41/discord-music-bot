"""Songs a server might like, and when one may be suggested again.

Two questions, answered apart and multiplied:

- WOULD THEY LIKE IT (`strengths`). Each song the server plays speaks for the
  songs close to it, louder the closer they are and the more often it was
  played. A song is judged by the few that are closest to it, not by all of
  them: a server that plays both metal and lullabies likes two things, and
  nothing halfway between.
- IS IT RESTED (`rested`). A song that was just suggested, played or skipped
  rests, for a time that depends on which. In the first half of it the song
  is not suggested at all; in the second half its chances climb back to what
  they were, so that songs return one by one and not all on the same day.

`choose` puts a list together from both, and sees to its variety.

Pure: numbers in, numbers out. What happened to which song, and when, comes
from the catalog (`Catalog.memory`); state/suggestions.py puts it together.
"""

from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field

import numpy as np

from jacky.catalog.songmap import _similarities, _units

# How many of the songs played speak for a song: the closest ones.
CLOSE_TO = 5
# Any two songs are between 0.3 and 0.8 alike, and most about 0.45. To this
# power, near and far are told apart; as they are, all songs score the same.
CONTRAST = 4

LIST = 14                   # songs on a list
FEW = 6                     # with fewer left than this, more are added
# Variety is looked for among this many of the best, so that it never brings
# in a song that does not fit.
POOL = 60
PER_AREA = 3                # of one area of the map
PER_ARTIST = 2
HEARD = 4                   # played here before, and back after their rest
# Only the better half of the catalog is ever suggested: when all of that is
# resting the list is shorter, not worse.
WORST = 0.5

DAY_S = 86_400.0
REST_PLAYED = 30 * DAY_S
REST_SKIPPED = 90 * DAY_S       # skipped within its first EARLY_S seconds
REST_SUGGESTED = 7 * DAY_S      # doubled each time nobody took it, up to
REST_LONGEST = 90 * DAY_S
EARLY_S = 30


@dataclass(frozen=True)
class Strength:
    id: int
    artist: str
    score: float
    because: int            # the song played that speaks loudest for it


@dataclass(frozen=True)
class Memory:
    """When what happened to a server's songs last: song id -> time."""
    played: Mapping[int, float] = field(default_factory=dict)
    skipped: Mapping[int, float] = field(default_factory=dict)      # early, the last time it played
    served: Mapping[int, float] = field(default_factory=dict)       # by an AI playlist
    # Suggested, and how many times running without anybody taking it.
    suggested: Mapping[int, tuple[float, int]] = field(default_factory=dict)


@dataclass(frozen=True)
class Suggestion:
    id: int
    because: int
    heard: float            # when it was last played here; 0 = never
    times: int              # suggested this many times running, this one included


def strengths(songs: Sequence[dict], played: Sequence[dict]) -> list[Strength]:
    """How strongly what the server plays speaks for each of `songs` ({id,
    artist, embedding, about_embedding}). `played` are its songs: {id, plays,
    embedding, about_embedding}. A song nothing speaks for is left out."""
    size = max((len(p["embedding"]) for p in played), default=0)
    played = [p for p in played if len(p["embedding"]) == size > 0]
    if not songs or not played:
        return []
    both = [*played, *songs]
    tags = _units([song["embedding"] for song in both], size)
    told = _units([song["about_embedding"] for song in both], size)
    count = len(played)
    sims, _ = _similarities(
        tags, told, told.any(axis=1), np.arange(count, len(both)), np.arange(count),
    )
    # A song is no reason to suggest itself.
    ids = np.array([p["id"] for p in played])
    sims[np.array([song["id"] for song in songs])[:, None] == ids[None, :]] = 0
    closest = np.argsort(-sims, axis=1, kind="stable")[:, :CLOSE_TO]
    plays = np.log1p(np.array([p["plays"] for p in played], dtype=np.float32))
    voices = np.maximum(np.take_along_axis(sims, closest, axis=1), 0) ** CONTRAST * plays[closest]
    loudest = np.take_along_axis(closest, voices.argmax(axis=1)[:, None], axis=1)[:, 0]
    return [
        Strength(song["id"], song.get("artist") or "", float(score), int(ids[at]))
        for song, score, at in zip(songs, voices.sum(axis=1), loudest, strict=True) if score > 0
    ]


def rested(song: int, memory: Memory, now: float) -> float:
    """0 while the song is not to be suggested, up to 1 when nothing speaks
    against it any more."""
    played = memory.played.get(song, 0.0)
    rests = [
        (played, REST_PLAYED),
        (memory.skipped.get(song, 0.0), REST_SKIPPED),
        (memory.served.get(song, 0.0), REST_SUGGESTED),
    ]
    at, times = memory.suggested.get(song, (0.0, 0))
    # Taken since: the suggestion was a good one, and playing it says the rest.
    if at > played:
        rests.append((at, min(REST_SUGGESTED * 2 ** min(times - 1, 10), REST_LONGEST)))
    return min(
        min(1.0, max(0.0, 2 * (now - at) / rest - 1)) if at else 1.0 for at, rest in rests
    )


def _times(song: int, memory: Memory) -> int:
    at, times = memory.suggested.get(song, (0.0, 0))
    return times + 1 if at > memory.played.get(song, 0.0) else 1


def choose(
    songs: Sequence[Strength], memory: Memory, now: float, *, want: int = LIST,
    have: Collection[int] = (), waiting: Collection[int] = (),
    areas: Mapping[int, int] | None = None,
) -> list[Suggestion]:
    """Up to `want` songs to suggest, best first. `have` are on the list
    already and count towards its variety; `waiting` are in the queue.
    `areas`: song -> its area of the map, for the songs that have one."""
    areas = areas or {}
    best = sorted(songs, key=lambda s: (-s.score, s.id))
    fitting = best[:max(POOL, int(len(best) * WORST))]
    ready = [
        (s.score * rested(s.id, memory, now), s) for s in fitting
        if s.id not in have and s.id not in waiting
    ]
    ready = sorted((r for r in ready if r[0] > 0), key=lambda r: (-r[0], r[1].id))

    count: Counter = Counter()

    def of(song: Strength, area: bool = True) -> list[tuple[tuple, int]]:
        """The limits the song counts towards."""
        out = [(("artist", song.artist.casefold()), PER_ARTIST)] if song.artist else []
        if song.id in memory.played:
            out.append((("heard",), HEARD))
        if area and song.id in areas:
            out.append((("area", areas[song.id]), PER_AREA))
        return out

    for song in songs:
        if song.id in have:
            count.update(kind for kind, _ in of(song))
    picked: list[tuple[float, Strength]] = []

    def take(rows: Sequence[tuple[float, Strength]], area: bool) -> None:
        for row in rows:
            if len(picked) >= want:
                return
            if row in picked or any(count[kind] >= most for kind, most in of(row[1], area)):
                continue
            count.update(kind for kind, _ in of(row[1]))
            picked.append(row)

    # From several areas if the best songs are; if they are all of one kind,
    # that is this server's taste.
    take(ready[:POOL], area=True)
    take(ready, area=False)
    return [
        Suggestion(s.id, s.because, memory.played.get(s.id, 0.0), _times(s.id, memory))
        for _, s in sorted(picked, key=lambda r: (-r[0], r[1].id))
    ]
