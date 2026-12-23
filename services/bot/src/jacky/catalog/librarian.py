"""Answer a playlist request from the catalog, before anything is paid for.

    the request ──▶ parsed into a query (who / when / language / sound)
                ──▶ the catalog's described songs, filtered and ranked
                ──▶ a shortlist of up to 150
                ──▶ a model chooses the ones that really fit, by number

Three small model calls — read the request, embed it, choose — and no web
search. What comes back is song NAMES; the playlist builder then gets each
one's link the way it gets every link, from the catalog's memory or a
YouTube Music lookup.

The librarian steps aside, and says why, whenever the catalog is not the
right place to ask:

  small      fewer described songs than were asked for
  needs-web  the request turns on what is on the charts or trending today
  thin       too few songs meet the request to fill it (or, when the caller
             will take what there is, none at all)
  failed     a model call failed

and the builder then does what it always did: a web search. Never raises.
"""

import asyncio
import datetime
import logging
import random
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from jacky.api.catalog_models import ModelError
from jacky.catalog.retrieve import SHORTLIST, PlaylistQuery, rank
from jacky.catalog.taste import tastes

log = logging.getLogger("jacky.librarian")

PICKED, SMALL, NEEDS_WEB, THIN, FAILED = "picked", "small", "needs-web", "thin", "failed"


@dataclass(frozen=True)
class CatalogAnswer:
    outcome: str
    # Songs, best first: {"title", "artist", "reason"}.
    picks: list[dict] = field(default_factory=list)
    note: str = ""
    criteria: tuple[str, ...] = ()
    size: int = 0           # described songs in the catalog
    matched: int = 0        # of those, how many met the request's filters
    considered: int = 0     # how many the model was shown
    query: PlaylistQuery | None = None
    taste: int = 0          # songs this server plays that nudged the order
    model: str = ""         # the model that chose, "" when none was asked to

    def filters(self) -> dict:
        """What the request was read as — for the playlist's record."""
        return self.query.filters() if self.query is not None else {}


class Librarian:
    def __init__(
        self, catalog: Any, parser: Any, picker: Any, embedder: Any = None,
        *, plays: Callable[[str], Awaitable[dict[str, int]]] | None = None,
        clock=time.time, rng: random.Random | None = None,
    ) -> None:
        # What a server plays most, {link: times}. None = taste is not used.
        self.plays = plays
        self.catalog, self.parser, self.picker = catalog, parser, picker
        self.embedder = embedder
        self.clock = clock
        self.rng = rng or random.Random()

    async def ask(
        self, *, topic: str, prompt: str = "", want: int, server_id: str = "",
        topic_key: str = "", model: str | None = None,
        query: PlaylistQuery | None = None, partial: bool = False,
    ) -> CatalogAnswer:
        """Up to `want` songs for the request, or the reason there are none.
        `topic_key` is the request's key for "Doesn't fit" votes. `query` is
        the request already read; without it, it is read here. `partial`:
        fewer songs than `want` are welcome, because the caller searches for
        the rest."""
        size = await self.catalog.described()
        if size < want:
            return CatalogAnswer(SMALL, size=size)
        today = datetime.datetime.fromtimestamp(
            self.clock(), datetime.UTC
        ).strftime("%Y-%m-%d")
        if query is None:
            try:
                query = await self.parser.parse(topic=topic, prompt=prompt, today=today)
            except ModelError as exc:
                log.warning("catalog request parsing failed (%s)", exc)
                return CatalogAnswer(FAILED, size=size)
        if query.needs_web:
            return CatalogAnswer(NEEDS_WEB, size=size, query=query)

        vector: list[float] = []
        if self.embedder is not None:
            try:
                [vector] = await self.embedder.embed([query.text(topic)])
            except (ModelError, ValueError) as exc:
                # Tags and dates still rank; only the fine shades are lost.
                log.warning("catalog request embedding failed (%s)", exc)
        year_from, year_to = query.years
        rows = await self.catalog.search(
            year_from=year_from, year_to=year_to,
            server_id=server_id, topic=topic_key,
            embed_model=getattr(self.embedder, "model", ""),
        )
        played = await self._add_taste(server_id, rows)
        # Thousands of small multiplications: off the event loop, which has
        # voice connections to keep alive.
        ranked = await asyncio.to_thread(
            rank, rows, query, vector, now=self.clock(), rng=self.rng, limit=len(rows),
        )
        # With a hard requirement (who, when, which language) every song
        # that meets it is a candidate and the model judges the rest. With
        # only a sound to go on, a song needs something tying it to it.
        if not query.has_hard_filters:
            ranked = [row for row in ranked if row["relevant"]]
        matched = len(ranked)
        shortlist = ranked[:SHORTLIST]
        if len(shortlist) < (1 if partial else want):
            return CatalogAnswer(THIN, size=size, matched=matched, query=query)
        try:
            picks, note, answered_by = await self.picker.pick(
                topic=topic, prompt=prompt, criteria=query.criteria,
                shortlist=shortlist, want=want, model=model,
            )
        except ModelError as exc:
            log.warning("catalog pick failed (%s)", exc)
            return CatalogAnswer(
                FAILED, size=size, matched=matched, query=query,
                model=model or getattr(self.picker, "model", ""),
            )
        return CatalogAnswer(
            PICKED,
            picks=[
                {"title": shortlist[i]["title"], "artist": shortlist[i]["artist"],
                 "reason": reason}
                for i, reason in picks
            ],
            note=note, criteria=query.criteria, size=size, matched=matched,
            considered=len(shortlist), query=query, taste=played,
            model=answered_by,
        )

    async def _add_taste(self, server_id: str, rows: list[dict]) -> int:
        """Puts `taste` on the rows, from what the server plays. Returns how
        many of its songs that was judged by; 0 when it was not. Optional:
        whatever goes wrong here costs the nudge, not the playlist."""
        if self.plays is None or not server_id:
            return 0
        try:
            played = await self.catalog.played(
                await self.plays(server_id), getattr(self.embedder, "model", ""),
            )
            found = await asyncio.to_thread(tastes, rows, played)
        except Exception as exc:  # noqa: BLE001 — optional step
            log.warning("server taste not used: %s", type(exc).__name__)
            return 0
        for row, taste in zip(rows, found, strict=False):
            row["taste"] = taste
        return len(played) if found else 0
