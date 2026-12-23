"""Find the track to play: a YouTube Music search first, YouTube second.

The judging is in audio/match.py; this is the order the searches are made in
and what happens when one of them is unavailable.

A music search returns songs — the studio recording, with the song's title
and its performer as data rather than as whatever an uploader typed — so it
is asked first. It cannot answer everything: it knows no dance practices or
live clips, some songs are not on it, and a title written in another script
may not match. Whatever it does not settle goes to the plain video search,
judged by the same rules — and when the videos show that a music result was
the song after all, under its other name, the music result is still the one
played (the "bridge" in audio/match.py).

The music search is a convenience and is treated as one. YouTube's clients
break one at a time (docs/STATUS.md), and a broken music client must cost a
lookup nothing but a moment: its failure is swallowed, and after a few in a
row it is left alone for a while. Only the video search's failure is the
lookup's failure.
"""

import logging
import time
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import replace
from typing import Any

from jacky.audio.match import (
    MUSIC,
    VIDEO,
    Match,
    asks_for_a_version,
    bridge_candidate,
    bridge_query,
    match_candidate,
    match_query,
)
from jacky.audio.models import LoadResult

log = logging.getLogger("jacky.finder")

# Music-search failures in a row before it is skipped, and for how long.
MUSIC_FAILURES_BEFORE_REST = 3
MUSIC_REST_S = 10 * 60


class LookupFailed(RuntimeError):
    """YouTube could not be searched: nothing was learned about the song.

    Lavalink reports this as an ordinary answer (loadType "error"), with no
    tracks in it, so it must be told apart from "searched, found nothing"
    here. The message is shown to people; it never holds what they asked."""

    def __init__(self) -> None:
        super().__init__(
            "YouTube isn't answering searches right now. Try again in a few minutes."
        )


def lead_with(result: LoadResult, track: dict) -> LoadResult:
    """`result` with `track` moved to the front, so `result.first` is it."""
    rest = [t for t in result.tracks if t is not track]
    return replace(result, tracks=[track, *rest])


class SongFinder:
    def __init__(
        self, search: Callable[..., Awaitable[LoadResult]],
        *, clock: Callable[[], float] = time.monotonic,
    ) -> None:
        # async (text, *, music: bool) -> LoadResult — PlayerService.search.
        self.search = search
        self.clock = clock
        self._music_failures = 0
        self._music_rest_until = 0.0

    async def _videos(self, text: str) -> LoadResult:
        """The video search. Raises LookupFailed when it could not be made."""
        result = await self.search(text, music=False)
        if result.kind == "error":
            log.warning("video search failed")
            raise LookupFailed
        return result

    async def _music(self, text: str) -> list:
        """Results of a music search, or [] when it is resting, failed, or
        found nothing. Never raises."""
        if self.clock() < self._music_rest_until:
            return []
        try:
            result = await self.search(text, music=True)
        except Exception as exc:  # noqa: BLE001 — optional by design
            # Type only: the text is a song someone asked for by voice.
            log.warning("music search failed: %s", type(exc).__name__)
            result = None
        if result is None or result.kind == "error":
            self._music_failures += 1
            if self._music_failures >= MUSIC_FAILURES_BEFORE_REST:
                self._music_failures = 0
                self._music_rest_until = self.clock() + MUSIC_REST_S
                log.warning(
                    "music search failed %d times in a row; using video "
                    "search only for %d minutes",
                    MUSIC_FAILURES_BEFORE_REST, MUSIC_REST_S // 60,
                )
            return []
        self._music_failures = 0
        return list(result.tracks)

    async def find_candidate(
        self, title: str, artist: str, *,
        blocked: Iterable[str] = (), duration: int | None = None,
    ) -> Match | None:
        """The recording of `title` by `artist`, or None. Raises only when
        the video search itself fails — which says nothing about the song."""
        text = f"{artist} {title}".strip()
        blocked = set(blocked)
        songs = await self._music(text)
        found = match_candidate(
            title, artist, songs,
            source=MUSIC, blocked=blocked, duration=duration,
        )
        if found is not None:
            return found
        result = await self._videos(text)
        if result.unsupported or not result.tracks:
            return None
        found = match_candidate(
            title, artist, result.tracks,
            source=VIDEO, blocked=blocked, duration=duration,
        )
        if found is None:
            return None
        # The same song, listed as a song under its other name?
        return bridge_candidate(
            title, artist, songs, found.track, blocked=blocked
        ) or found

    async def find_query_match(
        self, query: str, *, blocked: Iterable[str] = (),
    ) -> tuple[LoadResult, Match | None]:
        """Search results for free text someone asked to play, with the
        track to play first, and the match that put it there (None when the
        search found nothing, or refused the text). Raises when the video
        search itself fails."""
        blocked = set(blocked)
        songs: list = []
        if not asks_for_a_version(query):
            songs = await self._music(query)
            found = match_query(query, songs, source=MUSIC, blocked=blocked)
            if found is not None:
                return lead_with(
                    LoadResult(kind="search", tracks=songs), found.track
                ), found
        result = await self._videos(query)
        # A song the videos agree on, listed as a song under another name?
        found = bridge_query(query, songs, result.tracks, blocked=blocked)
        if found is not None:
            return lead_with(
                LoadResult(kind="search", tracks=songs), found.track
            ), found
        found = match_query(query, result.tracks, source=VIDEO, blocked=blocked)
        if found is None:
            return result, None
        return lead_with(result, found.track), found

    async def find_query(self, query: str, **kwargs: Any) -> LoadResult:
        return (await self.find_query_match(query, **kwargs))[0]
