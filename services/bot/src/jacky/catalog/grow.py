"""The catalog grows on its own: new songs arrive without anyone asking.

Three jobs, run by the background loop (catalog/worker.py), each a little at
a time:

PLAYLISTS — free. YouTube publishes its charts and new-release lists as
  ordinary playlists ("Top 100 Songs South Korea"). Each configured one is
  read once a day through Lavalink, like any playlist link. Its entries are
  videos, so each NEW entry costs one YouTube Music search, and is kept only
  if that search returns the song the entry spells out (match.match_listing)
  — as a clean title and performer with its recording. Entries are
  remembered, so tomorrow only what is new on the chart is looked up.

KEYWORDS — paid, and rationed. For each configured keyword ("K-pop", "game
  soundtracks") the web is searched for recent releases, at most once per
  interval and never beyond a daily number of searches that is the grower's
  own — separate from the searches people's playlists may use. What comes
  back are song NAMES; they join the catalog like the candidates of any
  search.

LINKS — free. Songs known by name only (from a keyword search, or the
  candidates a playlist search returned but did not use) are looked up on
  YouTube Music a few a minute, exactly as a playlist build would look them
  up. A song that cannot be found is marked so and left; that is also how a
  song a model invented leaves the catalog's shelves.

Everything that arrives is then described by the enricher like any other
track. Nothing here plays, queues or announces anything.
"""

import asyncio
import datetime
import logging
import time
from collections import deque
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

from jacky.api.playlist_curator import CuratorError, CuratorSpentError
from jacky.audio.match import MAX_TRACK_S, MIN_TRACK_S, match_listing
from jacky.audio.models import to_track_data

log = logging.getLogger("jacky.grow")

PLAYLIST_EVERY_S = 24 * 3600
ENTRIES_PER_PASS = 6            # music searches per pass, for playlist entries
LINKS_PER_PASS = 3              # ...and for songs known by name only
LOOKUP_PAUSE_S = 2.0            # between two searches of one pass
BACKLOG_PAUSE_S = 60            # until the next pass while there is more to do
IDLE_PAUSE_S = 30 * 60
LINKS_IDLE_PAUSE_S = 5 * 60     # a look at an empty queue is one cheap query
RETRY_PAUSE_S = 15 * 60         # after Lavalink failed
KEYWORD_RETRY_S = 6 * 3600      # after a keyword's search failed
KEYWORD_WANT = 60               # songs asked for per keyword search
AVOID_MAX = 100


