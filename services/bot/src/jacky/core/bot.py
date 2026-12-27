"""JackyBot: dependency wiring and lifecycle. Everything is constructed here
and handed to the cogs/service as attributes — no globals, no import-time
side effects, so tests can build the graph with fakes."""

import logging
from typing import Any

import aiohttp
import discord
import firebase_admin
from discord.ext import commands
from firebase_admin import credentials, firestore

from jacky.audio.node import LavalinkNode
from jacky.audio.player import PlayerService
from jacky.audio.provider import SingleNodeProvider
from jacky.catalog import open_catalog
from jacky.commands.embeds import error_embed, now_playing_embed, success_embed
from jacky.config import Settings
from jacky.core.health import build_app, start_health_server
from jacky.feedback import FeedbackButton, FeedbackHandler, PlaylistButton, playlist_view, view_for
from jacky.state.listener import ServerDocListener
from jacky.state.repository import ServerRepository
from jacky.state.summon import SummonWatcher

log = logging.getLogger("jacky.bot")

BOT_PREFIX = "j!"

EXTENSIONS = [
    "jacky.commands.activation",
    "jacky.commands.playback",
    "jacky.commands.library",
    "jacky.commands.status",
]


def dashboard_origins(settings: Settings) -> set[str]:
    """Origins the dashboard is served from, for the web voice route's CORS
    check: the configured WEB_APP_URL, plus the two addresses Firebase
    Hosting gives every project whether or not a custom domain is set."""
    origins = {settings.web_app_url.rstrip("/")}
    try:
        project = firebase_admin.get_app().project_id
    except ValueError:      # no Firebase app (tests)
        project = None
    if project:
        origins |= {f"https://{project}.web.app", f"https://{project}.firebaseapp.com"}
    return origins


class ChannelNotifier:
    """Routes PlayerService notifications to the guild's session text channel."""

    def __init__(self, bot: "JackyBot") -> None:
        self.bot = bot

    async def send(
        self,
        guild_id: int,
        *,
        text: str | None = None,
        track: dict | None = None,
        embed: "discord.Embed | None" = None,
        error: bool = False,
        text_channel_id: str | None = None,
        playlist: str = "",
    ) -> bool:
        """Post to the guild's session text channel. Returns whether it
        actually posted — callers that exist only to announce need to know,
        and every existing caller is free to ignore it."""
        try:
            if text_channel_id is None:
                state = await self.bot.repo.get_state(str(guild_id)) or {}
                text_channel_id = state.get("textChannelId")
            channel = (
                self.bot.get_channel(int(text_channel_id))
                if text_channel_id
                else None
            )
            if channel is None:
                # Fall back to where the bot IS. A session born from the deck
                # or the web has no invoking text channel (begin_session keeps
                # the prior one, None on a server never j!-started), and a
                # stored id can outlive the channel it names — but the bot is
                # standing in a voice channel, and a voice channel carries its
                # own text chat (Messageable since discord.py 2.x). Posting
                # there answers "which channel does a deck-born session
                # announce into": the session's location, not a guess.
                guild = self.bot.get_guild(int(guild_id))
                voice = guild.voice_client if guild else None
                channel = voice.channel if voice else None
            if channel is None:
                return False
            view = None
            if embed is None:
                if track is not None:
                    embed = now_playing_embed(track)
                    # 👍 / 👎 under the track (jacky/feedback.py). None
                    # without a catalog, and the post is then as it was.
                    view = await view_for(self.bot, guild_id, track)
                elif error:
                    embed = error_embed(text or "")
                else:
                    embed = success_embed(text or "")
                if playlist and getattr(self.bot, "feedback", None) is not None:
                    view = playlist_view(playlist)      # "Good match?" 👍 / 👎
            if view is not None:
                await channel.send(embed=embed, view=view)
            else:
                await channel.send(embed=embed)
            return True
        except Exception as exc:  # noqa: BLE001 — notifications are best-effort
            log.debug("notify failed for guild %s: %s", guild_id, exc)
            return False


