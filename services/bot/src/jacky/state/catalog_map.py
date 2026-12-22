"""The map of songs, on the session dashboard ("Song Catalog").

Published beside the list of songs (state/catalog_tracks.py), in the same
collection and read the same way:

  map      {songs, regions: "<JSON>", pages: [{id, hash}]}
  m0, m1…  {places: "<JSON>"}, PAGE_IDS track ids to a page, of
           [id, x, y, region, [[id, similarity 0-100, 1 if by sound], …]]

Kept apart from the list because a new song can move every place on the map,
and would rewrite every page of the list with it. For the same reason a
changed map is worked out again at most every MAP_EVERY_S: while a backlog
is being described, embeddings change every few seconds.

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

PAGE_IDS = 1000
# The newest. Working the map out takes memory, and the bot's container has
# little to spare (mem_limit in deploy/docker-compose.yml).
MAX_MAPPED = 5_000
CHECK_EVERY_S = 120
MAP_EVERY_S = 30 * 60


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def _json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def documents(songs: list[dict], built: songmap.SongMap | None) -> tuple[dict, dict[str, str]]:
    """(the `map` document, page id -> its JSON)."""
    if built is None:
        return {"songs": 0, "regions": "[]", "pages": []}, {}
    pages: dict[str, list] = {}
    for song, (x, y), region, closest in zip(
        songs, built.places, built.region_of, built.closest, strict=True,
    ):
        pages.setdefault(f"m{song['id'] // PAGE_IDS}", []).append([
            song["id"], x, y, region,
            [[songs[j]["id"], round(max(near, 0) * 100), int(sound)]
             for j, near, sound in closest],
        ])
    texts = {page: _json(rows) for page, rows in pages.items()}
    return {
        "songs": len(songs), "regions": _json(built.regions),
        "pages": [{"id": page, "hash": _digest(text)} for page, text in texts.items()],
    }, texts


class CatalogMapPublisher:
    """A job for CatalogWorker: keeps the published map a map of the catalog."""

    def __init__(self, repo: Any, catalog: Any, embed_model: str, *,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.repo, self.catalog, self.embed_model = repo, catalog, embed_model
        self.clock = clock
        self._revision: int | None = None       # the catalog as last looked at
        self._mapped: str | None = None         # digest of what the map is of
        self._built_at = 0.0
        self._index: dict | None = None         # catalogTracks/map, as written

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
            built = await asyncio.to_thread(songmap.build, songs)
            await self._publish(*documents(songs, built))
            self._mapped, self._built_at = of, self.clock()
        self._revision = revision
        return CHECK_EVERY_S

    @staticmethod
    def _of(songs: list[dict]) -> str:
        digest = hashlib.sha256()
        for song in songs:
            digest.update(_json([song["id"], song["genres"], song["moods"]]).encode())
            digest.update(song["embedding"].tobytes())
            digest.update(b"|" + song["about_embedding"].tobytes())
        return digest.hexdigest()

    async def _publish(self, index: dict, pages: dict[str, str]) -> None:
        if self._index is None:
            self._index = await self.repo.get_catalog_page("map") or {}
        published = {
            p["id"]: p["hash"] for p in self._index.get("pages") or ()
            if isinstance(p, dict) and "id" in p and "hash" in p
        }
        changed = [p["id"] for p in index["pages"] if published.get(p["id"]) != p["hash"]]
        for page in changed:
            await self.repo.set_catalog_page(page, {"places": pages[page]})
        # After the pages it names, and before old ones go.
        if index != self._index:
            await self.repo.set_catalog_page("map", index)
            self._index = index
        for page in published.keys() - pages.keys():
            await self.repo.delete_catalog_page(page)
        if changed:
            log.info("published the map of %d catalog tracks", index["songs"])
