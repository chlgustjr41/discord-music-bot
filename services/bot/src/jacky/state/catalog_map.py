"""The map of songs, on the session dashboard ("Song Catalog").

The bot hands it to members of the server only, like the list of songs and
for the same reason (state/catalog_tracks.py): GET /control/members/map.

  {tag, regions: [{name, x, y, songs}],
   places: [[id, x, y, region, [[id, similarity 0-100, 1 if by sound], …]], …]}

Kept apart from the list because a new song can move every place on the map.
For the same reason a changed map is worked out again at most every
MAP_EVERY_S: while a backlog is being described, embeddings change every few
seconds. It is worked out in the background, never while someone waits, and
kept in memory: a restarted bot has none for its first minutes.

The embeddings themselves never leave the bot, and nothing here says who
asked for a song.
"""

import asyncio
import hashlib
import json
import logging
import time
from collections.abc import Callable
from typing import Any

from jacky.catalog import songmap

log = logging.getLogger("jacky.catalog.map")

# The newest. Working the map out takes memory, and the bot's container has
# little to spare (mem_limit in deploy/docker-compose.yml).
MAX_MAPPED = 5_000
CHECK_EVERY_S = 120
MAP_EVERY_S = 30 * 60


def _json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def render(songs: list[dict], built: songmap.SongMap | None) -> tuple[str, str]:
    """(tag, JSON body). The tag names this exact content."""
    places = [] if built is None else [
        [song["id"], x, y, region,
         [[songs[j]["id"], round(max(near, 0) * 100), int(sound)] for j, near, sound in closest]]
        for song, (x, y), region, closest in zip(
            songs, built.places, built.region_of, built.closest, strict=True,
        )
    ]
    rest = f'"regions":{_json(built.regions if built else [])},"places":{_json(places)}}}'
    tag = hashlib.sha256(rest.encode()).hexdigest()[:16]
    return tag, f'{{"tag":"{tag}",{rest}'


class CatalogMap:
    """`job` is a job for CatalogWorker and keeps the map a map of the
    catalog; `read` is what the dashboard is given."""

    def __init__(self, catalog: Any, embed_model: str, *,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.catalog, self.embed_model = catalog, embed_model
        self.clock = clock
        self._revision: int | None = None       # the catalog as last looked at
        self._mapped: str | None = None         # digest of what the map is of
        self._built_at = 0.0
        self._rendered: tuple[str, str] | None = None
        # song -> its region, for whoever wants songs from several of them
        self.regions: dict[int, int] = {}

    async def read(self) -> tuple[str, str] | None:
        """(tag, JSON body); None until the map has been worked out."""
        return self._rendered

    async def job(self) -> float:
        if self._mapped is not None:
            wait = self._built_at + MAP_EVERY_S - self.clock()
            if wait > 0:
                return wait
        revision = self.catalog.revision
        if revision == self._revision:
            return CHECK_EVERY_S
        songs = await self.catalog.embedded(MAX_MAPPED, self.embed_model)
        if songs is None:
            return CHECK_EVERY_S        # unreadable, not empty: keep what is there
        # Plays and votes change the catalog too, and move nothing.
        of = await asyncio.to_thread(self._of, songs)
        if of != self._mapped:
            self._rendered, self.regions = await asyncio.to_thread(self._work_out, songs)
            self._mapped, self._built_at = of, self.clock()
            log.info("worked out the map of %d catalog tracks", len(songs))
        self._revision = revision
        return CHECK_EVERY_S

    @staticmethod
    def _work_out(songs: list[dict]) -> tuple[tuple[str, str], dict[int, int]]:
        built = songmap.build(songs)
        regions = {} if built is None else {
            song["id"]: region for song, region in zip(songs, built.region_of, strict=True)
        }
        return render(songs, built), regions

    @staticmethod
    def _of(songs: list[dict]) -> str:
        digest = hashlib.sha256()
        for song in songs:
            digest.update(_json([song["id"], song["genres"], song["moods"]]).encode())
            digest.update(song["embedding"].tobytes())
            digest.update(b"|" + song["about_embedding"].tobytes())
        return digest.hexdigest()
