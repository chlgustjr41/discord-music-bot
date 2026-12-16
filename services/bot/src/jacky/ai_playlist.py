"""Build a playlist from a spoken request, save it, and queue it.

Three sources (voice_actions.PLAYLIST_SOURCES):

- history_top / history_recent — the server's own play log. A Firestore read
  and nothing else: no model call, no YouTube lookup, no cost.
- web — candidates from a web-searching model call (api/playlist_curator.py),
  each resolved to a playable track through the same Lavalink search a typed
  query uses.
- taste — the same, with the server's play history given to the model as a
  taste signal. Titles and artists only: never who requested a track.

WHAT KEEPS THIS CHEAP is the topic pool, not the prompt. One paid search
fetches far more candidates than one playlist needs; they are kept per topic
and later requests draw from them for free. So that a topic does not go
stale, a pool is REFRESHED — and the new candidates merged in, the model
having been told what it already suggested — when it is old, when it has been
drawn from a few times, or when it is too small for the count asked for.
Within a pool, the least-served songs are drawn first, so two playlists on
one topic overlap as little as the pool allows.

Building takes longer than a key press may wait (a web search plus dozens of
YouTube lookups), so `start` returns at once and the result is announced in
the session's text channel.
"""

import asyncio
import datetime
import logging
import random
import re
import time
from dataclasses import dataclass
from typing import Any

from jacky.api.playlist_curator import (
    Candidate,
    CuratorError,
    CuratorSpentError,
    looks_like_link,
)
from jacky.api.voice_actions import Action
from jacky.api.voice_grammar import normalize_playlist_name

log = logging.getLogger("jacky.ai_playlist")

# ── pool policy ──────────────────────────────────────────────────────────
POOL_TTL_S = 7 * 24 * 3600      # a week-old pool is refreshed on next use
POOL_USES_PER_REFRESH = 3       # ...and so is one drawn from this many times
POOL_FETCH_MIN = 60             # candidates asked for per paid search
POOL_FETCH_MAX = 100
POOL_MAX_ENTRIES = 240          # oldest entries fall out beyond this
# A refresh that adds fewer new songs than this has exhausted the topic (a
# small artist, a narrow niche). The pool is then marked saturated and is only
# refreshed by age — otherwise "too small for the count asked" would be true
# forever and every request on that topic would pay for a search.
POOL_SATURATED_BELOW = 10
AVOID_LIST_MAX = 100            # known songs the model is told to skip

# ── resolving candidates on YouTube ──────────────────────────────────────
# A burst of searches from one home IP is the operational risk here, so the
# fan-out is small and the total per build is bounded.
RESOLVE_CONCURRENCY = 3
RESOLVE_CONSIDER = 5            # search results looked at per candidate
MIN_TRACK_S, MAX_TRACK_S = 60, 12 * 60
MAX_CONSECUTIVE_ERRORS = 4

# ── taste digest ─────────────────────────────────────────────────────────
DIGEST_TTL_S = 30 * 60
DIGEST_TOP, DIGEST_RECENT, DIGEST_MAX_LINES = 100, 100, 150
_DIGEST_LINE_CHARS = 90

QUEUE_MAX = 1000                # same bound firestore.rules puts on clients
REQUESTED_BY = "AI playlist"
CREATED_BY = "AI"
_TRACK_KEYS = ("title", "artist", "url", "thumbnail", "duration")
_NAME_MAX = 60
_WORD = re.compile(r"\w+")
_KEY_STRIP = re.compile(r"[\W_]+")


class BuildError(Exception):
    """A build that cannot produce a playlist. The message is shown to the
    user and posted to Discord, so it is always a fixed phrase."""


@dataclass(frozen=True)
class BuildOutcome:
    name: str
    tracks: int
    queued: bool


def _norm(text: str) -> str:
    return _KEY_STRIP.sub("", text.lower())


def topic_key(topic: str) -> str:
    """Pool key for a topic: 'K-Pop', 'kpop' and 'K pop' are one pool.

    Also a Firestore document id, which is why it is reduced to letters and
    digits and prefixed — nothing spoken can produce '/', '.', or `__x__`.
    """
    core = _norm(topic)[:120]
    return f"t_{core}" if core else ""


def candidate_key(title: str, artist: str) -> str:
    return f"{_norm(title)}|{_norm(artist)}"


def _tokens(text: str) -> set[str]:
    """Words worth matching on: two or more characters, or any single
    non-ASCII character (one CJK character is a word; one Latin letter is
    noise)."""
    return {
        w for w in _WORD.findall(text.lower())
        if len(w) > 1 or not w.isascii()
    }


