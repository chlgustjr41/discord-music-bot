"""The catalog's songs, on the session dashboard ("Song Catalog").

The catalog is a SQLite file only the bot can read, so the bot hands the list
to the dashboard itself: GET /control/members/catalog (api/members.py).

WHO MAY READ IT. Someone signed in with Discord who is a member of the server
whose dashboard they have open; the bot asks Discord. It is deliberately NOT
copied to Firestore: the dashboard has no Discord identity there, so a copy
could only be readable by everyone or by no one.

WHAT IT SAYS. The catalog is shared, so members of every server see the same
list. It holds what the catalog knows about songs, and nothing about who
asked for one or on which server — see `public`, which names each field that
leaves the bot.
"""

import asyncio
import hashlib
import json
from typing import Any

# The newest songs only, past this many: as many as a catalog search reads.
MAX_LISTED = 30_000


def _text(value: object, limit: int) -> str:
    return value[:limit] if isinstance(value, str) else ""


def origin(source: object) -> str:
    """Who a song is here because of. "growth": one of the catalog's own jobs
    found it. "playlist": a person's AI playlist request did. "play": a
    person asked for it by name."""
    return {"grow": "growth", "play": "play"}.get(source, "playlist")


def public(track: dict) -> dict:
    """One catalog track as listed. Empty values are left out."""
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


def _render(tracks: list[dict], total: int) -> tuple[str, str]:
    """(tag, JSON body). The tag names this exact content, so a dashboard
    that already has it need not download it again."""
    rows = json.dumps(
        [public(t) for t in tracks], ensure_ascii=False, separators=(",", ":")
    )
    tag = hashlib.sha256(f"{total}:{rows}".encode()).hexdigest()[:16]
    return tag, f'{{"tag":"{tag}","total":{total},"tracks":{rows}}}'


class CatalogListing:
    """The list as JSON, rendered again only when the catalog has changed."""

    def __init__(self, catalog: Any) -> None:
        self.catalog = catalog
        self._revision: int | None = None
        self._rendered: tuple[str, str] | None = None
        self._lock = asyncio.Lock()     # many dashboards, one rendering

    async def read(self) -> tuple[str, str] | None:
        """(tag, JSON body), newest song first; None when the catalog has
        never been readable. A failed read keeps the last good list: it must
        not look like an empty catalog."""
        async with self._lock:
            revision = self.catalog.revision
            if self._rendered is None or revision != self._revision:
                tracks = await self.catalog.listing(MAX_LISTED)
                if tracks is not None:
                    total = (await self.catalog.stats()).get("tracks", len(tracks))
                    # Off the event loop: a large catalog takes a while.
                    self._rendered = await asyncio.to_thread(_render, tracks, total)
                    self._revision = revision
            return self._rendered
