"""How much a song is to a server's taste, judged by what the server plays.

A server's most played songs, each with its embeddings, stand for its taste
— not their average: a server that plays both metal and lullabies likes two
things, and nothing halfway between them. A song is to its taste when it is
close to SOME of what it plays.

Only a nudge in the ranking (retrieve.W_TASTE), between songs that fit a
request about equally well. It cannot bring in a song that does not fit.
"""

from collections.abc import Sequence

import numpy as np

from jacky.catalog.songmap import _similarities, _units

CLOSE_TO = 5            # songs played that a candidate is judged by
MIN_PLAYED = 5          # fewer than this say nothing about a taste
_CHUNK = 1024


def tastes(rows: Sequence[dict], played: Sequence[dict]) -> list[float]:
    """For each row 0 to 1: its place among them, by how close it is to
    `played` ({id, embedding, about_embedding, plays}). A row with no
    embedding is 0. Empty when there is too little to go on."""
    size = max((len(p["embedding"]) for p in played), default=0)
    played = [p for p in played if len(p["embedding"]) == size > 0]
    if len(played) < MIN_PLAYED or len(rows) < 2:
        return []
    songs = [*played, *rows]
    tags = _units([song["embedding"] for song in songs], size)
    told = _units([song["about_embedding"] for song in songs], size)
    has = told.any(axis=1)
    count = len(played)
    columns = np.arange(count)
    ids = np.array([p["id"] for p in played])
    plays = np.log1p(np.array([p["plays"] for p in played], dtype=np.float32))
    out = np.empty(len(rows), dtype=np.float32)
    for start in range(0, len(rows), _CHUNK):
        at = np.arange(start, min(len(rows), start + _CHUNK))
        sims, _ = _similarities(tags, told, has, at + count, columns)
        # A song is not a reason to like itself: that it was played is
        # already in its own number of plays.
        sims[np.array([rows[i]["id"] for i in at])[:, None] == ids[None, :]] = -1
        best = np.argsort(-sims, axis=1, kind="stable")[:, :CLOSE_TO]
        weight = plays[best]
        out[at] = (np.take_along_axis(sims, best, axis=1) * weight).sum(axis=1) \
            / weight.sum(axis=1)
    known = tags[count:].any(axis=1)
    # Similarities bunch together, so the order is what counts.
    order = np.argsort(np.argsort(np.where(known, out, -np.inf), kind="stable"), kind="stable")
    return [float(p) if k else 0.0 for p, k in zip(order / (len(rows) - 1), known, strict=True)]