class Grower:
    def __init__(
        self, catalog: Any, service: Any, curator: Any = None, *,
        playlists: Sequence[str] = (), keywords: Sequence[str] = (),
        keyword_every_s: float = 7 * 24 * 3600, daily_searches: int = 0,
        find_links: bool = True,
        clock: Callable[[], float] = time.time,
        sleep: Callable[[float], Awaitable[None]] | None = None,
    ) -> None:
        self.catalog, self.service, self.curator = catalog, service, curator
        self.playlists, self.keywords = tuple(playlists), tuple(keywords)
        self.keyword_every_s = keyword_every_s
        self.daily_searches = daily_searches if curator is not None else 0
        self.find_links = find_links
        self.clock = clock
        self.sleep = sleep or asyncio.sleep
        # Entries of the playlist being worked through: (playlist, entry).
        self._entries: deque[tuple[str, dict]] = deque()
        self._added: dict[str, int] = {}

    def jobs(self) -> dict[str, Callable[[], Awaitable[float]]]:
        """The jobs this configuration has work for, for CatalogWorker."""
        jobs: dict[str, Callable[[], Awaitable[float]]] = {}
        if self.playlists:
            jobs["grow-playlists"] = self.playlists_job
        if self.keywords and self.daily_searches > 0:
            jobs["grow-keywords"] = self.keywords_job
        if self.find_links:
            jobs["find-links"] = self.links_job
        return jobs

    # ── playlists ────────────────────────────────────────────────────────

    async def _open_due_playlist(self) -> bool:
        """Queue the new entries of the first playlist that is due. True if
        one was opened (even with nothing new in it)."""
        now = self.clock()
        for url in self.playlists:
            key = f"pl:{url}"
            if now - (await self.catalog.grow_state(key))["at"] < PLAYLIST_EVERY_S:
                continue
            result = await self.service.resolve(url)
            if result.kind != "playlist":
                # Not a playlist (a typo, a private or deleted list): say so
                # once a day rather than once a minute.
                log.warning("grow source is not a loadable playlist (%s)", result.kind)
                await self.catalog.set_grow_state(key, at=now)
                continue
            entries: dict[str, dict] = {}
            for track in result.tracks:
                info = track.get("info") if isinstance(track, dict) else None
                link = info.get("uri") if isinstance(info, dict) else None
                if isinstance(link, str) and link:
                    entries.setdefault(link, track)
            fresh = await self.catalog.grow_unseen(list(entries))
            self._entries.extend((url, entries[link]) for link in fresh)
            self._added[url] = 0
            await self.catalog.set_grow_state(key, at=now, count=len(fresh))
            log.info("grow: playlist %r has %d new entries of %d",
                     result.playlist_name or "", len(fresh), len(entries))
            return True
        return False

    async def _take_entry(self, playlist: str, entry: dict) -> None:
        info = entry["info"]
        link, title = info["uri"], str(info.get("title") or "")
        seconds = (info.get("length") or 0) // 1000
        if title and not info.get("isStream") and MIN_TRACK_S <= seconds <= MAX_TRACK_S:
            songs = await self.service.search(title, music=True)
            found = match_listing(
                entry, songs.tracks, blocked=await self.catalog.rejected(),
            )
            if found is not None:
                track = to_track_data(found.track)
                track.pop("requestedBy", None)
                if track["url"] and await self.catalog.remember(
                    track["title"], track["artist"], track, found, source="grow",
                ) is not None:
                    self._added[playlist] = self._added.get(playlist, 0) + 1
        # Looked at, whatever came of it: not looked at again.
        await self.catalog.mark_grow_seen(link)

    async def playlists_job(self) -> float:
        try:
            if not self._entries and not await self._open_due_playlist():
                return IDLE_PAUSE_S
            for position in range(min(ENTRIES_PER_PASS, len(self._entries))):
                if position:
                    await self.sleep(LOOKUP_PAUSE_S)
                playlist, entry = self._entries[0]
                await self._take_entry(playlist, entry)
                self._entries.popleft()
        except Exception as exc:  # noqa: BLE001 — Lavalink being down is ordinary
            log.warning("grow: playlist pass failed (%s)", type(exc).__name__)
            return RETRY_PAUSE_S
        if not self._entries:
            if self._added:
                log.info("grow: %d songs added from playlists", sum(self._added.values()))
            self._added.clear()
        return BACKLOG_PAUSE_S

    # ── keywords ─────────────────────────────────────────────────────────

    def _day(self) -> str:
        return datetime.datetime.fromtimestamp(
            self.clock(), datetime.UTC
        ).strftime("%Y-%m-%d")

    async def keywords_job(self) -> float:
        now = self.clock()
        due = [
            keyword for keyword in self.keywords
            if now - (await self.catalog.grow_state(f"kw:{keyword}"))["at"]
            >= self.keyword_every_s
        ]
        if not due:
            return IDLE_PAUSE_S
        day_key = f"day:{self._day()}"
        spent = (await self.catalog.grow_state(day_key))["count"]
        if spent >= self.daily_searches:
            return IDLE_PAUSE_S         # today's are spent; the keyword stays due
        keyword = due[0]
        today = self._day()
        try:
            result = await self.curator.curate(
                f"new {keyword} releases",
                want=KEYWORD_WANT, effort="quick", max_searches=1,
                avoid=await self.catalog.recent_names(AVOID_MAX),
                prompt=(
                    f"songs in the category '{keyword}' that were released in "
                    f"the last few weeks (today is {today}). Only real, "
                    "officially released songs; newest first."
                ),
            )
        except CuratorSpentError as exc:
            await self.catalog.set_grow_state(
                day_key, at=now, count=spent + max(1, exc.searches)
            )
            log.warning("grow: keyword search failed (%s)", exc)
            return await self._keyword_failed(keyword, now)
        except CuratorError as exc:
            log.warning("grow: keyword search failed (%s)", exc)
            return await self._keyword_failed(keyword, now)
        await self.catalog.set_grow_state(
            day_key, at=now, count=spent + max(1, result.searches)
        )
        added = await self.catalog.add_songs(
            [(c.title, c.artist) for c in result.candidates], source="grow",
        )
        await self.catalog.set_grow_state(f"kw:{keyword}", at=now, count=added)
        log.info("grow: %d new songs of %d found for keyword %r",
                 added, len(result.candidates), keyword)
        return BACKLOG_PAUSE_S if len(due) > 1 else IDLE_PAUSE_S

    async def _keyword_failed(self, keyword: str, now: float) -> float:
        # Due again in a few hours, not at once: a failing search must not
        # be retried every pass.
        await self.catalog.set_grow_state(
            f"kw:{keyword}", at=now - self.keyword_every_s + KEYWORD_RETRY_S,
        )
        return BACKLOG_PAUSE_S

    # ── links for songs known by name ────────────────────────────────────

    async def links_job(self) -> float:
        songs = await self.catalog.pending_links(LINKS_PER_PASS + 1)
        try:
            for position, song in enumerate(songs[:LINKS_PER_PASS]):
                if position:
                    await self.sleep(LOOKUP_PAUSE_S)
                # Files the link, or marks the song as not findable.
                await self.service.find_song(song["title"], song["artist"])
        except Exception as exc:  # noqa: BLE001 — not evidence about the song
            log.warning("grow: link lookup failed (%s)", type(exc).__name__)
            return RETRY_PAUSE_S
        return BACKLOG_PAUSE_S if len(songs) > LINKS_PER_PASS else LINKS_IDLE_PAUSE_S
