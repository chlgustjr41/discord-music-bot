"""The catalog as a map: similar songs close together.

A song's embeddings are points in a space of hundreds of dimensions. This
puts the songs on a flat map instead, so that people can look at it: every
song gets a place, its closest songs, and a region with a name.

- CLOSEST SONGS are exact. They come from the full embeddings, with the same
  similarity the search ranks by (retrieve._similarity): the mean of what
  the tags' embeddings and the sentences' say, or the tags' alone.
- PLACES are an approximation (t-SNE): nothing flat can keep every distance.
  It keeps neighbours together; how far apart two regions lie says little.
- REGIONS are groups of places, named by the tags that set them apart.

The same songs always give the same map: nothing here is random.

Costs seconds of CPU for thousands of songs, so it runs in a thread and only
when embeddings changed (state/catalog_map.py). Pure: numpy, no I/O.
"""

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

SIZE = 1000                 # places are whole numbers, 0 to SIZE
NEIGHBOURS = 6              # closest songs kept per song
MIN_SONGS = 12              # below this there is nothing to see
# t-SNE compares every song with every other in each step. Past this many,
# only an even sample is laid out, and the rest go beside their closest ones.
LANDMARKS = 800
STEPS = 350
MAX_REGIONS = 10
_CHUNK = 128                # songs compared with all others at a time: memory
_TINY = 1e-12


@dataclass(frozen=True)
class SongMap:
    places: list[tuple[int, int]]
    # Per song: (position of the other song, similarity, whether how they
    # SOUND is what they share, more than nearly all pairs of songs do).
    closest: list[list[tuple[int, float, bool]]]
    region_of: list[int]
    regions: list[dict]     # {"name", "x", "y", "songs"}


def _units(vectors: Sequence[Sequence[float]], size: int) -> np.ndarray:
    """The vectors as rows of length 1; a missing one is a row of zeros."""
    out = np.zeros((len(vectors), size), dtype=np.float32)
    for i, vector in enumerate(vectors):
        if len(vector) == size:
            out[i] = vector
    lengths = np.linalg.norm(out, axis=1, keepdims=True)
    out /= np.maximum(lengths, _TINY)
    return out


