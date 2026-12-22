"""Describe the catalog's songs: when they came out, what they sound like.

A song enters the catalog as a title and an artist. To answer "upbeat K-pop
from the last two years" it has to be more than that, so each track is
described once, in three steps:

1. FACTS from a music store (api/song_facts.py): release date, the store's
   genre, length. Dates come from here because they have to be right.
2. TAGS from a model (api/catalog_models.TrackTagger): genres and moods from
   a fixed vocabulary, the language sung, a sentence or two on how it sounds
   and what it is about, and — only when the store had no date — a year the
   model is sure of.
3. An EMBEDDING of the resulting description (Embedder), for requests whose
   mood no tag names.

It runs in the background, a small batch at a time, and never in the way of
anything: a track that is not described yet is simply not offered when the
catalog is asked for songs, and its lookups and playback are unaffected.
When descriptions get better (store.DESCRIPTION_VERSION), tracks that have
an old one get a new one the same way, after all new tracks — steps 2 and 3
only, because what the store said has not changed. Each step is optional — with no store answer a track is still tagged; with
no embedding it is still found by its tags and its dates.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from jacky.api.catalog_models import TAG_BATCH, ModelError, ModelRefused
from jacky.api.song_facts import StoreBusy
from jacky.catalog.grow import NotDone, counted
from jacky.catalog.store import pack_vector

log = logging.getLogger("jacky.enrich")

# Seconds between two songs' store lookups. The API allows roughly twenty
# requests a minute, and a song may take two (one per storefront).
STORE_PAUSE_S = 6.0
# How long to stay away once the store says "too many requests".
STORE_BUSY_PAUSE_S = 20 * 60
# The same, when OpenAI refuses the account (no credit, rate limit, bad key).
MODEL_REFUSED_PAUSE_S = 20 * 60
# How soon the background loop comes back: at once while there is a backlog,
# otherwise after a pause (a look at an empty queue is one cheap query).
BACKLOG_PAUSE_S = 5
IDLE_PAUSE_S = 2 * 60


def card(track: dict) -> str:
    """A track's facts and tags as one line of text. It is embedded, and so
    is `about`, SEPARATELY: mixed into one text, the sentences drown the
    tags, and a request for city pop finds less city pop (evals/)."""
    parts = [f"{track.get('title', '')} by {track.get('artist', '')}"]
    if track.get("year"):
        parts.append(str(track["year"]))
    if track.get("genres"):
        parts.append("Genres: " + ", ".join(track["genres"]))
    if track.get("moods"):
        parts.append("Mood: " + ", ".join(track["moods"]))
    if track.get("language"):
        parts.append(f"Language: {track['language']}")
    return ". ".join(parts)


class Enricher:
    def __init__(
        self, catalog: Any, facts: Any, tagger: Any, embedder: Any = None,
        *, sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.catalog, self.facts = catalog, facts
        self.tagger, self.embedder = tagger, embedder
        self.sleep = sleep

    async def run_once(self, limit: int = TAG_BATCH) -> int:
        """Describe up to `limit` pending tracks. Returns how many are now
        described. Never raises — except StoreBusy, when the store asked for
        fewer requests, and ModelRefused, when the model's account was
        refused: then nothing is saved and no attempt is counted, so the
        same tracks are described when it is asked again later. (Counted,
        an evening without credit would write off the whole catalog.)"""
        tracks = await self.catalog.pending_enrichment(min(limit, TAG_BATCH))
        if not tracks:
            return 0

        found: list[dict | None] = []
        asked = False
        for track in tracks:
            facts = None
            if self.facts is not None and not track.get("again"):
                if asked:
                    await self.sleep(STORE_PAUSE_S)
                asked = True
                try:
                    facts = await self.facts.lookup(track["title"], track["artist"])
                except StoreBusy:
                    raise
                except Exception as exc:  # noqa: BLE001 — optional step
                    log.warning("store lookup failed: %s", type(exc).__name__)
            found.append(facts.as_dict() if facts else None)

        try:
            tags = await self.tagger.tag([
                {**track, **{k: v for k, v in (facts or {}).items() if v}}
                for track, facts in zip(tracks, found, strict=True)
            ])
        except ModelRefused:
            raise
        except ModelError as exc:
            # Nothing is described, but each attempt is counted: an outage
            # must not have the same batch retried forever.
            log.warning("track tagging failed (%s)", exc)
            tags = {}

        # Store facts last: where both name a year, the store's is the one
        # described (and stored — see Catalog.save_enrichment). So does a
        # year the track already had. A track described before that is not
        # recognised this time keeps what it has, its embedding included.
        described = [
            {**track, **{k: v for k, v in tags[i].items() if v},
             **({"year": track["year"]} if track.get("year") else {}),
             **{k: v for k, v in (found[i] or {}).items() if v}}
            for i, track in enumerate(tracks)
            if i in tags and (tags[i].get("known", True) or not track.get("again"))
        ]
        wanted = {t["id"] for t in described} if self.embedder is not None else set()
        vectors: list[list[float]] = []
        about_for: dict[int, list[float]] = {}
        if described and self.embedder is not None:
            try:
                told = [t for t in described if t.get("about")]
                vectors = await self.embedder.embed(
                    [card(t) for t in described] + [t["about"] for t in told]
                )
                about_for = {
                    t["id"]: v
                    for t, v in zip(told, vectors[len(described):], strict=True)
                }
            except ModelError as exc:
                log.warning("track embedding failed (%s)", exc)
        vector_for = {
            t["id"]: v for t, v in zip(described, vectors, strict=False)
        }

        done = 0
        for i, track in enumerate(tracks):
            vector, about = vector_for.get(track["id"]), about_for.get(track["id"])
            await self.catalog.save_enrichment(
                track["id"], facts=found[i], tags=tags.get(i),
                embedding=pack_vector(vector) if vector else None,
                about_embedding=pack_vector(about) if about else None,
                embed_model=getattr(self.embedder, "model", "") if vector else "",
                complete=vector is not None or track["id"] not in wanted,
            )
            done += i in tags
        return done

    async def run_now(self) -> str:
        """One batch, because someone asked for it."""
        if not await self.catalog.pending_enrichment(1):
            return "Every song that can be described already is."
        try:
            done = await self.run_once()
        except StoreBusy as exc:
            raise NotDone(
                "The music store asked for fewer requests. Try again in 20 minutes."
            ) from exc
        except ModelRefused as exc:
            raise NotDone(
                "OpenAI refused the request: the account may be out of credit "
                "or over its limit. No song was skipped; try again later."
            ) from exc
        if not done:
            raise NotDone("No song could be described this time. Try again later.")
        return f"Described {counted(done, 'song')}."

    async def job(self) -> float:
        """One pass, for the background loop (catalog/worker.py)."""
        try:
            done = await self.run_once()
        except StoreBusy:
            log.warning("the music store asked for fewer requests: pausing descriptions")
            return STORE_BUSY_PAUSE_S
        except ModelRefused as exc:
            log.warning("%s — check the OpenAI account: pausing descriptions", exc)
            return MODEL_REFUSED_PAUSE_S
        if done:
            log.info("described %d catalog tracks", done)
        return BACKLOG_PAUSE_S if done >= TAG_BATCH else IDLE_PAUSE_S
