"""Playback orchestration: queue advancement, session lifecycle, recovery.

Design boundaries (spec §3.1):
- Firestore first, then Lavalink — containers hold only caches (ADR-0003).
- NO watchdog code lives here. The guardian owns failure detection; this
  service only reacts to events it receives (track end, node ready) and to
  explicit user/dashboard commands.
- Recovery is convergence, not choreography: on bot start or on a
  non-resumed Lavalink session, state is rebuilt from Firestore and the
  cached voice payload, then playback is re-issued at the estimated position.
"""

import asyncio
import datetime
import logging
import time
from datetime import timezone
from typing import Any

from jacky.audio.finder import SongFinder
from jacky.audio.models import LoadResult, is_url, to_identifier, to_track_data
from jacky.audio.node import NodeError
from jacky.audio.provider import NodeProvider
from jacky.audio.stats import AudioStats, classify_frame_loss
from jacky.state.repository import ServerRepository, generate_session_code
from jacky.state.track_feedback import publish_track_feedback
from jacky.state.untrusted import as_discord_id, as_volume, shape

log = logging.getLogger("jacky.player")

PLAY_NEXT_MAX_RETRIES = 5      # unplayable-track fallthroughs per chain
FAIL_WINDOW_SECONDS = 60.0     # rolling window for the failure breaker
FAIL_THRESHOLD = 3             # failures in window -> stop auto-advance
SEARCH_ATTEMPTS = 3
SEARCH_RETRY_DELAY = 2.0
# Lavalink's label for a failure that is expected and final for the track
# itself (removed, private, blocked in this country). Asking again cannot
# change the answer, so these are never retried.
PERMANENT_SEVERITY = "common"