def pick_match(candidate: Candidate, tracks: list) -> dict | None:
    """The search result that IS the candidate, or None.

    A YouTube search always returns something, so "the first result" would
    turn an invented song into whatever video ranked first. A result is
    accepted when it names the song and the artist; failing that, when the
    title alone appears in it; failing that, the FIRST result if it at least
    names the artist — which is what keeps a song listed under its Korean
    title findable from its English one, at the cost that a made-up title by
    a real artist becomes some other song by that artist.

    Streams and anything outside MIN_TRACK_S..MAX_TRACK_S are never accepted:
    an hour-long "best of" mix matches every title in it.
    """
    title_norm = _norm(candidate.title)
    title_tokens, artist_tokens = _tokens(candidate.title), _tokens(candidate.artist)
    usable: list[tuple[dict, bool, bool]] = []
    for track in tracks[:RESOLVE_CONSIDER]:
        info = track.get("info") if isinstance(track, dict) else None
        if not isinstance(info, dict) or info.get("isStream"):
            continue
        length_s = (info.get("length") or 0) // 1000
        if not MIN_TRACK_S <= length_s <= MAX_TRACK_S:
            continue
        haystack = f"{info.get('title') or ''} {info.get('author') or ''}"
        hay_tokens, hay_norm = _tokens(haystack), _norm(haystack)
        title_ok = bool(title_norm) and (
            title_norm in hay_norm
            or (bool(title_tokens) and
                len(title_tokens & hay_tokens) * 2 >= len(title_tokens))
        )
        artist_ok = bool(artist_tokens & hay_tokens)
        usable.append((track, title_ok, artist_ok))
    for track, title_ok, artist_ok in usable:
        if title_ok and artist_ok:
            return track
    for track, title_ok, _ in usable:
        if title_ok and len(title_norm) >= 4:
            return track
    if usable and usable[0][2]:
        return usable[0][0]
    return None


def clean_name(text: str) -> str:
    """A playlist name that is also a valid Firestore document id."""
    name = " ".join(text.replace("/", " ").split())[:_NAME_MAX].strip(" .")
    if name.startswith("__"):
        name = name.lstrip("_")
    return name


def unique_name(base: str, taken: list[str]) -> str:
    """`base`, or `base 2`, `base 3`… — never a name already in use.

    Compared through normalize_playlist_name, the same key a spoken
    "play playlist X" is matched with, so two names that would be
    indistinguishable by voice are never both created. This is also what
    keeps creation ADDITIVE: saving under an existing name would overwrite
    that playlist, and voice has no verb that destroys anything.
    """
    used = {normalize_playlist_name(n) for n in taken}
    if normalize_playlist_name(base) not in used:
        return base
    for n in range(2, 1000):
        name = f"{base} {n}"
        if normalize_playlist_name(name) not in used:
            return name
    return f"{base} {int(time.time())}"


def _history_track(row: object) -> dict | None:
    """A musicHistory row as a playlist track, or None if it is unusable.
    `requestedBy` is deliberately not carried over."""
    if not isinstance(row, dict):
        return None
    title, url = row.get("title"), row.get("url")
    if not isinstance(title, str) or not isinstance(url, str) or not title or not url:
        return None
    duration = row.get("duration")
    return {
        "title": title,
        "artist": row.get("artist") if isinstance(row.get("artist"), str) else "",
        "url": url,
        "thumbnail": row.get("thumbnail") if isinstance(row.get("thumbnail"), str) else "",
        "duration": duration if isinstance(duration, int) and not isinstance(duration, bool) else 0,
    }


def _pool_entries(pool: object) -> list[dict]:
    """Stored pool -> entries this code can rely on. The document is written
    only by the bot, but it is still read defensively: one malformed entry
    must not make a topic unusable forever."""
    raw = pool.get("entries") if isinstance(pool, dict) else None
    out: list[dict] = []
    for entry in raw if isinstance(raw, list) else []:
        if not isinstance(entry, dict):
            continue
        title, artist = entry.get("title"), entry.get("artist")
        if not isinstance(title, str) or not title or not isinstance(artist, str):
            continue
        track = _history_track(entry.get("track"))
        served = entry.get("served")
        out.append({
            "title": title,
            "artist": artist,
            "track": track,
            "dead": bool(entry.get("dead")) and track is None,
            "served": served if isinstance(served, int) and served >= 0 else 0,
        })
    return out


