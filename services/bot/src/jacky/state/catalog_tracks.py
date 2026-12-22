"""The catalog's songs, on the session dashboard ("Song Catalog").

The catalog is a SQLite file only the bot can read, so the bot publishes a
copy for the dashboards to list, in catalogTracks:

  index    {total, listed, pages: [{id, hash}]}
  p0, p1…  {tracks: "<JSON list>"}, PAGE_IDS track ids to a page
  (map, m0…: the map of them, state/catalog_map.py)

WHY PAGES. Firestore bills by the document, and a document holds 1 MiB. A
document per song would be thousands of reads each time someone opens the
panel; one for all of them would not fit. A track's page follows from its id
and never changes, so a new song rewrites one page, not all of them. The
index carries each page's hash: an open dashboard listens to that one
document and fetches again only the pages that changed. JSON in one string
because Firestore indexes every element of a real list.

PRIVACY. Every dashboard sees the same list. It holds what the catalog knows
about songs, and nothing about who asked for one or on which server — see
`public`, which names each field that leaves the bot.
"""

import hashlib
import json
import logging
from typing import Any

log = logging.getLogger("jacky.catalog.tracks")

PAGE_IDS = 200
# The newest songs only, past this many: as many as a catalog search reads.
MAX_LISTED = 30_000
TRACKS_EVERY_S = 120


def _text(value: object, limit: int) -> str:
    return value[:limit] if isinstance(value, str) else ""


def origin(source: object) -> str:
    """Who a song is here because of. "growth": one of the catalog's own jobs
    found it. "playlist": a person's AI playlist request did. "play": a
    person asked for it by name."""
    return {"grow": "growth", "play": "play"}.get(source, "playlist")


def public(track: dict) -> dict:
    """One catalog track as published. Empty values are left out, and text
    is cut to a length: a full page must stay far below Firestore's limit."""
    link = _text(track["url"], 2048)
    out = {
        "id": track["id"],
        "title": _text(track["title"], 200),
        "artist": _text(track["artist"], 120),
        "origin": origin(track["source"]),
        "addedAt": int(track["addedAt"]),
        "state": track["state"],
        "described": track["described"],
        "about": _text(track["about"], 340),
        # A link cut short would lead somewhere else: whole or not at all.
        "url": link if len(link) <= 300 else "",
        "thumbnail": track["thumbnail"] if len(track["thumbnail"] or "") <= 300 else "",
        "duration": track["duration"],
        "released": _text(track["released"], 10),
        "year": track["year"],
        "language": _text(track["language"], 40),
        "genres": track["genres"][:8],
        "moods": track["moods"][:8],
        "plays": track["plays"],
        "up": track["up"],
        "down": track["down"],
    }
    return {k: v for k, v in out.items() if v or k in ("id", "title")}


def paginate(tracks: list[dict]) -> dict[str, str]:
    """page id -> its JSON, newest page first."""
    pages: dict[str, list[dict]] = {}
    for track in tracks:
        pages.setdefault(f"p{track['id'] // PAGE_IDS}", []).append(public(track))
    return {
        page: json.dumps(rows, ensure_ascii=False, separators=(",", ":"))
        for page, rows in pages.items()
    }


class CatalogTracksPublisher:
    """A job for CatalogWorker: keeps catalogTracks a copy of the catalog."""

    def __init__(self, repo: Any, catalog: Any) -> None:
        self.repo, self.catalog = repo, catalog
        self._revision: int | None = None       # the catalog as last published
        self._index: dict | None = None         # catalogTracks/index, as written

    async def job(self) -> float:
        revision = self.catalog.revision
        if revision == self._revision:
            return TRACKS_EVERY_S
        tracks = await self.catalog.listing(MAX_LISTED)
        if tracks is None:
            return TRACKS_EVERY_S       # unreadable, not empty: keep what is there
        if self._index is None:
            # What an earlier run of the bot left: only the difference is
            # written, so a restart does not rewrite every page.
            self._index = await self.repo.get_catalog_page("index") or {}
        published = {
            p["id"]: p["hash"] for p in self._index.get("pages") or ()
            if isinstance(p, dict) and "id" in p and "hash" in p
        }
        pages = paginate(tracks)
        hashes = {
            page: hashlib.sha256(text.encode()).hexdigest()[:16]
            for page, text in pages.items()
        }
        changed = [page for page in pages if published.get(page) != hashes[page]]
        for page in changed:
            await self.repo.set_catalog_page(page, {"tracks": pages[page]})
        index = {
            "total": (await self.catalog.stats()).get("tracks", len(tracks)),
            "listed": len(tracks),
            "pages": [{"id": page, "hash": digest} for page, digest in hashes.items()],
        }
        # After the pages it names, and before old ones go: a dashboard never
        # follows the index to a page that is not there.
        if index != self._index:
            await self.repo.set_catalog_page("index", index)
            self._index = index
        for page in published.keys() - pages.keys():
            await self.repo.delete_catalog_page(page)
        self._revision = revision
        if changed:
            log.info("published %d of %d catalog pages", len(changed), len(pages))
        return TRACKS_EVERY_S