class PlayerService:
    def __init__(
        self,
        bot: Any,
        provider: NodeProvider,
        repo: ServerRepository,
        settings: Any,
        notifier: Any,
        listener_factory: Any = None,
        catalog: Any = None,
    ) -> None:
        self.bot = bot
        self.provider = provider
        self.repo = repo
        self.settings = settings
        self.notifier = notifier
        self.listener_factory = listener_factory

        self.listeners: dict[int, Any] = {}
        self.history_buffer: dict[int, list] = {}
        self.session_start: dict[int, datetime.datetime] = {}
        self.positions: dict[int, dict] = {}  # guild -> last playerUpdate state (cache)
        self.playing: dict[int, bool] = {}    # bot's own belief, fed to /health for F6
        self.track_ids: dict[int, str] = {}   # guild -> playing track id (F6 track-awareness)
        self.audio_stats: AudioStats | None = None  # latest Lavalink frame stats (cache)
        self.idle_tasks: dict[int, asyncio.Task] = {}
        self.empty_channel_tasks: dict[int, asyncio.Task] = {}
        self._stopping: set[int] = set()
        self._resetting: set[int] = set()
        self._advancing: set[int] = set()
        self._failures: dict[int, list[float]] = {}
        self._last_recovery: dict[int, float] = {}
        self._last_reconcile: dict[int, float] = {}
        # Retry-once bookkeeping for a track whose playback failed
        # (_retry_failed_track). All of it is a cache: losing it on a restart
        # costs at most one extra retry.
        self._retried: dict[int, tuple] = {}         # guild -> the play already retried
        self._last_exception: dict[int, str] = {}    # guild -> severity of its last failure
        self._issued_position: dict[int, int] = {}   # guild -> position of the last play sent
        self._position_fresh: dict[int, bool] = {}   # guild -> positions[] is this track's
        self._began: dict[int, float] = {}           # guild -> when its track began to sound
        self.search_retry_delay = SEARCH_RETRY_DELAY  # tests dial this to 0
        self.finder = SongFinder(self.search)
        # jacky.catalog.Catalog, or None. Optional everywhere it is used:
        # with none, every lookup is a search, as it always was.
        self.catalog = catalog
        self.recovery_settle_delay = 2.0              # tests dial this to 0
        self.reconcile_interval = 30.0                # tests dial this to 0

    # ── helpers ──────────────────────────────────────────────────────────

    def _voice(self, guild_id: int):
        guild = self.bot.get_guild(guild_id)
        return guild.voice_client if guild else None

    def _record_failure(self, guild_id: int) -> int:
        now = time.monotonic()
        entries = self._failures.setdefault(guild_id, [])
        entries.append(now)
        self._failures[guild_id] = [t for t in entries if t >= now - FAIL_WINDOW_SECONDS]
        return len(self._failures[guild_id])

    def _clear_failures(self, guild_id: int) -> None:
        self._failures.pop(guild_id, None)

    async def resolve(self, query: str) -> LoadResult:
        """Search or load a user-supplied query. A link outside the allowlist
        (audio/models.py) comes back as an `unsupported` result with no
        tracks, and the node is never asked — so every caller that handles
        "no results" already handles a refused link without raising."""
        identifier = to_identifier(query)
        if identifier is None:
            return LoadResult(kind="unsupported")
        node = self.provider.node_for(0)
        return await node.load_tracks(identifier)

    async def search(self, text: str, *, music: bool = False) -> LoadResult:
        """One text search: YouTube Music (songs) when `music`, else YouTube
        (videos). A link is never searched for — it comes back `unsupported`
        with the node not asked, whatever it points at."""
        if is_url(text):
            return LoadResult(kind="unsupported")
        identifier = to_identifier(text, search="ytmsearch" if music else "ytsearch")
        if identifier is None:
            return LoadResult(kind="unsupported")
        node = self.provider.node_for(0)
        return await node.load_tracks(identifier)

    async def resolve_play(self, query: str) -> LoadResult:
        """Like `resolve`, for a request to PLAY something rather than to
        list results: for plain text, the track to play comes FIRST in the
        result — the song's own recording where one can be told apart from
        its covers, live clips and dance practices (audio/finder.py). Links
        behave exactly as in `resolve`.

        With a catalog, the answer given to the same words before is loaded
        straight from its link (no search), and a link people marked as the
        wrong version is never the answer."""
        if not isinstance(query, str) or is_url(query):
            return await self.resolve(query)
        catalog = self.catalog
        blocked: set[str] = set()
        if catalog is not None:
            known = await catalog.query_url(query)
            if known:
                try:
                    result = await self.resolve(known)
                except Exception as exc:  # noqa: BLE001 — fall back to searching
                    log.warning("remembered link failed to load: %s", type(exc).__name__)
                else:
                    if result.tracks:
                        return result
            blocked = await catalog.rejected()
        result, found = await self.finder.find_query_match(query, blocked=blocked)
        if catalog is not None and found is not None:
            await catalog.remember_query(query, to_track_data(found.track), found)
        return result

    async def find_song(self, title: str, artist: str) -> tuple[dict, str] | None:
        """The recording of `title` by `artist` as (track data, the ground it
        was chosen on), or None when nothing can be trusted to be it. Raises
        on a transport fault, which is not evidence about the song.

        Track data is title/artist/url/thumbnail/duration. With a catalog,
        a song found before is answered from it without a search (ground
        "remembered"), a song recently looked for in vain is not looked for
        again, and whatever a search settles is filed for next time."""
        catalog = self.catalog
        blocked: set[str] = set()
        if catalog is not None:
            known = await catalog.known_track(title, artist)
            if known is not None:
                return known, "remembered"
            if await catalog.is_dead(title, artist):
                return None
            blocked = await catalog.rejected()
        found = await self.finder.find_candidate(title, artist, blocked=blocked)
        if found is None:
            if catalog is not None:
                await catalog.mark_dead(title, artist)
            return None
        track = to_track_data(found.track)
        track.pop("requestedBy", None)
        if not track["url"]:
            return None
        if catalog is not None:
            await catalog.remember(title, artist, track, found)
        return track, found.how

    @staticmethod
    def _identifiers_for(td: dict) -> list[str]:
        """What may be asked of Lavalink to re-resolve stored track data, in
        order: the stored link, then a title+artist text search.

        `td` comes from the server document or a saved playlist, both
        writable by web clients, so its `url` is no more trusted than a typed
        one. When that link is refused the title stands in for it ONLY as
        plain search text — a title that is itself a link is not followed,
        whatever it points at — and a track with nothing left to ask for is
        unresolvable (an empty list).
        """
        def text(key: str) -> str:
            value = td.get(key)
            return value if isinstance(value, str) else ""

        url, title = text("url"), text("title")
        if url and to_identifier(url) is None:
            if is_url(title):
                return []
            url = ""
        primary = url or title
        fallback = f"{title} {text('artist')}".strip()
        candidates = (
            to_identifier(primary) if primary else None,
            to_identifier(fallback) if fallback else None,
        )
        return [identifier for identifier in candidates if identifier is not None]

    async def _resolve_track_data(self, guild_id: int, td: dict) -> dict | None:
        """URL first, then title+artist text search; 3 attempts with backoff."""
        identifiers = self._identifiers_for(td)
        if not identifiers:
            # No backoff: retrying cannot make a refused link loadable, and
            # the sleeps would only stall the queue behind it. Returning None
            # is the ordinary "could not find it" path the callers handle.
            log.warning(
                "track in guild %s has no link or title that may be loaded; "
                "treating it as unresolvable", guild_id,
            )
            return None
        node = self.provider.node_for(guild_id)
        for attempt in range(SEARCH_ATTEMPTS):
            if attempt:
                await asyncio.sleep(self.search_retry_delay)
            try:
                for identifier in identifiers:
                    result = await node.load_tracks(identifier)
                    if result.tracks:
                        return result.first
            except Exception as exc:  # noqa: BLE001 — retried, then counted by caller
                log.warning(
                    "resolve attempt %d/%d for '%s' in guild %s: %s",
                    attempt + 1, SEARCH_ATTEMPTS, td.get("title"), guild_id, exc,
                )
        return None

    async def _issue_play(
        self, guild_id: int, encoded: str, *, position_ms: int = 0
    ) -> bool:
        node = self.provider.node_for(guild_id)
        state = await self.repo.get_state(str(guild_id)) or {}
        payload: dict = {
            "track": {"encoded": encoded},
            "position": position_ms,
            # `volume` sits in a client-writable document. This runs for
            # EVERY play attempt, so one junk value raising here would stop
            # all playback in the guild until someone rewrote the field.
            "volume": as_volume(state.get("volume")),
            "paused": False,
        }
        try:
            await node.update_player(guild_id, payload)
        except NodeError as exc:
            log.error("play rejected for guild %s: %s", guild_id, exc)
            return False
        self._issued_position[guild_id] = position_ms
        return True

    def web_voice_url(self) -> str | None:
        """Where the dashboard's Listen button sends its clips, or None when
        the button should not be offered (no voice key, or switched off).

        Published in the server document rather than baked into the
        dashboard build, so the two can never disagree about the address —
        and safely: clients cannot write this field (firestore.rules lists
        the fields they may change, and this is not one), so nobody in a
        session can point other people's microphones somewhere else.
        """
        settings = self.settings
        if not getattr(settings, "openai_api_key", ""):
            return None
        if getattr(settings, "web_voice_daily_limit", 0) <= 0:
            return None
        base = getattr(settings, "public_control_url", "")
        return f"{base}/control/web-voice" if base else None

    def members_url(self) -> str | None:
        """Where the dashboard's members-only sections are served
        (api/members.py), or None when nobody could sign in to them.
        Published here for the reasons web_voice_url gives: a sign-in token
        is sent to it, and no client can write this field."""
        settings = self.settings
        if not (getattr(settings, "discord_client_id", "")
                and getattr(settings, "discord_client_secret", "")):
            return None
        base = getattr(settings, "public_control_url", "")
        return f"{base}/control/members" if base else None

    def web_voice_models(self) -> list[str]:
        """The model tiers the Listen button may offer, cheapest first.
        Published beside the address for the same reason: the dashboard
        shows what THIS bot will honour, and clients cannot edit it."""
        if self.web_voice_url() is None:
            return []
        models = getattr(self.settings, "ai_playlist_models", None)
        return list(models) if isinstance(models, dict) else []

    # ── session lifecycle ────────────────────────────────────────────────

    async def begin_session(
        self, guild: Any, voice_channel: Any, text_channel: Any = None
    ) -> str:
        """Open a fresh session. text_channel is None for web summons — the
        previous session's text channel (if any) is kept for announcements."""
        sid = str(guild.id)
        await self.repo.init_state(sid)
        prior = await self.repo.get_state(sid) or {}
        code = generate_session_code()
        await self.repo.set_session_code(sid, code)
        await self._set_nickname(guild.id, code)
        text_channel_id = (
            str(text_channel.id) if text_channel else prior.get("textChannelId")
        )
        await self.repo.update_state(sid, {
            "voiceChannelId": str(voice_channel.id),
            "voiceChannelName": voice_channel.name,
            "textChannelId": text_channel_id,
            "knownVoiceChannels": self._remember_channel(prior, voice_channel),
            "queue": [],
            "currentTrack": None,
            "isPlaying": False,
            "isPaused": False,
            "serverName": guild.name,
            "serverIcon": str(guild.icon.url) if guild.icon else "",
            "webVoiceUrl": self.web_voice_url(),
            "webVoiceModels": self.web_voice_models(),
            "membersUrl": self.members_url(),
        })
        self.history_buffer[guild.id] = []
        self.session_start[guild.id] = datetime.datetime.now(timezone.utc)
        self.start_listener(guild.id)
        return code

    @staticmethod
    def _remember_channel(prior: dict, voice_channel: Any, cap: int = 5) -> list:
        """Most-recent-first list of visited voice channels (dashboard summon)."""
        entry = {"id": str(voice_channel.id), "name": voice_channel.name}
        rest = [
            c for c in prior.get("knownVoiceChannels", [])
            if c.get("id") != entry["id"]
        ]
        return [entry, *rest][:cap]

    async def handle_summon(self, guild_id: int, channel_id: str) -> None:
        """Web-dashboard summon (FUTURE #2): join the requested voice channel
        and open a session, then clear the request marker. Only honored for
        activated servers; ignored when a session is already live."""
        sid = str(guild_id)
        try:
            if not await self.repo.is_activated(sid):
                log.warning("summon ignored: server %s not activated", sid)
                return
            guild = self.bot.get_guild(guild_id)
            # The id was written by a web client. The watcher validates it,
            # but this is where it is used, so it is not trusted here either.
            wanted = as_discord_id(channel_id)
            channel = guild.get_channel(wanted) if guild and wanted is not None else None
            if channel is None or not hasattr(channel, "connect"):
                # A validated id is only digits and safe to print; anything
                # else is described, not quoted.
                log.warning(
                    "summon ignored: channel %s not found in %s",
                    wanted if wanted is not None else f"({shape(channel_id)})", sid,
                )
                return
            if self._voice(guild_id):
                log.info("summon ignored: session already active in %s", sid)
                return
            from jacky.audio.voice import LavalinkVoiceClient

            await channel.connect(cls=LavalinkVoiceClient)
            code = await self.begin_session(guild, channel)
            await self.notifier.send(
                guild_id,
                text=f"🎵 Summoned to **{channel.name}** from the web dashboard — "
                     f"session code `{code}`.",
            )
            log.info("summoned to %s in guild %s (code %s)", channel.name, sid, code)
        finally:
            await self.repo.update_state(sid, {"summonRequest": None})

    def start_listener(self, guild_id: int) -> None:
        if self.listener_factory and guild_id not in self.listeners:
            listener = self.listener_factory(guild_id)
            listener.start()
            self.listeners[guild_id] = listener

    def stop_listener(self, guild_id: int) -> None:
        listener = self.listeners.pop(guild_id, None)
        if listener:
            try:
                listener.stop()
            except Exception as exc:  # noqa: BLE001 — teardown must not abort teardown
                log.warning("listener stop failed for guild %s: %s", guild_id, exc)

    async def teardown_session(
        self,
        guild_id: int,
        *,
        requeue_current: bool = False,
        clear_queue: bool = False,
        disconnect: bool = True,
        extra_state: dict | None = None,
        message: str | None = None,
    ) -> None:
        """The one exit path: every way a session ends funnels through here."""
        sid = str(guild_id)
        self._stopping.add(guild_id)
        try:
            self.stop_listener(guild_id)
            await self.save_session_history(guild_id)
            await self.repo.invalidate_session_code(sid)
            state = await self.repo.get_state(sid) or {}
            updates: dict = {
                "isPlaying": False,
                "isPaused": False,
                "currentTrack": None,
                "voiceChannelId": None,
                "voiceChannelName": None,
                "textChannelId": None,
            }
            if clear_queue:
                updates["queue"] = []
            elif requeue_current and state.get("currentTrack"):
                current = state["currentTrack"]
                queue_item = {k: v for k, v in current.items()
                              if k not in ("startedAt", "seekPosition")}
                updates["queue"] = [queue_item] + state.get("queue", [])
            if extra_state:
                updates.update(extra_state)
            await self.repo.update_state(sid, updates)
            self.cancel_idle_timer(guild_id)
            self.cancel_empty_channel_timer(guild_id)
            self.positions.pop(guild_id, None)
            self.playing.pop(guild_id, None)
            self.track_ids.pop(guild_id, None)
            self._last_recovery.pop(guild_id, None)
            self._last_reconcile.pop(guild_id, None)
            self._clear_failures(guild_id)
            if disconnect:
                voice = self._voice(guild_id)
                if voice:
                    try:
                        await voice.disconnect(force=True)
                    except Exception as exc:  # noqa: BLE001
                        log.warning("disconnect failed for guild %s: %s", guild_id, exc)
            await self._set_nickname(guild_id, None)
            if message:
                await self.notifier.send(guild_id, text=message,
                                         text_channel_id=state.get("textChannelId"))
        finally:
            self._stopping.discard(guild_id)

    async def reset_session(self, guild_id: int, *, reason: str = "manual reset") -> bool:
        """Force-rebuild the voice session in place (dashboard Reset button /
        j!reset): disconnect, rejoin the same channel, resume the queue. The
        web session survives — sessionCode, text channel, and listener are
        all kept; only the voice route and player are rebuilt."""
        if guild_id in self._resetting:
            return False
        sid = str(guild_id)
        state = await self.repo.get_state(sid) or {}
        # Client-writable: a junk id is "no voice channel", not an exception.
        channel_id = as_discord_id(state.get("voiceChannelId"))
        guild = self.bot.get_guild(guild_id)
        channel = guild.get_channel(channel_id) if guild and channel_id is not None else None
        if channel is None:
            log.warning("reset for guild %s ignored: no voice channel", guild_id)
            return False

        self._resetting.add(guild_id)
        try:
            log.warning("resetting session for guild %s (%s)", guild_id, reason)
            # Requeue the interrupted track so nothing is lost.
            updates: dict = {"isPlaying": False, "isPaused": False, "currentTrack": None}
            current = state.get("currentTrack")
            if current:
                queue_item = {k: v for k, v in current.items()
                              if k not in ("startedAt", "seekPosition")}
                updates["queue"] = [queue_item] + state.get("queue", [])
            await self.repo.update_state(sid, updates)

            voice = self._voice(guild_id)
            if voice:
                try:
                    await voice.disconnect(force=True)
                except Exception as exc:  # noqa: BLE001
                    log.warning("reset disconnect failed for guild %s: %s", guild_id, exc)
            self.positions.pop(guild_id, None)
            self.playing.pop(guild_id, None)
            self._clear_failures(guild_id)
            await asyncio.sleep(self.recovery_settle_delay / 2)  # let Discord process the leave

            from jacky.audio.voice import LavalinkVoiceClient

            await channel.connect(cls=LavalinkVoiceClient)
            await self.play_next(guild_id)
            await self.notifier.send(
                guild_id, text="🔁 Session reset — rejoined voice and resumed the queue."
            )
            return True
        except Exception as exc:  # noqa: BLE001 — surfaced, session left recoverable
            log.error("reset failed for guild %s: %s", guild_id, exc)
            await self.notifier.send(
                guild_id,
                text="⚠️ Reset failed to rejoin voice — run `j!start` to reconnect. "
                     "Your queue is preserved.",
                error=True,
            )
            return False
        finally:
            self._resetting.discard(guild_id)

    async def _set_nickname(self, guild_id: int, code: str | None) -> None:
        guild = self.bot.get_guild(guild_id)
        if not guild or not getattr(guild, "me", None):
            return
        try:
            await guild.me.edit(nick=f"Jacky Music · {code}" if code else None)
        except Exception as exc:  # noqa: BLE001 — nickname is a nice-to-have
            log.debug("nickname update failed for guild %s: %s", guild_id, exc)

    async def save_session_history(self, guild_id: int) -> None:
        tracks = self.history_buffer.pop(guild_id, [])
        started = self.session_start.pop(guild_id, None)
        if tracks and started:
            session_id = started.strftime("%Y%m%d-%H%M%S")
            await self.repo.save_history(
                str(guild_id), session_id, tracks,
                started.isoformat(), datetime.datetime.now(timezone.utc).isoformat(),
            )

    # ── playback ─────────────────────────────────────────────────────────

    async def start_current_track(self, guild_id: int, track: dict, td: dict) -> bool:
        """Persist td as currentTrack (Firestore FIRST), then instruct Lavalink."""
        sid = str(guild_id)
        td = dict(td)
        td["startedAt"] = datetime.datetime.now(timezone.utc).isoformat()
        await self.repo.set_current_track(sid, td)
        self._remember_played(guild_id, td)
        await self.repo.log_music(sid, {k: td.get(k, "") for k in
                                        ("title", "artist", "url", "thumbnail",
                                         "duration", "requestedBy")})
        if self.catalog is not None:
            await self.catalog.note_play(sid, td)
        ok = await self._issue_play(guild_id, track["encoded"])
        if ok:
            await self.repo.update_state(sid, {"isPlaying": True})
            self.playing[guild_id] = True
            self.cancel_idle_timer(guild_id)
            self._clear_failures(guild_id)
            # A new play gets its own retry.
            self._retried.pop(guild_id, None)
            # After the play is issued, so the audio never waits for it:
            # what the dashboard needs to show 👍 / 👎 next to this track.
            await publish_track_feedback(self, sid, td.get("url"))
        else:
            await self.repo.set_current_track(sid, None)
        return ok

    def _remember_played(self, guild_id: int, td: dict) -> None:
        if guild_id not in self.history_buffer:
            self.history_buffer[guild_id] = []
            self.session_start[guild_id] = datetime.datetime.now(timezone.utc)
        self.history_buffer[guild_id].append(
            {**td, "playedAt": datetime.datetime.now(timezone.utc).isoformat()}
        )

    async def play_next(self, guild_id: int, _depth: int = 0) -> None:
        # Concurrency guard: a stale TrackEnd arriving mid-advance must not
        # spawn a second chain that double-pops the queue.
        if _depth == 0:
            if guild_id in self._advancing:
                return
            self._advancing.add(guild_id)
        try:
            await self._play_next_inner(guild_id, _depth)
        finally:
            if _depth == 0:
                self._advancing.discard(guild_id)

    async def _play_next_inner(self, guild_id: int, _depth: int) -> None:
        sid = str(guild_id)
        if _depth >= PLAY_NEXT_MAX_RETRIES:
            await self.repo.set_current_track(sid, None)
            await self.repo.update_state(sid, {"isPlaying": False})
            await self.notifier.send(
                guild_id,
                text="⚠️ Skipped several unplayable tracks in a row — stopping auto-advance.",
                error=True,
            )
            self.start_idle_timer(guild_id)
            return

        td = await self.repo.pop_next_track(sid)
        # Queue items are written by web clients, and the rules can cap the
        # list's length but cannot look inside its items. Anything that is
        # not a non-empty track dict is discarded here: a falsy one must not
        # read as "queue is empty" while real tracks wait behind it, and a
        # truthy one must not raise inside a Lavalink event handler. Each
        # pass removes one item, so this ends with the queue.
        while not (isinstance(td, dict) and td):
            if not await self.repo.get_queue(sid):
                td = None
                break
            td = await self.repo.pop_next_track(sid)
        if not td:
            await self.repo.set_current_track(sid, None)
            await self.repo.update_state(sid, {"isPlaying": False})
            self.start_idle_timer(guild_id)
            return

        track = await self._resolve_track_data(guild_id, td)
        if track is None:
            fails = self._record_failure(guild_id)
            if fails >= FAIL_THRESHOLD:
                # Likely a source outage (F1/F2/F3): put the track back and
                # halt instead of burning the queue. The guardian's canary
                # sees the same failure and classifies/alerts it.
                queue = await self.repo.get_queue(sid)
                await self.repo.update_state(sid, {
                    "queue": [td] + queue, "isPlaying": False, "currentTrack": None,
                })
                await self.notifier.send(
                    guild_id,
                    text="⚠️ Tracks are failing to load — pausing auto-advance. "
                         "Your queue is saved; try `j!play` in a minute.",
                    error=True,
                )
                return
            await self.notifier.send(
                guild_id, text=f"Could not find: {td.get('title', '?')}", error=True
            )
            await self._play_next_inner(guild_id, _depth + 1)
            return

        td = {**td, **to_track_data(track, td.get("requestedBy", ""))}
        ok = await self.start_current_track(guild_id, track, td)
        if ok:
            state = await self.repo.get_state(sid) or {}
            if state.get("discordNotify", True):
                await self.notifier.send(guild_id, track=td)
            return

        self._record_failure(guild_id)
        await self._play_next_inner(guild_id, _depth + 1)

    async def skip(self, guild_id: int) -> None:
        node = self.provider.node_for(guild_id)
        # Stopping emits TrackEndEvent(stopped) -> on_track_end advances.
        await node.update_player(guild_id, {"track": {"encoded": None}})

    async def pause(self, guild_id: int, paused: bool) -> None:
        node = self.provider.node_for(guild_id)
        await node.update_player(guild_id, {"paused": paused})
        await self.repo.update_state(str(guild_id), {"isPaused": paused})
        self.playing[guild_id] = not paused

    async def set_volume(self, guild_id: int, volume: int) -> int:
        volume = max(0, min(100, volume))
        node = self.provider.node_for(guild_id)
        await node.update_player(guild_id, {"volume": volume})
        await self.repo.update_state(str(guild_id), {"volume": volume})
        return volume

    async def seek(self, guild_id: int, seconds: int) -> None:
        node = self.provider.node_for(guild_id)
        await node.update_player(guild_id, {"position": int(seconds) * 1000})
        # As if it was started there: the last report is of the place before.
        self._issued_position[guild_id] = int(seconds) * 1000
        self._began[guild_id] = time.monotonic()
        self._position_fresh[guild_id] = False

    async def cycle_loop_mode(self, guild_id: int) -> str:
        sid = str(guild_id)
        state = await self.repo.get_state(sid) or {}
        cycle = {"off": "track", "track": "queue", "queue": "off"}
        new_mode = cycle.get(state.get("loopMode", "off"), "track")
        await self.repo.update_state(sid, {"loopMode": new_mode})
        return new_mode

    # ── node events ──────────────────────────────────────────────────────

    async def on_track_start(self, guild_id: int, track: dict) -> None:
        self.cancel_idle_timer(guild_id)
        # What positions[] holds now was reported for the previous track, and
        # any failure on record belongs to it too.
        self._position_fresh[guild_id] = False
        self._began[guild_id] = time.monotonic()
        self._last_exception.pop(guild_id, None)
        identifier = (track.get("info") or {}).get("identifier")
        if identifier:
            self.track_ids[guild_id] = identifier

    async def on_track_end(self, guild_id: int, reason: str) -> None:
        self.playing[guild_id] = False
        if guild_id in self._stopping:
            return
        reason = reason.lower()
        if reason in ("replaced", "cleanup"):
            return
        sid = str(guild_id)
        state = await self.repo.get_state(sid)
        if not state:
            return

        if reason == "loadfailed" and await self._retry_failed_track(guild_id, state):
            return

        loop_mode = state.get("loopMode", "off")
        current = state.get("currentTrack")
        await self._note_end(guild_id, current, reason)
        if loop_mode == "track" and current and reason == "finished":
            track = await self._resolve_track_data(guild_id, current)
            if track and await self.start_current_track(guild_id, track, current):
                return
        elif loop_mode == "queue" and current:
            await self.repo.add_to_queue(sid, {
                k: current.get(k, "") for k in
                ("title", "artist", "url", "thumbnail", "duration", "requestedBy")
            })
        await self.play_next(guild_id)

    async def _note_end(self, guild_id: int, current: object, reason: str) -> None:
        """Tell the catalog how a track ended: played through, or skipped
        and how far in. A failed load says nothing about whether people
        wanted the track, so it is not reported."""
        if self.catalog is None or reason not in ("finished", "stopped"):
            return
        url = current.get("url") if isinstance(current, dict) else None
        if not isinstance(url, str) or not url:
            return
        await self.catalog.note_end(
            str(guild_id), url, finished=reason == "finished",
            position_s=self._heard_s(guild_id),
        )

    def _heard_s(self, guild_id: int) -> int | None:
        """How far into the track the player is, in seconds. None when nobody
        knows: after a restart, until Lavalink reports for the first time. A
        guess of 0 would make a skip there look like one of a song that
        nobody wanted to hear."""
        if self._position_fresh.get(guild_id):
            position = (self.positions.get(guild_id) or {}).get("position")
            if isinstance(position, int) and not isinstance(position, bool):
                return position // 1000
        # The first report comes some seconds into a track.
        began = self._began.get(guild_id)
        if began is None:
            return None
        return self._issued_position.get(guild_id, 0) // 1000 + int(time.monotonic() - began)

    async def on_track_exception(self, guild_id: int, payload: dict) -> None:
        message = ((payload.get("exception") or {}).get("message")
                   or payload.get("type", "unknown"))
        log.warning("track exception in guild %s: %s", guild_id, message)
        severity = (payload.get("exception") or {}).get("severity")
        if isinstance(severity, str):
            self._last_exception[guild_id] = severity.lower()
        if payload.get("type") == "TrackStuckEvent":
            # Stuck tracks emit no TrackEndEvent on their own — force one.
            try:
                await self.skip(guild_id)
            except NodeError as exc:
                log.error("stuck-track skip failed for guild %s: %s", guild_id, exc)

    async def _retry_failed_track(self, guild_id: int, state: dict) -> bool:
        """Give a track whose playback failed one more try, from where it
        stopped, before the queue moves on. True when the retry was sent.

        Lavalink ends a track with `loadFailed` for a removed video and for a
        stream that merely stalled, and the listener hears both as a skip. A
        stalled or refused stream usually plays when asked for again — the
        retry gets a fresh stream address — so only a failure that is still
        there the second time moves the queue on (2026-12-14..20: ten tracks
        were skipped this way, none of them unplayable).

        Once per play, never for a failure Lavalink marks as permanent, and
        only while the track is still the one the server document says is
        playing. Everything else falls through to the ordinary advance.
        """
        severity = self._last_exception.pop(guild_id, None)
        current = state.get("currentTrack")
        if not isinstance(current, dict) or not current or not state.get("isPlaying"):
            return False
        if severity == PERMANENT_SEVERITY:
            return False
        # `startedAt` is written once per play (start_current_track), and a
        # retry does not rewrite it — so it tells a second failure of this
        # play from the first failure of a later play of the same track.
        play = (current.get("url"), current.get("startedAt"))
        if guild_id in self._retried and self._retried[guild_id] == play:
            return False
        self._retried[guild_id] = play

        position_ms = self._retry_position(guild_id)
        track = await self._resolve_track_data(guild_id, current)
        if track is None:
            return False
        log.warning(
            "playback of '%s' failed in guild %s; retrying once at %dms",
            current.get("title"), guild_id, position_ms,
        )
        if not await self._issue_play(guild_id, track["encoded"], position_ms=position_ms):
            return False
        self.playing[guild_id] = True
        if state.get("isPaused", False):
            try:
                await self.pause(guild_id, True)
            except NodeError:
                pass
        return True

    def _retry_position(self, guild_id: int) -> int:
        """Where the failed track had got to: the last position Lavalink
        reported for THIS track, or — when it failed before reporting one —
        the position it was started at. Never the previous track's."""
        if self._position_fresh.get(guild_id):
            position = (self.positions.get(guild_id) or {}).get("position")
            if isinstance(position, int) and not isinstance(position, bool) and position >= 0:
                return position
        return self._issued_position.get(guild_id, 0)

    async def on_player_update(self, guild_id: int, state: dict) -> None:
        self.positions[guild_id] = state
        self._position_fresh[guild_id] = True
        await self._reconcile_if_wedged(guild_id, state)

    async def on_stats(self, stats: AudioStats) -> None:
        """Keep the latest frame-statistics sample for /health and j!status,
        and say so once when it shows real loss.

        The sample is node-wide, so there is nothing per-guild to name — and
        nothing here may: counts and the verdict only, never a guild or a
        track. No action is taken; the guardian owns detection and response.
        """
        self.audio_stats = stats
        loss = classify_frame_loss(stats)
        if loss:
            log.warning(
                "audio frame loss %.1f%% (%s): sent=%d nulled=%d deficit=%d playing=%d",
                loss.ratio * 100, loss.label,
                stats.sent, stats.nulled, stats.deficit, stats.playing_players,
            )

    async def _reconcile_if_wedged(self, guild_id: int, position_state: dict) -> None:
        """Self-heal the contradictory doc state `isPlaying && !currentTrack`.

        It arises when a restart/flap interrupts the gap between clearing the
        current track and starting the next one. Nothing else ever repairs
        it, and it wedges the dashboard (play/skip diffs no-op against it).
        Firestore is only read when the local caches already look idle, at
        most once per reconcile_interval per guild.
        """
        if (
            not position_state.get("connected")
            or self.playing.get(guild_id)
            or guild_id in self._advancing
            or guild_id in self._stopping
        ):
            return
        now = time.monotonic()
        if now - self._last_reconcile.get(guild_id, 0.0) < self.reconcile_interval:
            return
        self._last_reconcile[guild_id] = now
        state = await self.repo.get_state(str(guild_id)) or {}
        if state.get("isPlaying") and not state.get("currentTrack") and state.get("queue"):
            log.warning(
                "reconciling wedged state for guild %s: isPlaying with no "
                "currentTrack and %d queued — starting the queue",
                guild_id, len(state.get("queue", [])),
            )
            await self.play_next(guild_id)

    async def on_voice_ws_closed(self, guild_id: int, payload: dict) -> None:
        code = payload.get("code")
        log.warning(
            "voice websocket closed for guild %s: code=%s reason=%r byRemote=%s",
            guild_id, code, payload.get("reason"), payload.get("byRemote"),
        )
        await self.recover_playback(guild_id, f"voice ws closed ({code})")

    async def recover_playback(self, guild_id: int, reason: str) -> None:
        """Voice-route flap recovery: re-issue the current track at the last
        known position after Discord migrates/kills the voice connection.
        Debounced — endpoint change and WS-close usually arrive together."""
        if guild_id in self._stopping:
            return
        now = time.monotonic()
        if now - self._last_recovery.get(guild_id, 0.0) < 15.0:
            return
        self._last_recovery[guild_id] = now

        state = await self.repo.get_state(str(guild_id)) or {}
        current = state.get("currentTrack")
        if not current or not state.get("isPlaying"):
            return
        log.warning("recovering playback for guild %s (%s)", guild_id, reason)
        await asyncio.sleep(self.recovery_settle_delay)  # let the new route settle
        position_ms = (self.positions.get(guild_id) or {}).get("position")
        await self.resume_track(
            guild_id, current,
            paused=state.get("isPaused", False),
            position_ms=position_ms,
        )

    async def on_node_ready(self, resumed: bool) -> None:
        if resumed:
            log.info("Lavalink session resumed — players intact")
            return
        log.warning("Lavalink session is NEW — re-priming voice and playback")
        for guild in list(self.bot.guilds):
            voice = getattr(guild, "voice_client", None)
            if voice is None:
                continue
            asyncio.get_running_loop().create_task(self._reprime_guild(guild.id, voice))

    async def _reprime_guild(self, guild_id: int, voice: Any) -> None:
        """After a non-resumed Lavalink restart: cached voice payload + replay."""
        try:
            if not await voice.resend_voice():
                log.warning("no cached voice payload for guild %s; skipping", guild_id)
                return
            state = await self.repo.get_state(str(guild_id)) or {}
            current = state.get("currentTrack")
            if current and state.get("isPlaying"):
                await self.resume_track(guild_id, current, paused=state.get("isPaused", False))
        except Exception as exc:  # noqa: BLE001 — per-guild recovery must not cascade
            log.error("re-prime failed for guild %s: %s", guild_id, exc)

    async def resume_track(
        self, guild_id: int, td: dict, *, paused: bool = False,
        position_ms: int | None = None,
    ) -> bool:
        """Play td at position_ms, or the position estimated from startedAt."""
        track = await self._resolve_track_data(guild_id, td)
        if track is None:
            await self.play_next(guild_id)
            return False
        if position_ms is None:
            position_ms = 0
            started_at = td.get("startedAt")
            if started_at:
                try:
                    dt = datetime.datetime.fromisoformat(started_at)
                    elapsed = (datetime.datetime.now(timezone.utc) - dt).total_seconds()
                    position_ms = int(max(0.0, elapsed) * 1000)
                # TypeError: startedAt is client-writable, so it may not be a
                # string at all — or may parse to a NAIVE time, which cannot
                # be subtracted from an aware one. Either way: from the start.
                except (TypeError, ValueError):
                    pass
        ok = await self._issue_play(guild_id, track["encoded"], position_ms=position_ms)
        if ok and paused:
            try:
                await self.pause(guild_id, True)
            except NodeError:
                pass
        if ok:
            log.info("resumed '%s' at %dms for guild %s", td.get("title"), position_ms, guild_id)
            # A resumed track is still the playing track: the dashboard's
            # 👍 / 👎 must not disappear because the bot restarted.
            await publish_track_feedback(self, str(guild_id), td.get("url"))
        else:
            await self.play_next(guild_id)
        return ok

    # ── startup convergence (crash-only recovery) ────────────────────────

    async def converge_on_startup(self) -> None:
        """Rebuild every live session from Firestore after a bot restart."""
        try:
            server_ids = await self.repo.active_server_ids()
        except Exception as exc:  # noqa: BLE001 — startup must not crash-loop on F8
            log.error("startup convergence: cannot list servers: %s", exc)
            return
        for sid in server_ids:
            try:
                await self._converge_server(sid)
            except Exception as exc:  # noqa: BLE001
                log.error("startup convergence failed for %s: %s", sid, exc)

    async def _converge_server(self, sid: str) -> None:
        from jacky.audio.voice import LavalinkVoiceClient

        # `sid` is a document id from the servers collection, where anyone
        # can create a document under any name; `voiceChannelId` is a field
        # anyone can write. Neither may be converted on trust.
        guild_id = as_discord_id(sid)
        if guild_id is None:
            log.warning(
                "convergence: skipping a server document whose id is not a "
                "guild id (%s)", shape(sid),
            )
            return
        state = await self.repo.get_state(sid) or {}
        guild = self.bot.get_guild(guild_id)
        channel_id = as_discord_id(state.get("voiceChannelId"))
        # A junk channel id falls through to the "stale session" branch below,
        # exactly like a channel that no longer exists.
        channel = guild.get_channel(channel_id) if guild and channel_id is not None else None
        humans = [m for m in channel.members if not m.bot] if channel else []
        if not channel or not humans:
            log.info("convergence: session for %s is stale (channel gone/empty) — clearing", sid)
            await self.teardown_session(guild_id, requeue_current=True, disconnect=False)
            return
        log.info("convergence: re-joining %s in guild %s", channel.name, sid)
        # A session that outlived a restart keeps its document; refresh the
        # one field whose right value depends on THIS process's settings.
        await self.repo.update_state(sid, {
            "webVoiceUrl": self.web_voice_url(),
            "webVoiceModels": self.web_voice_models(),
            "membersUrl": self.members_url(),
        })
        await channel.connect(cls=LavalinkVoiceClient)
        self.start_listener(guild_id)
        await self._set_nickname(guild_id, state.get("sessionCode"))
        current = state.get("currentTrack")
        if current:
            await self.resume_track(guild_id, current, paused=state.get("isPaused", False))
        elif state.get("queue"):
            await self.play_next(guild_id)
        else:
            self.start_idle_timer(guild_id)

    # ── timers ───────────────────────────────────────────────────────────

    def start_idle_timer(self, guild_id: int) -> None:
        self.cancel_idle_timer(guild_id)
        self.idle_tasks[guild_id] = asyncio.get_running_loop().create_task(
            self._idle_disconnect(guild_id)
        )

    def cancel_idle_timer(self, guild_id: int) -> None:
        task = self.idle_tasks.pop(guild_id, None)
        if task:
            task.cancel()

    async def _idle_disconnect(self, guild_id: int) -> None:
        await asyncio.sleep(self.settings.idle_timeout_seconds)
        voice = self._voice(guild_id)
        state = await self.repo.get_state(str(guild_id)) or {}
        if not voice or state.get("isPlaying"):
            return
        minutes = self.settings.idle_timeout_seconds // 60
        await self.teardown_session(
            guild_id,
            message=f"Disconnected — no tracks queued for {minutes} minutes. Session ended.",
        )

    def start_empty_channel_timer(self, guild_id: int) -> None:
        self.cancel_empty_channel_timer(guild_id)
        self.empty_channel_tasks[guild_id] = asyncio.get_running_loop().create_task(
            self._empty_channel_disconnect(guild_id)
        )

    def cancel_empty_channel_timer(self, guild_id: int) -> None:
        task = self.empty_channel_tasks.pop(guild_id, None)
        if task:
            task.cancel()

    async def _empty_channel_disconnect(self, guild_id: int) -> None:
        await asyncio.sleep(self.settings.empty_channel_timeout_seconds)
        voice = self._voice(guild_id)
        if not voice:
            return
        channel = getattr(voice, "channel", None)
        if channel and any(not m.bot for m in channel.members):
            return  # someone came back during the countdown
        minutes = self.settings.empty_channel_timeout_seconds // 60
        await self.teardown_session(
            guild_id,
            requeue_current=True,
            message=(f"Disconnected — voice channel was empty for {minutes} minutes.\n"
                     "Queue saved. Use `j!play` or `j!start` to resume."),
        )