class AiPlaylistBuilder:
    def __init__(
        self, service: Any, repo: Any, curator: Any,
        *, daily_search_cap: int = 20,
        clock=time.time, rng: random.Random | None = None,
    ) -> None:
        self.service, self.repo, self.curator = service, repo, curator
        self.daily_search_cap = daily_search_cap
        self.clock = clock
        self.rng = rng or random.Random()
        self._tasks: dict[int, asyncio.Task] = {}
        self._digests: dict[str, tuple[float, list[str]]] = {}

    # ── entry point ──────────────────────────────────────────────────────

    def start(self, guild_id: int, action: Action) -> tuple[bool, str]:
        """Begin a build in the background. Returns (accepted, detail).

        One build per guild at a time: it bounds both the spend and the
        number of YouTube lookups a single server can have in flight.
        """
        running = self._tasks.get(guild_id)
        if running is not None and not running.done():
            return False, "Already creating a playlist"
        task = asyncio.get_running_loop().create_task(self._run(guild_id, action))
        self._tasks[guild_id] = task
        task.add_done_callback(lambda t: self._forget(guild_id, t))
        return True, f"Creating {self.label(action)}…"

    def _forget(self, guild_id: int, task: asyncio.Task) -> None:
        if self._tasks.get(guild_id) is task:
            del self._tasks[guild_id]

    @staticmethod
    def label(action: Action) -> str:
        if action.source == "history_top":
            return "most played playlist"
        if action.source == "history_recent":
            return "recently played playlist"
        if action.query:
            return f"{clean_name(action.query)} playlist"
        return "playlist"

    async def _run(self, guild_id: int, action: Action) -> None:
        try:
            outcome = await self.build(guild_id, action)
        except BuildError as exc:
            await self._say(guild_id, f"⚠️ AI playlist: {exc}", error=True)
            return
        except Exception as exc:  # noqa: BLE001 — never an unhandled task error
            # Type only. `action.query` is transcribed speech and several of
            # the exceptions that can land here carry it (see the INVARIANT
            # in voice_control.dispatch_all).
            log.warning("ai playlist build failed: %s", type(exc).__name__)
            await self._say(
                guild_id, "⚠️ AI playlist: something went wrong.", error=True
            )
            return
        tail = "added to the queue" if outcome.queued else "saved"
        await self._say(
            guild_id,
            f"🎶 AI playlist **{outcome.name}** — {outcome.tracks} tracks, {tail}.",
        )

    async def _say(self, guild_id: int, text: str, *, error: bool = False) -> None:
        try:
            await self.service.notifier.send(guild_id, text=text, error=error)
        except Exception:  # noqa: BLE001 — the build's result does not depend on it
            log.warning("ai playlist announcement failed to post")

    # ── the build ────────────────────────────────────────────────────────

    async def build(self, guild_id: int, action: Action) -> BuildOutcome:
        sid = str(guild_id)
        count = action.count
        if action.source in ("history_top", "history_recent"):
            tracks = await self._history_tracks(sid, action.source, count)
            base = "Most Played" if action.source == "history_top" else "Recently Played"
        else:
            tracks = await self._curated_tracks(sid, action, count)
            base = clean_name(action.query) or "For You"
        if not tracks:
            raise BuildError("no playable songs were found.")

        taken = [
            str(p.get("name") or "")
            for p in [
                *await self.repo.list_playlists(sid),
                *await self.repo.list_ai_playlists(sid),
            ]
        ]
        name = unique_name(base, taken)
        await self.repo.save_ai_playlist(sid, name, {
            "tracks": tracks,
            "createdBy": CREATED_BY,
            "topic": action.query,
            "source": action.source,
            "language": action.language,
            "requestedCount": count,
        })
        queued = await self._queue(guild_id, sid, tracks)
        return BuildOutcome(name, len(tracks), queued)

    async def _history_tracks(self, sid: str, source: str, count: int) -> list[dict]:
        fetch = (
            self.repo.music_history_top if source == "history_top"
            else self.repo.music_history_recent
        )
        # A few spare rows: an unusable one must not shorten the playlist.
        rows = await fetch(sid, count + 10)
        tracks = [t for t in (_history_track(r) for r in rows) if t]
        if not tracks:
            raise BuildError("there is no play history yet.")
        return tracks[:count]

    async def _queue(self, guild_id: int, sid: str, tracks: list[dict]) -> bool:
        """Append to the END of the queue and start playback if idle.

        Never interrupts: what is playing is only replaced by an explicit
        play verb (voice_actions.enforce_intent), and a build finishes long
        after the request that asked for it. Skipped entirely when the
        session ended while the build ran — the playlist is still saved.
        """
        state = await self.repo.get_state(sid) or {}
        if not state.get("voiceChannelId"):
            return False
        # One read for both the queue and "is anything playing": the decision
        # is made before the write, and no await sits between the write and
        # the start call (same ordering as VoiceIntentDispatcher._play).
        existing = state.get("queue")
        existing = existing if isinstance(existing, list) else []
        room = max(0, QUEUE_MAX - len(existing))
        queued = [{**t, "requestedBy": REQUESTED_BY} for t in tracks[:room]]
        if not queued:
            return False
        playing = bool(state.get("currentTrack"))
        await self.repo.update_state(sid, {"queue": [*existing, *queued]})
        if not playing:
            await self.service.play_next(guild_id)
        return True

    # ── curated sources: pool, refresh, resolve ──────────────────────────

    def _pool_key(self, sid: str, action: Action) -> str:
        key = topic_key(action.query)
        if action.source == "taste":
            # Taste pools are per server: they were chosen from ITS history.
            return f"s{sid}_{key or 't_'}"
        return key

    async def _curated_tracks(self, sid: str, action: Action, count: int) -> list[dict]:
        taste: list[str] = []
        if action.source == "taste":
            taste = await self._digest(sid)
            if not taste and not action.query:
                raise BuildError("there is no play history yet.")
        key = self._pool_key(sid, action)
        stored = await self.repo.get_topic_pool(key) if key else None
        entries = _pool_entries(stored)
        refreshed_at = stored.get("refreshedAt") if isinstance(stored, dict) else None
        uses = stored.get("uses") if isinstance(stored, dict) else None
        refreshed_at = refreshed_at if isinstance(refreshed_at, (int, float)) else 0.0
        uses = uses if isinstance(uses, int) and uses >= 0 else 0
        saturated = bool(stored.get("saturated")) if isinstance(stored, dict) else False
        now = self.clock()

        alive = sum(1 for e in entries if not e["dead"])
        wants_refresh = (
            not entries
            or now - refreshed_at > POOL_TTL_S
            or (not saturated and (
                uses >= POOL_USES_PER_REFRESH or alive < 2 * count
            ))
        )
        if wants_refresh:
            before = len(entries)
            fresh = await self._refresh(sid, action, count, taste, entries)
            if fresh is not None:
                saturated = len(fresh) - before < POOL_SATURATED_BELOW
                entries, refreshed_at, uses = fresh, now, 0
            elif not entries:
                raise BuildError("the daily AI search limit has been reached.")

        tracks = await self._draw(entries, count)
        if key:
            await self.repo.save_topic_pool(key, {
                "topic": action.query,
                "entries": entries[-POOL_MAX_ENTRIES:],
                "refreshedAt": refreshed_at,
                "uses": uses + 1,
                "saturated": saturated,
            })
        return tracks

    async def _refresh(
        self, sid: str, action: Action, count: int,
        taste: list[str], entries: list[dict],
    ) -> list[dict] | None:
        """One paid search, merged into `entries`. None when it could not
        run or failed — the caller then draws from what it already has, if
        anything."""
        day = datetime.datetime.fromtimestamp(
            self.clock(), datetime.UTC
        ).strftime("%Y-%m-%d")
        usage = await self.repo.get_ai_usage(sid) or {}
        spent = usage.get("searches") if usage.get("day") == day else 0
        spent = spent if isinstance(spent, int) and spent >= 0 else 0
        if spent >= self.daily_search_cap:
            return None

        want = min(POOL_FETCH_MAX, max(POOL_FETCH_MIN, 2 * count))
        avoid = [
            f"{e['artist']} - {e['title']}".strip(" -")
            for e in entries[-AVOID_LIST_MAX:]
        ]
        try:
            result = await self.curator.curate(
                action.query, want=want, language=action.language,
                taste=taste, avoid=avoid,
            )
        except CuratorSpentError as exc:
            # Billed, though nothing usable came back.
            await self.repo.set_ai_usage(sid, day, spent + max(1, exc.searches))
            log.warning("ai playlist curation failed (%s)", exc)
            if entries:
                return None
            raise BuildError("the song search failed. Try again.") from exc
        except CuratorError as exc:
            # Transcript-safe by construction: CuratorError messages carry a
            # status, an exception TYPE, or a fixed string.
            log.warning("ai playlist curation failed (%s)", exc)
            if entries:
                return None
            raise BuildError("the song search failed. Try again.") from exc
        # Floor of 1: a call that answered was a call that searched
        # (tool_choice is "required"), whatever the response reported.
        await self.repo.set_ai_usage(sid, day, spent + max(1, result.searches))

        known = {candidate_key(e["title"], e["artist"]) for e in entries}
        merged = list(entries)
        for cand in result.candidates:
            ckey = candidate_key(cand.title, cand.artist)
            if ckey in known or looks_like_link(cand.search_text):
                continue
            known.add(ckey)
            merged.append({
                "title": cand.title, "artist": cand.artist,
                "track": None, "dead": False, "served": 0,
            })
        return merged

    async def _draw(self, entries: list[dict], count: int) -> list[dict]:
        """Pick `count` playable tracks from the pool, least-served first.

        Mutates `entries` in place — a resolved track is remembered so the
        next draw needs no YouTube search for it, a candidate with no
        acceptable result is marked dead, and each chosen entry's `served`
        goes up so the NEXT playlist on this topic prefers the others.
        """
        order = [e for e in entries if not e["dead"]]
        self.rng.shuffle(order)
        order.sort(key=lambda e: e["served"])   # stable: ties stay shuffled

        chosen: list[dict] = []
        seen_urls: set[str] = set()

        def take(entry: dict) -> None:
            track = entry["track"]
            if track and track["url"] not in seen_urls and len(chosen) < count:
                seen_urls.add(track["url"])
                chosen.append({k: track.get(k, "") for k in _TRACK_KEYS})
                entry["served"] += 1

        lookups_left = 2 * count + 10
        errors_in_a_row = 0
        position = 0
        while len(chosen) < count and position < len(order):
            batch: list[dict] = []
            while (
                position < len(order)
                and len(batch) < RESOLVE_CONCURRENCY
                and len(chosen) + len(batch) < count
            ):
                entry = order[position]
                position += 1
                if entry["track"]:
                    take(entry)
                elif lookups_left > 0:
                    lookups_left -= 1
                    batch.append(entry)
            if not batch:
                # The scan above only stops short of a full batch at the end
                # of the pool or once enough tracks are chosen.
                break
            results = await asyncio.gather(
                *(self._resolve(e) for e in batch), return_exceptions=True
            )
            for entry, result in zip(batch, results, strict=True):
                if isinstance(result, BaseException):
                    errors_in_a_row += 1
                    continue
                errors_in_a_row = 0
                if result is None:
                    entry["dead"] = True
                else:
                    entry["track"] = result
                    take(entry)
            if errors_in_a_row >= MAX_CONSECUTIVE_ERRORS:
                # Lavalink (or YouTube behind it) is failing, not the songs.
                # Stop asking rather than mark a whole pool dead.
                break
        return chosen

    async def _resolve(self, entry: dict) -> dict | None:
        """One candidate -> track data, or None when nothing acceptable came
        back. Raises on a transport fault, which is NOT evidence about the
        song."""
        candidate = Candidate(entry["title"], entry["artist"])
        result = await self.service.resolve(candidate.search_text)
        if result.unsupported or not result.tracks:
            return None
        match = pick_match(candidate, result.tracks)
        if match is None:
            return None
        info = match.get("info") or {}
        url = info.get("uri") or ""
        if not url:
            return None
        identifier = info.get("identifier") or ""
        thumbnail = info.get("artworkUrl") or (
            f"https://img.youtube.com/vi/{identifier}/mqdefault.jpg" if identifier else ""
        )
        return {
            "title": info.get("title") or entry["title"],
            "artist": info.get("author") or entry["artist"],
            "url": url,
            "thumbnail": thumbnail,
            "duration": (info.get("length") or 0) // 1000,
        }

    # ── taste digest ─────────────────────────────────────────────────────

    async def _digest(self, sid: str) -> list[str]:
        """The server's listening history as 'Artist - Title' lines: its most
        played tracks, then its most recent ones.

        Built in code and held in memory for DIGEST_TTL_S, so the text is
        byte-identical between rebuilds. NO requester names and no ids — only
        what was played — because this text leaves for a third-party API.
        """
        cached = self._digests.get(sid)
        now = self.clock()
        if cached and now - cached[0] < DIGEST_TTL_S:
            return cached[1]
        rows = [
            *await self.repo.music_history_top(sid, DIGEST_TOP),
            *await self.repo.music_history_recent(sid, DIGEST_RECENT),
        ]
        lines: list[str] = []
        seen: set[str] = set()
        for row in rows:
            track = _history_track(row)
            if track is None:
                continue
            key = candidate_key(track["title"], track["artist"])
            if key in seen:
                continue
            seen.add(key)
            line = f"{track['artist']} - {track['title']}".strip(" -")
            lines.append(" ".join(line.split())[:_DIGEST_LINE_CHARS])
            if len(lines) == DIGEST_MAX_LINES:
                break
        self._digests[sid] = (now, lines)
        return lines