def _similarities(tags: np.ndarray, told: np.ndarray, has: np.ndarray,
                  rows: np.ndarray, columns: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(similarity, that of the sentences alone) of `rows` to `columns`."""
    by_tags = tags[rows] @ tags[columns].T
    by_sound = told[rows] @ told[columns].T
    both = np.outer(has[rows], has[columns])
    return np.where(both, (by_tags + by_sound) / 2, by_tags), np.where(both, by_sound, -1.0)


def _nearest(tags, told, has, columns: np.ndarray, k: int) -> tuple[np.ndarray, ...]:
    """For every song, its `k` closest among `columns` (itself excluded),
    closest first: (their numbers, similarities, sentence similarities)."""
    n = len(tags)
    who = np.empty((n, k), dtype=np.int64)
    near = np.empty((n, k), dtype=np.float32)
    sound = np.empty((n, k), dtype=np.float32)
    for start in range(0, n, _CHUNK):
        rows = np.arange(start, min(n, start + _CHUNK))
        sims, by_sound = _similarities(tags, told, has, rows, columns)
        sims[rows[:, None] == columns[None, :]] = -np.inf
        # Stable, so that ties fall the same way every time.
        best = np.argsort(-sims, axis=1, kind="stable")[:, :k]
        who[rows] = columns[best]
        near[rows] = np.take_along_axis(sims, best, axis=1)
        sound[rows] = np.take_along_axis(by_sound, best, axis=1)
    return who, near, sound


def _affinities(distances: np.ndarray, perplexity: float) -> np.ndarray:
    """t-SNE's P: how much each song counts each other as a neighbour, with
    each song's reach set so that it has about `perplexity` of them."""
    n = len(distances)
    others = distances.copy()
    np.fill_diagonal(others, np.inf)
    others -= others.min(axis=1, keepdims=True)
    low, high = np.zeros(n), np.full(n, np.inf)
    beta, target = np.ones(n), np.log(perplexity)
    finite = np.where(np.isinf(others), 0.0, others)
    for _ in range(40):
        p = np.exp(-others * beta[:, None])
        total = p.sum(axis=1)
        entropy = np.log(total) + beta * (finite * p).sum(axis=1) / total
        wide = entropy > target
        low, high = np.where(wide, beta, low), np.where(wide, high, beta)
        beta = np.where(np.isinf(high), beta * 2, (low + high) / 2)
    p = np.exp(-others * beta[:, None])
    p /= p.sum(axis=1, keepdims=True)
    p = (p + p.T) / (2 * n)
    return np.maximum(p, _TINY).astype(np.float32)


def _tsne(similarity: np.ndarray, start: np.ndarray) -> np.ndarray:
    n = len(similarity)
    p = _affinities(np.maximum(2 - 2 * similarity, 0).astype(np.float64),
                    min(25.0, max(2.0, (n - 1) / 4)))
    y = (start / max(float(start.std()), _TINY) * 1e-2).astype(np.float32)
    move, gain = np.zeros_like(y), np.ones_like(y)
    rate = max(n / 12, 20.0)
    for step in range(STEPS):
        early = step < STEPS // 4
        squares = (y * y).sum(axis=1)
        q = 1 / (1 + np.maximum(squares[:, None] + squares[None, :] - 2 * y @ y.T, 0))
        np.fill_diagonal(q, 0)
        pull = (p * (12 if early else 1) - q / q.sum()) * q
        slope = 4 * (pull.sum(axis=1)[:, None] * y - pull @ y)
        gain = np.clip(np.where(slope * move < 0, gain + 0.2, gain * 0.8), 0.01, None)
        move = (0.5 if early else 0.8) * move - rate * gain * slope
        y = y + move
        y -= y.mean(axis=0)
    return y


def _main_axes(points: np.ndarray) -> np.ndarray:
    """The two directions the songs differ most in: where t-SNE starts, so
    that adding a few songs does not turn the whole map around."""
    centred = points - points.mean(axis=0)
    # From how the songs relate, not how the dimensions do: the same axes, but
    # there are at most LANDMARKS songs and 3,072 dimensions. The other way
    # takes most of a minute and more memory than the bot's container has.
    _, mix = np.linalg.eigh(centred @ centred.T)
    axes = centred.T @ mix[:, -2:][:, ::-1]
    axes /= np.maximum(np.linalg.norm(axes, axis=0), _TINY)
    # An axis has no sign of its own: fix one.
    axes = axes * np.where(axes[np.abs(axes).argmax(axis=0), [0, 1]] < 0, -1, 1)
    return centred @ axes


def _fit(y: np.ndarray) -> np.ndarray:
    """Onto the map, filling it both ways. The outermost songs of either end
    are left out of the measure: one stray must not squeeze the others."""
    low, high = np.percentile(y, [1, 99], axis=0)
    scale = np.maximum(high - low, _TINY)
    y = (y - (low + high) / 2) / scale * 0.92 + 0.5
    return np.clip(np.rint(y * SIZE), 0, SIZE).astype(int)


def _groups(places: np.ndarray, k: int) -> np.ndarray:
    """k-means on the places, from starting points far from each other."""
    points = places.astype(np.float64)
    centres = [points[((points - points.mean(axis=0)) ** 2).sum(axis=1).argmin()]]
    while len(centres) < k:
        gaps = np.min([((points - c) ** 2).sum(axis=1) for c in centres], axis=0)
        centres.append(points[gaps.argmax()])
    centres = np.array(centres)
    group = np.zeros(len(points), dtype=int)
    for _ in range(30):
        group = ((points[:, None] - centres[None]) ** 2).sum(axis=2).argmin(axis=1)
        moved = np.array([
            points[group == g].mean(axis=0) if (group == g).any() else centres[g]
            for g in range(k)
        ])
        if np.allclose(moved, centres):
            break
        centres = moved
    return group


def _name(songs: list[dict], everywhere: dict[str, Counter], total: int, taken: set[str]) -> str:
    """The genre and the mood that set these songs apart from the rest:
    common here, and more common than elsewhere."""
    def best(kind: str) -> list[str]:
        here = Counter(tag for song in songs for tag in song[kind])
        rated = {
            tag: (count / len(songs)) * (count / len(songs)) / (everywhere[kind][tag] / total)
            for tag, count in here.items() if count >= max(2, len(songs) * 0.25)
        }
        return sorted(rated, key=lambda tag: (-rated[tag], tag))[:3]

    genres, moods = best("genres"), best("moods")
    names = [f"{g} · {m}" for g in genres for m in moods] or genres or moods
    # Two regions of the same name would tell nobody anything.
    return next((name for name in names if name not in taken), names[0] if names else "")


def build(songs: Sequence[dict]) -> SongMap | None:
    """The map of `songs`: {embedding, about_embedding, genres, moods}, each
    with an embedding. None when there are too few of them."""
    n = len(songs)
    if n < MIN_SONGS:
        return None
    size = Counter(len(song["embedding"]) for song in songs).most_common(1)[0][0]
    tags = _units([song["embedding"] for song in songs], size)
    told = _units([song["about_embedding"] for song in songs], size)
    has = told.any(axis=1)

    everyone = np.arange(n)
    who, near, sound = _nearest(tags, told, has, everyone, min(NEIGHBOURS, n - 1))
    sample = np.unique(np.linspace(0, n - 1, min(n, LANDMARKS)).astype(int))
    between, by_sound = _similarities(tags, told, has, sample, sample)
    usual = by_sound[np.triu_indices(len(sample), 1)]
    usual = usual[usual > -1]
    alike = float(np.percentile(usual, 97)) if len(usual) else np.inf

    laid = _tsne(between, _main_axes(np.hstack([tags[sample], told[sample]])))
    if len(sample) == n:
        flat = laid
    else:
        at = np.full(n, -1)
        at[sample] = np.arange(len(sample))
        beside, close, _ = _nearest(tags, told, has, sample, 4)
        weight = np.exp((close - close[:, :1]) * 20)
        flat = (laid[at[beside]] * weight[:, :, None]).sum(axis=1) / weight.sum(axis=1)[:, None]
        # Beside, not on top of each other: a small step, in a direction
        # that follows from the song's number.
        angle, step = everyone * 2.399963, laid.std() * 0.03 * np.sqrt((everyone % 16 + 1) / 16)
        flat = flat + np.stack([np.cos(angle), np.sin(angle)], axis=1) * step[:, None]
        flat[sample] = laid
    places = _fit(flat)

    group = _groups(places, min(MAX_REGIONS, max(2, round((n / 5) ** 0.5))))
    everywhere = {k: Counter(t for song in songs for t in song[k]) for k in ("genres", "moods")}
    regions, number, taken = [], {}, set()
    for g in sorted(set(group.tolist()), key=lambda g: (-(group == g).sum(), g)):
        inside = np.flatnonzero(group == g)
        name = _name([songs[i] for i in inside], everywhere, n, taken)
        taken.add(name)
        x, y = np.median(places[inside], axis=0)
        number[g] = len(regions)
        regions.append({"name": name, "x": int(x), "y": int(y), "songs": len(inside)})
    return SongMap(
        places=[(int(x), int(y)) for x, y in places],
        closest=[
            [(int(j), float(s), bool(b >= alike)) for j, s, b in zip(*row, strict=True)]
            for row in zip(who, near, sound, strict=True)
        ],
        region_of=[number[int(g)] for g in group],
        regions=regions,
    )
