"""A server's list of suggested songs ("You might like"), on the dashboard.

ONE list for everybody on the server, made when somebody asks for it and kept
for LIST_S, so that it holds still while people read it and a restarted bot
goes on with the same one. When most of it was taken — played, or waiting in
the queue — more songs join it. What goes on it, and how long a song rests
before it may come back, is catalog/suggest.py's. Somebody may ask for other
songs before that (`renew`): then everybody gets a new list.

A song rests from the moment somebody LOOKED AT it (`saw`), not from when the
list was made: a dashboard fetches it before anybody opens the tab it is on,
and some places show only the first few.

For members of the server only, like the list of songs and for the same
reason (state/catalog_tracks.py): GET /control/members/suggestions.

  {made, songs: [{id, because, heard}]}      ids as in /members/catalog;
                                             `heard`: last played here, 0 = never
"""

import asyncio
import logging
import time
from collections import defaultdict
from collections.abc import Callable, Mapping
from typing import Any

from jacky.catalog import suggest

log = logging.getLogger("jacky.suggestions")

# Not a day: with a full one, the hour at which the list changes would move
# into the evening. With this, one evening has one list and the next another,
# wherever the server's people live.
LIST_S = 16 * 3600
# How soon to look for songs again after a look that found too few.
AGAIN_S = 600
# A list made on request goes by a play log read this recently: that is 400
# Firestore reads, for somebody who presses the button once more. The catalog
# has the plays since (`memory`).
LOG_S = 600
# How far back the play log is read, and how many of the most played songs
# speak for a server's taste.
RECENT, MOST_PLAYED = 300, 100
PAGE = 500                  # songs compared at a time: memory


def _tracks(state: dict) -> list[dict]:
    """What is playing and what waits."""
    queue = state.get("queue")
    rows = [state.get("currentTrack"), *(queue if isinstance(queue, list) else [])]
    return [row for row in rows if isinstance(row, dict)]


def _seconds(value: Any) -> float:
    try:
        return float(value.timestamp())
    except (AttributeError, TypeError, ValueError, OverflowError):
        return 0.0


class Suggestions:
    def __init__(
        self, repo: Any, catalog: Any, embed_model: str, *,
        areas: Callable[[], Mapping[int, int]] = dict,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.repo, self.catalog, self.embed_model = repo, catalog, embed_model
        self.areas = areas
        self.clock = clock
        self._locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        # server -> the list that too few songs were found for, and when to
        # look again
        self._again: dict[str, tuple[int, float]] = {}
        self._logs: dict[str, tuple[float, list[dict], list[dict]]] = {}

    async def read(self, server_id: str) -> dict | None:
        """The server's list now. None when the catalog cannot be read."""
        # Two people opening the dashboard get one list, not two.
        async with self._locks[server_id]:
            held = await self.catalog.suggestions(server_id)
            if held is None:
                return None
            now = self.clock()
            state = await self.repo.get_state(server_id) or {}
            waiting = await self.catalog.ids_of(_tracks(state))
            if now - held["made"] >= LIST_S:
                held = {"made": 0, "songs": []}
            left = [s["id"] for s in held["songs"] if s["id"] not in waiting]
            made, again = self._again.get(server_id, (0, 0.0))
            if len(left) >= suggest.FEW or (made == held["made"] and now < again):
                return held
            songs = await self._choose(server_id, now, left, waiting)
            if songs is None:
                return held if held["made"] else None
            made = held["made"] or (int(now) if songs else 0)
            if len(left) + len(songs) < suggest.LIST:
                self._again[server_id] = (made, now + AGAIN_S)
            if not songs:
                return held
            await self.catalog.suggest(server_id, made, songs)
            return await self.catalog.suggestions(server_id)

    async def renew(self, server_id: str, made: int) -> dict | None:
        """Other songs in place of the list `made` then; that one again when
        there are none. Two people asking at once get the same new list. Songs
        nobody had looked at yet do not rest for it: they are only left out of
        this one."""
        async with self._locks[server_id]:
            held = await self.catalog.suggestions(server_id)
            if held is None or held["made"] != made:
                return held
            now = self.clock()
            waiting = await self.catalog.ids_of(_tracks(await self.repo.get_state(server_id) or {}))
            songs = await self._choose(
                server_id, now, [], waiting | {s["id"] for s in held["songs"]}, log_s=LOG_S,
            )
            if songs is None:
                return None
            if not songs:
                return held
            made = max(int(now), made + 1)
            if len(songs) < suggest.LIST:
                self._again[server_id] = (made, now + AGAIN_S)
            await self.catalog.suggest(server_id, made, songs)
            return await self.catalog.suggestions(server_id)

    async def _log(self, server_id: str, now: float, log_s: float) -> tuple[list[dict], list[dict]]:
        """The most played songs and the latest plays, no older than `log_s`."""
        at, top, recent = self._logs.get(server_id, (0.0, [], []))
        if now - at >= log_s:
            top = await self.repo.music_history_top(server_id, MOST_PLAYED)
            recent = await self.repo.music_history_recent(server_id, RECENT)
            self._logs[server_id] = (now, top, recent)
        return top, recent

    async def saw(self, server_id: str, made: int, songs: list[int]) -> None:
        await self.catalog.saw_suggestions(server_id, made, songs)

    async def _choose(
        self, server_id: str, now: float, left: list[int], waiting: set[int],
        log_s: float = 0,
    ) -> list[suggest.Suggestion] | None:
        top, recent = await self._log(server_id, now, log_s)
        played = await self.catalog.played({
            row["url"]: row["playCount"] for row in top
            if isinstance(row.get("url"), str) and isinstance(row.get("playCount"), int)
        }, self.embed_model)
        if not played:
            return []           # nothing to judge by yet
        memory = await self.catalog.memory(
            server_id, [(row, _seconds(row.get("addedAt"))) for row in [*top, *recent]],
        )
        if memory is None:
            return None
        found: list[suggest.Strength] = []
        after = 0
        while True:
            page = await self.catalog.suggestable(after, PAGE, self.embed_model)
            if page is None:
                return None
            if not page:
                break
            after = page[-1]["id"]
            # Off the event loop, which has voice connections to keep alive.
            found += await asyncio.to_thread(suggest.strengths, page, played)
        songs = suggest.choose(
            found, memory, now, want=suggest.LIST - len(left), have=left,
            waiting=waiting, areas=self.areas(),
        )
        log.info("suggesting %d songs to a server, of %d", len(songs), len(found))
        return songs