class JackyBot(commands.Bot):
    def __init__(self, settings: Settings) -> None:
        intents = discord.Intents.default()
        intents.message_content = True
        intents.voice_states = True
        super().__init__(command_prefix=BOT_PREFIX, intents=intents)
        self.settings = settings

        cred = credentials.Certificate(settings.firebase_credentials)
        firebase_admin.initialize_app(cred)
        db = firestore.client(database_id=settings.firestore_database)
        self.repo = ServerRepository(db)
        # The track catalog (jacky/catalog). None when no path is set or the
        # file cannot be opened: the bot then looks every song up afresh.
        self.catalog = open_catalog(settings.catalog_path)
        # The map of its songs, for members (jacky/state/catalog_map.py): set
        # with the routes that hand it out, kept up by the catalog's worker.
        self.catalog_map = None
        # What a press of 👍 / 👎 under "Now Playing" is handed to.
        self.feedback = FeedbackHandler(self.catalog) if self.catalog else None

        self.http_session: aiohttp.ClientSession | None = None
        self.node: LavalinkNode | None = None
        self.node_provider: SingleNodeProvider | None = None
        self.service: PlayerService | None = None
        self.token_store = None  # set in setup_hook when OAuth is configured
        self._health_runner = None

    async def setup_hook(self) -> None:
        self.http_session = aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=30)
        )
        self.node = LavalinkNode(
            self.http_session,
            self.settings.lavalink_host,
            self.settings.lavalink_port,
            self.settings.lavalink_password,
            user_id=self.user.id,
        )
        self.node_provider = SingleNodeProvider(self.node)
        self.service = PlayerService(
            self,
            self.node_provider,
            self.repo,
            self.settings,
            ChannelNotifier(self),
            listener_factory=lambda gid: ServerDocListener(
                self, self.repo, self.service, str(gid)
            ),
            catalog=self.catalog,
        )
        self.node.on_ready = self.service.on_node_ready
        self.node.on_player_update = self.service.on_player_update
        self.node.on_track_start = self.service.on_track_start
        self.node.on_track_end = self.service.on_track_end
        self.node.on_track_exception = self.service.on_track_exception
        self.node.on_voice_ws_closed = self.service.on_voice_ws_closed
        self.node.on_stats = self.service.on_stats
        self.node.start()

        if getattr(self, "feedback", None) is not None:
            # Registered once, by pattern: a button under a post from before
            # a restart still reaches its handler.
            self.add_dynamic_items(FeedbackButton, PlaylistButton)

        for ext in EXTENSIONS:
            await self.load_extension(ext)
        self.summon_watcher = SummonWatcher(self, self.repo, self.service)
        self.summon_watcher.start()
        health_app = build_app(self, self.service)
        self.token_store = None
        if self.settings.discord_client_id and self.settings.discord_client_secret:
            from jacky.announce import Announcer
            from jacky.api.auth_routes import register_auth_routes
            from jacky.api.control import (
                _MEMBER_LOOKUP_ERRORS,
                register_control_routes,
            )
            from jacky.api.oauth import DiscordOAuth
            from jacky.api.ratelimit import SlidingWindow
            from jacky.api.tokens import TokenStore

            oauth = DiscordOAuth(
                self.http_session,
                self.settings.discord_client_id,
                self.settings.discord_client_secret,
                f"{self.settings.public_control_url}/control/auth/callback",
            )
            self.token_store = TokenStore(self.repo)

            async def member_gate(user_id: str) -> bool:
                # Activated-guild membership: cache first, REST fallback.
                # Runs once per sign-in, so per-guild REST calls are fine.
                for guild in self.guilds:
                    if not await self.repo.is_activated(str(guild.id)):
                        continue
                    if guild.get_member(int(user_id)):
                        return True
                    try:
                        await guild.fetch_member(int(user_id))
                        return True
                    except _MEMBER_LOOKUP_ERRORS:
                        continue
                return False

            register_auth_routes(
                health_app, oauth=oauth, token_store=self.token_store,
                member_gate=member_gate,
                web_origins=dashboard_origins(self.settings),
            )
            # ONE Announcer, built OUTSIDE the OpenAI guard: a voice-off bot
            # still has a working Post to Discord key. Handed to BOTH the
            # route and the voice dispatcher so the 10 s window is shared.
            announcer = Announcer(self.service, self)
            transcriber = None
            interpreter = None
            voice_dispatcher = None
            if self.settings.openai_api_key:
                from jacky.api.transcribe import OpenAITranscriber
                from jacky.api.voice_llm import LlmIntentInterpreter
                from jacky.voice_control import VoiceIntentDispatcher

                transcriber = OpenAITranscriber(
                    self.http_session,
                    self.settings.openai_api_key,
                    self.settings.openai_stt_model,
                )
                # Reuses OPENAI_API_KEY — no new credential. Without this the
                # route silently degrades to the fallback grammar parser.
                interpreter = LlmIntentInterpreter(
                    self.http_session,
                    self.settings.openai_api_key,
                    self.settings.openai_intent_model,
                )
                # AI playlists ride on the voice key and the same key. The
                # curator is the only component that pays for web searches;
                # the builder is what rations them.
                from jacky.ai_playlist import AiPlaylistBuilder
                from jacky.api.catalog_models import RequestParser
                from jacky.api.playlist_curator import OpenAIPlaylistCurator
                from jacky.api.request_reader import RequestReader
                from jacky.api.song_facts import ItunesFacts

                playlist_builder = AiPlaylistBuilder(
                    self.service, self.repo,
                    OpenAIPlaylistCurator(
                        self.http_session,
                        self.settings.openai_api_key,
                        self.settings.openai_playlist_model,
                    ),
                    daily_search_cap=self.settings.ai_playlist_daily_searches,
                    models=self.settings.ai_playlist_models,
                    librarian=self._librarian(),
                    # One small call per request, on the model that already
                    # classifies the voice commands.
                    reader=RequestReader(
                        self.http_session,
                        self.settings.openai_api_key,
                        self.settings.openai_intent_model,
                    ),
                    # What the songs must be, read from all the user's words,
                    # and where their release dates are confirmed.
                    parser=RequestParser(
                        self.http_session,
                        self.settings.openai_api_key,
                        self.settings.openai_intent_model,
                    ),
                    facts=ItunesFacts(self.http_session),
                )
                voice_dispatcher = VoiceIntentDispatcher(
                    self.service, self.repo, announcer, playlist_builder
                )
            listing = song_map = suggestions = None
            if getattr(self, "catalog", None) is not None:
                from jacky.state.catalog_map import CatalogMap
                from jacky.state.catalog_tracks import CatalogListing
                from jacky.state.suggestions import Suggestions

                listing = CatalogListing(self.catalog)
                self.catalog_map = song_map = CatalogMap(
                    self.catalog, self.settings.openai_embedding_model
                )
                suggestions = Suggestions(
                    self.repo, self.catalog, self.settings.openai_embedding_model,
                    areas=lambda: song_map.regions,
                )
            register_control_routes(
                health_app, bot=self, service=self.service,
                token_store=self.token_store, limiter=SlidingWindow(),
                transcriber=transcriber, interpreter=interpreter,
                voice_dispatcher=voice_dispatcher, announcer=announcer,
                web_origins=dashboard_origins(self.settings),
                web_voice_daily_limit=self.settings.web_voice_daily_limit,
                catalog_listing=listing, catalog_map=song_map,
                suggestions=suggestions,
            )
        self._health_runner = await start_health_server(
            self, self.service, self.settings.health_port, app=health_app
        )
        self._start_catalog_worker()
        if self.catalog is not None:
            stats = await self.catalog.stats()
            log.info(
                "track catalog: %d songs (%d playable, %d described), "
                "%d links confirmed, %d rejected",
                stats.get("tracks", 0), stats.get("playable", 0),
                stats.get("enriched", 0), stats.get("confirmed", 0),
                stats.get("rejected", 0),
            )

    def _librarian(self) -> Any:
        """What answers a playlist request from the catalog before a web
        search is paid for — or None, and every build searches as before."""
        catalog = getattr(self, "catalog", None)
        key = self.settings.openai_api_key
        if catalog is None or not key or not self.settings.catalog_first:
            return None
        from jacky.api.catalog_models import Embedder, PlaylistPicker, RequestParser
        from jacky.catalog.librarian import Librarian

        model = self.settings.openai_intent_model
        return Librarian(
            catalog,
            RequestParser(self.http_session, key, model),
            PlaylistPicker(self.http_session, key, model),
            Embedder(self.http_session, key, self.settings.openai_embedding_model),
            plays=self._most_played,
        )

    async def _most_played(self, server_id: str) -> dict[str, int]:
        """{link: times} of the server's hundred most played songs."""
        return {
            row["url"]: row["playCount"]
            for row in await self.repo.music_history_top(server_id, 100)
            if isinstance(row.get("url"), str) and isinstance(row.get("playCount"), int)
        }

    def _start_catalog_worker(self) -> None:
        """The catalog's background jobs (jacky/catalog/worker.py): finding
        links for songs known by name, reading the configured charts,
        searching for new releases, and describing what arrives. Each needs
        only what it uses — the two that call a model need OPENAI_API_KEY —
        and with no catalog there is nothing to run."""
        self.catalog_worker = None
        catalog = getattr(self, "catalog", None)
        if catalog is None:
            return
        from jacky.catalog.grow import Grower
        from jacky.catalog.worker import CatalogWorker

        settings, key, curator = self.settings, self.settings.openai_api_key, None
        jobs: dict = {}
        enricher = None
        if key:
            from jacky.api.catalog_models import Embedder, TrackTagger
            from jacky.api.playlist_curator import OpenAIPlaylistCurator
            from jacky.api.song_facts import ItunesFacts
            from jacky.catalog.enrich import Enricher

            curator = OpenAIPlaylistCurator(
                self.http_session, key, settings.openai_playlist_model
            )
            enricher = Enricher(
                catalog, ItunesFacts(self.http_session),
                TrackTagger(self.http_session, key, settings.openai_intent_model),
                Embedder(self.http_session, key, settings.openai_embedding_model),
            )
            jobs["describe"] = enricher.job
        from jacky.state.catalog_jobs import CatalogRunWatcher, JobRuns
        from jacky.state.grow_keywords import GrowKeywordWatcher, GrowStatusPublisher

        grower = Grower(
            catalog, self.service, curator,
            playlists=settings.catalog_grow_playlists,
            keywords=settings.catalog_grow_keywords,
            keyword_every_s=settings.catalog_grow_interval_hours * 3600,
            daily_searches=settings.catalog_grow_daily_searches,
            find_links=settings.catalog_find_links,
        )
        jobs.update(grower.jobs())
        # What the session dashboards show of all this, and the keywords
        # people add there (jacky/state/grow_keywords.py).
        publisher = GrowStatusPublisher(
            self.repo, catalog, grower,
            interval_hours=settings.catalog_grow_interval_hours,
        )
        jobs["publish-status"] = publisher.job
        # Only where the dashboard can ask for it: working it out is not free.
        if getattr(self, "catalog_map", None) is not None:
            jobs["song-map"] = self.catalog_map.job
        self.catalog_worker = CatalogWorker(jobs)
        self.grow_keywords = GrowKeywordWatcher(
            self, self.repo, grower, self.catalog_worker
        )
        publisher.watcher = self.grow_keywords
        # "Run now" on the dashboards: one button per job this bot has.
        runs = {
            name: run for name, run in {
                "grow-playlists": grower.playlists_now,
                "grow-keywords": grower.keywords_now,
                "find-links": grower.links_now,
                "describe": enricher.run_now if enricher else None,
            }.items() if name in jobs
        }
        self.catalog_runs = CatalogRunWatcher(
            self, self.repo, JobRuns(self.repo, self.catalog_worker, runs)
        )
        self.catalog_runs.start()
        self.grow_keywords.start()
        self.catalog_worker.start()

    async def on_ready(self) -> None:
        log.info("Jacky Music online as %s (%d guilds)", self.user, len(self.guilds))
        try:
            await self.node.wait_ready(timeout=60)
        except TimeoutError:
            log.error("Lavalink not ready within 60s — convergence deferred to node ready")
        await self.service.converge_on_startup()

    async def on_command_error(self, ctx: commands.Context, error: Exception) -> None:
        if isinstance(error, (commands.CommandNotFound, commands.CheckFailure)):
            return
        if isinstance(error, commands.CommandInvokeError):
            log.error("command error in %s: %s", ctx.command, error.original,
                      exc_info=error.original)
            try:
                await ctx.send(embed=error_embed(f"Error: `{error.original}`"))
            except Exception:  # noqa: BLE001
                pass
            return
        log.error("command error in %s: %s", ctx.command, error)

    async def close(self) -> None:
        if getattr(self, "summon_watcher", None):
            self.summon_watcher.stop()
        if getattr(self, "grow_keywords", None):
            self.grow_keywords.stop()
        if getattr(self, "catalog_runs", None):
            self.catalog_runs.stop()
        if getattr(self, "catalog_worker", None):
            await self.catalog_worker.stop()
        if self._health_runner:
            await self._health_runner.cleanup()
        if self.node:
            await self.node.close()
        await super().close()
        if self.http_session:
            await self.http_session.close()
        if getattr(self, "catalog", None):
            self.catalog.close()
