"""Build a playlist from a spoken request, save it, and queue it.

Three sources (voice_actions.PLAYLIST_SOURCES):

- history_top / history_recent — the server's own play log. A Firestore read
  and nothing else: no model call, no YouTube lookup, no cost.
- web — candidates from a web-searching model call (api/playlist_curator.py),
  each resolved to a playable track through the same Lavalink search a typed
  query uses.
- taste — the same, with the server's play history given to the model as a
  taste signal. Titles and artists only: never who requested a track.

THE REQUEST IS EVERYTHING THE USER SAID, not the short topic made from it. It
is read once into conditions (_Brief: when, who, which language …), and
those are used by every step after: the catalog is asked for them, the web
search is told them, and each song is checked against them in code as it is
drawn (playlist_guard.py). A song that fails is replaced by the next
candidate. When there are not enough, songs held back and then one more
search are tried — and then the playlist is saved SHORT, saying by how much
and why. Too few songs is a result, not an error.

WHAT KEEPS THIS CHEAP is the pool. One paid search fetches far more
candidates than one playlist needs; they are kept, and the SAME request —
the same words and conditions, never merely the same topic — draws from them
for free. A pool is REFRESHED, the new candidates merged in, when it is old,
when it has been drawn from a few times, or when it is too small for the
count asked for; the least-served songs are drawn first. A request about
time (a period, "recent", the charts) has no pool at all: it is searched for
every time, and nothing an earlier search found is mixed in.

Building takes longer than a key press may wait (a web search plus dozens of
YouTube lookups), so `start` returns at once and the result is announced in
the session's text channel.

While it runs, the build narrates itself to `servers/{id}/aiBuilds/current`
(BuildProgress): which candidates it is weighing, which it is looking up right
now, and each track as it is picked. The dashboard draws that document live.
It is a report of what the build actually did, never a script for an
animation — and it is strictly best-effort: a failed progress write is
logged and the build carries on.

BEFORE anything is searched for, a topic request is READ once
(api/request_reader.py): a name speech-to-text misheard is corrected from
what this server is known to play, and the playlist is given a proper title
and a one-sentence description. The dashboard is told both what was heard
and what was understood; a reading that fails changes nothing.

What the dashboard shows of a build in progress is its STEPS
(BuildProgress.step): a short list a person can follow — what was
understood, where the songs are being looked for, each point of the model's
reasoning under its own heading, how the lookups are going. The model's raw
words are kept as each step's detail, to be opened by whoever wants them.

The same build keeps a RECORD of how the playlist was made (BuildProgress.log)
and saves it with the playlist: the web searches the model ran and the sites
they read, the model's own note on how it chose, and then every candidate in
the order it was considered — which YouTube result it was matched to and on
what grounds, or why it was passed over. That is the whole of the "thinking"
there is to show: the model's part is its searches and its note, and the rest
is this module's rules. Nothing in the record is invented after the fact.
"""

import asyncio
import contextlib
import dataclasses
import datetime
import logging
import random
import re
import secrets
import time
from dataclasses import dataclass, field
from typing import Any

from jacky.api.catalog_models import ModelError
from jacky.api.playlist_curator import (
    Candidate,
    CuratorError,
    CuratorSpentError,
    looks_like_link,
)
from jacky.api.song_facts import StoreBusy
from jacky.api.voice_actions import DEFAULT_EFFORT, EFFORTS, MODEL_TIERS, Action
from jacky.api.voice_grammar import normalize_playlist_name
from jacky.audio.match import match_candidate
from jacky.audio.match import norm as _norm
from jacky.catalog.retrieve import PlaylistQuery
from jacky.playlist_guard import (
    Guard,
    conditions_key,
    digest,
    grounded,
    mentions_time,
    spoken_window,
    vaguely_recent,
)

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
LOOKUP_PAUSE_S = 1.0            # between one handful of lookups and the next
MAX_CONSECUTIVE_ERRORS = 4

# ── checking songs against the request ───────────────────────────────────
# Release dates one build may ask the music store for. It allows about
# twenty requests a minute from one address, and a song may take two.
STORE_CHECKS_MAX = 12
STORE_CHECK_TIMEOUT_S = 6
# Candidates asked for by the one extra search a short playlist gets.
TOP_UP_MIN, TOP_UP_PER_MISSING = 20, 3

# ── taste digest ─────────────────────────────────────────────────────────
DIGEST_TTL_S = 30 * 60
DIGEST_TOP, DIGEST_RECENT, DIGEST_MAX_LINES = 100, 100, 150
_DIGEST_LINE_CHARS = 90

# ── live progress (dashboard) ────────────────────────────────────────────
PROGRESS_CANDIDATES_MAX = 24    # candidates shown floating; the rest are implied
_PROGRESS_TEXT_CHARS = 120
# The live "what the model is writing" text and its finished searches. The
# curator already bounds both; these are the document's own limits.
THINKING_MAX_CHARS = 2000
QUERIES_MAX = 6
# The steps a person follows the build by. A step's title is one line; its
# detail is the raw material behind it, shown on request.
STEPS_MAX = 18
MODEL_STEPS_MAX = 8
_STEP_TITLE_CHARS, _STEP_DETAIL_CHARS = 110, 700
# While the model is writing, the document is rewritten when a step is added
# — and otherwise only this often, to bring the newest step's detail up to
# date. Its words used to be pushed every second, faster than anyone reads.
LIVE_REFRESH_S = 4.0
# Names given to the reader as "what this server plays".
KNOWN_FROM_HISTORY, KNOWN_FROM_CATALOG = 80, 60
# The saved record: one entry per decision, so bounded by the lookups a build
# may make plus a handful of step entries.
LOG_MAX_ENTRIES = 250

QUEUE_MAX = 1000                # same bound firestore.rules puts on clients
REQUESTED_BY = "AI playlist"
CREATED_BY = "AI"
_TRACK_KEYS = ("title", "artist", "url", "thumbnail", "duration")
_NAME_MAX = 60


class BuildError(Exception):
    """A build that cannot produce a playlist. The message is shown to the
    user and posted to Discord, so it is always a fixed phrase."""


@dataclass(frozen=True)
class BuildOutcome:
    name: str
    tracks: int
    queued: bool
    # How many were asked for, and why there are fewer ("" when there are not).
    requested: int = 0
    shortfall: str = ""
    # What its 👍 / 👎 are filed under; "" when there is nowhere to file them.
    rating_key: str = ""


@dataclass
class _Brief:
    """One request, as every step of its build uses it."""

    guard: Guard
    today: str
    # The conditions, or None when nothing could read them.
    query: PlaylistQuery | None = None
    # About time: searched for anew, never from an earlier search's songs.
    fresh: bool = False
    # Where "Doesn't fit" votes on its songs are filed, and its pool ("" =
    # it has none).
    fit_key: str = ""
    pool_key: str = ""
    store_checks: int = STORE_CHECKS_MAX
    # YouTube lookups are failing: looking further is pointless.
    lookups_down: bool = False
    # Candidates weighed so far, and those already turned away, which a later
    # draw of the same build must not weigh again. By identity — and holding
    # the entry itself, so that its id is not given to another meanwhile.
    considered: int = 0
    turned_away: dict[int, dict] = field(default_factory=dict)

    def requirements(self) -> list[str]:
        rules = self.guard.rules()
        return [*rules, *(c for c in (self.query.criteria if self.query else ())
                          if c not in rules)]


def topic_key(topic: str) -> str:
    """Pool key for a topic: 'K-Pop', 'kpop' and 'K pop' are one pool.

    Also a Firestore document id, which is why it is reduced to letters and
    digits and prefixed — nothing spoken can produce '/', '.', or `__x__`.
    """
    core = _norm(topic)[:120]
    return f"t_{core}" if core else ""


def candidate_key(title: str, artist: str) -> str:
    return f"{_norm(title)}|{_norm(artist)}"


def pick_match(candidate: Candidate, tracks: list) -> dict | None:
    """The video-search result that IS the candidate, or None. See
    pick_match_explained, which also says on what grounds."""
    return pick_match_explained(candidate, tracks)[0]


def pick_match_explained(candidate: Candidate, tracks: list) -> tuple[dict | None, str]:
    """(the video-search result that IS the candidate, why) — or (None, "").

    `why` is one of "title+artist", "title" or "artist", and is what the
    playlist's build record shows next to the pick. The rules — and why a
    cover, a live clip or an hour-long mix is never the answer — are
    match_candidate's (audio/match.py).
    """
    found = match_candidate(candidate.title, candidate.artist, tracks)
    return (found.track, found.how) if found else (None, "")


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
            "reason": entry.get("reason") if isinstance(entry.get("reason"), str) else "",
            "dead": bool(entry.get("dead")) and track is None,
            "served": served if isinstance(served, int) and served >= 0 else 0,
            **{
                k: entry[k] if isinstance(entry.get(k), str) else ""
                for k in ("released", "performer", "language")
            },
        })
    return out


def _counted(outcome: BuildOutcome, noun: str) -> str:
    """"20 tracks", or "12 of 20 tracks" when it came out short."""
    of = f" of {outcome.requested}" if outcome.shortfall else ""
    return f"{outcome.tracks}{of} {noun}"


def _effort_name(value: object) -> str:
    return value if value in EFFORTS else DEFAULT_EFFORT


def _effort_rank(value: object) -> int:
    """quick < balanced < thorough. A pool saved before effort levels existed
    was searched the way "balanced" searches now."""
    return EFFORTS.index(_effort_name(value))


def _tier_rank(value: object) -> int:
    """Luna and the bot's default model share the bottom rung: both are the
    inexpensive option, and a pool one of them found does not need searching
    again just because the other was asked for. terra < sol < astra above."""
    return max(0, MODEL_TIERS.index(value)) if value in MODEL_TIERS else 0


def _brief(title: object, artist: object) -> dict:
    """A song as the progress document names it: two bounded strings."""
    def text(value: object) -> str:
        return value[:_PROGRESS_TEXT_CHARS] if isinstance(value, str) else ""
    return {"title": text(title), "artist": text(artist)}


class BuildProgress:
    """One build's live state, mirrored to servers/{id}/aiBuilds/current.

    `status` moves starting -> (searching ->) picking -> done | failed.
    "searching" appears only when a paid web search is actually running, so a
    build served from the topic pool never claims to be searching the web.

    Every field is something the build really did:
      basis        where the songs come from, as it becomes known — any of
                   "history" (the server's play log was read), "web" (a web
                   search ran for this build), "pool" (songs remembered from
                   an earlier web search). Shown as labels, live and after.
      candidates   the first songs in the order they will be considered
      thinking     the model's own words while a web search is running, as
                   it writes them (the newest end of them); `queries` are
                   the searches it has finished. Both stay as they were when
                   the search ended.
      steps        the build as a short list to follow, oldest first:
                   {key, title, detail}. The last one is what is happening
                   now. See `step`.
      title        the playlist's name-to-be, `summary` a sentence on what
                   it will hold, `heard` the topic as heard when a misheard
                   name in it was corrected (`topic` is then the corrected
                   one) — all from the reading of the request.
      considering  the songs being looked up on YouTube right now
      picked       tracks accepted so far, in playlist order
      skipped      candidates that had no acceptable match
      rejected     candidates that did not meet the request
      shortfall    why there are fewer songs than asked for, "" otherwise

    The document holds only what the finished playlist will hold anyway —
    the topic as spoken, song names, artwork links — and it is readable by
    the same people (anyone with the session code). Nothing here is logged.
    """

    def __init__(self, repo: Any, sid: str, action: Action, label: str, now: float) -> None:
        self.repo, self.sid = repo, sid
        self.data: dict = {
            # Distinguishes one build from the next in the same document, so
            # a dashboard can tell "new build" from "same build, new step".
            "id": str(int(now * 1000)),
            "status": "starting",
            "label": label,
            "topic": action.query,
            # The words of the request as they were recognised.
            "prompt": action.prompt,
            "source": action.source,
            "requestedCount": action.count,
            "effort": action.effort,
            "model": action.model if action.model in MODEL_TIERS else "",
            "searched": False,
            # The model's own summary of how it chose, once known. The
            # dashboard shows it as the bubble's last word.
            "note": "",
            "thinking": "",
            "queries": [],
            "steps": [],
            "title": "",
            "summary": "",
            "heard": "",
            "basis": [],
            "found": 0,
            "candidates": [],
            "considering": [],
            "picked": [],
            "skipped": 0,
            "rejected": 0,
            "shortfall": "",
            "name": "",
            "queued": False,
            "error": "",
        }
        # The record saved with the playlist (see the module docstring). Not
        # part of the live document: it is written once, at the end.
        self.started = now
        self.log: list[dict] = []
        # How long each stage took and what it ran on; saved with the log.
        self.timing: list[dict] = []

    @contextlib.contextmanager
    def timed(self, clock: Any, stage: str, **settings: Any) -> Any:
        """Measure one stage of the build. `settings` say what it ran on —
        `model`, `tier`, `effort`, … — and the caller may add to the entry
        it is handed while the stage runs. Stages never overlap, so their
        seconds add up to no more than the build's. Finding the songs
        happens in turns, between searches; its turns are one entry."""
        entry = {"stage": stage, "seconds": 0.0, "model": "", **settings}
        began = clock()
        try:
            yield entry
        except BaseException:
            entry["failed"] = True
            raise
        finally:
            seconds = max(0.0, clock() - began)
            if stage == "pick":
                for earlier in [e for e in self.timing if e["stage"] == stage]:
                    seconds += earlier["seconds"]
                    self.timing.remove(earlier)
            entry["seconds"] = seconds
            self.timing.append(entry)

    def timings(self) -> list[dict]:
        return [{**e, "seconds": round(e["seconds"], 1)} for e in self.timing]

    def took(self, now: float) -> str:
        """The build's time for the bot's own log. No topic, no song names."""
        parts = ", ".join(f"{e['stage']} {e['seconds']:.1f}s" for e in self.timing)
        return f"{max(0.0, now - self.started):.1f}s" + (f" ({parts})" if parts else "")

    def record(self, now: float, kind: str, **fields: Any) -> None:
        """Append one step to the playlist's build record. `t` is seconds
        since the build began."""
        if len(self.log) < LOG_MAX_ENTRIES:
            self.log.append({"t": round(max(0.0, now - self.started), 1),
                             "kind": kind, **fields})

    def based_on(self, origin: str) -> list[str]:
        """Note one more place this build's songs come from; returns the
        list so far, for the next `update`."""
        basis = self.data["basis"]
        if origin not in basis:
            basis.append(origin)
        return list(basis)

    def step(self, key: str, title: str, detail: str = "") -> None:
        """Add a step, or rewrite the one with this `key` in place. Not
        published by itself: it rides on the next `update`."""
        steps: list[dict] = self.data["steps"]
        entry = {
            "key": key,
            "title": " ".join(str(title).split())[:_STEP_TITLE_CHARS],
            "detail": str(detail).strip()[:_STEP_DETAIL_CHARS],
        }
        for index, existing in enumerate(steps):
            if existing["key"] == key:
                steps[index] = entry
                return
        if len(steps) < STEPS_MAX:
            steps.append(entry)

    def model_steps(self, points: Any) -> bool:
        """Replace the steps that are the model's own points (its reasoning
        and searches, from the curator) with `points`, where they stand in
        the list. True when the outline — the titles — changed."""
        steps: list[dict] = self.data["steps"]
        old = [s for s in steps if s["key"].startswith("m:")]
        at = next(
            (i for i, s in enumerate(steps) if s["key"].startswith("m:")), len(steps)
        )
        new: list[dict] = []
        for point in list(points or []):
            try:
                title, detail = point
            except (TypeError, ValueError):
                continue
            title = " ".join(str(title).split())[:_STEP_TITLE_CHARS]
            if title:
                new.append({
                    "title": title, "detail": str(detail).strip()[:_STEP_DETAIL_CHARS],
                })
        rest = [s for s in steps if not s["key"].startswith("m:")]
        # The newest ones, and never more than the list has room for.
        room = min(MODEL_STEPS_MAX, max(0, STEPS_MAX - len(rest)))
        new = [
            {"key": f"m:{n}", **step}
            for n, step in enumerate(new[-room:] if room else [])
        ]
        self.data["steps"] = [*rest[:at], *new, *rest[at:]]
        return [s["title"] for s in old] != [s["title"] for s in new]

    async def update(self, **patch: Any) -> None:
        """Merge `patch` and publish. Never raises: the dashboard's view of a
        build must not be able to fail the build."""
        self.data.update(patch)
        try:
            # `basis` and `steps` are mutated in place; publish copies so a
            # snapshot of this write never changes after the fact.
            await self.repo.set_ai_build(self.sid, {
                **self.data, "basis": list(self.data["basis"]),
                "steps": [dict(step) for step in self.data["steps"]],
            })
        except Exception as exc:  # noqa: BLE001 — best-effort by design
            log.warning("ai playlist progress write failed: %s", type(exc).__name__)


class AiPlaylistBuilder:
    def __init__(
        self, service: Any, repo: Any, curator: Any,
        *, daily_search_cap: int = 20, models: dict[str, str] | None = None,
        clock=time.time, rng: random.Random | None = None,
        librarian: Any = None, reader: Any = None,
        parser: Any = None, facts: Any = None,
    ) -> None:
        self.service, self.repo, self.curator = service, repo, curator
        # Reads a topic request once before it is built from
        # (jacky/api/request_reader.py): corrects a misheard name, titles
        # the playlist. None: the topic is used and named exactly as heard.
        self.reader = reader
        # Reads the user's whole words into conditions
        # (api/catalog_models.RequestParser), and looks a song's release date
        # up in a music store (api/song_facts.py). None: only a period said
        # outright is known, and only the search's own dates.
        self.parser, self.facts = parser, facts
        # Answers a request from the track catalog before a web search is
        # paid for (jacky/catalog/librarian.py). None: every build searches,
        # as before.
        self.librarian = librarian
        self.daily_search_cap = daily_search_cap
        # tier -> model id, for the tiers this deployment offers. A request
        # for a tier that is not here is served by the curator's default.
        self.models = dict(models or {})
        self.clock = clock
        self.sleep = asyncio.sleep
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
        text = f"🎶 AI playlist **{outcome.name}** — {_counted(outcome, 'tracks')}, {tail}."
        if outcome.shortfall:
            text += f"\n⚠️ It came out short. {outcome.shortfall}"
        await self._say(guild_id, text, playlist=outcome.rating_key)

    async def _say(
        self, guild_id: int, text: str, *, error: bool = False, playlist: str = "",
    ) -> None:
        """`playlist` is a playlist's rating key: the post then has 👍 / 👎."""
        try:
            await self.service.notifier.send(
                guild_id, text=text, error=error, playlist=playlist
            )
        except Exception:  # noqa: BLE001 — the build's result does not depend on it
            log.warning("ai playlist announcement failed to post")

    # ── the build ────────────────────────────────────────────────────────

    async def build(self, guild_id: int, action: Action) -> BuildOutcome:
        """Build, save and queue — publishing progress throughout, and the
        outcome (done, or failed with the same fixed phrase the channel
        gets) at the end."""
        progress = BuildProgress(
            self.repo, str(guild_id), action, self.label(action), self.clock()
        )
        if self._reads(action):
            progress.step("request", "Understanding the request")
        await progress.update()
        try:
            outcome = await self._build(guild_id, action, progress)
        except BuildError as exc:
            log.info("ai playlist stopped after %s", progress.took(self.clock()))
            progress.step("end", f"Stopped: {exc}")
            await progress.update(status="failed", considering=[], error=str(exc))
            raise
        except Exception:
            log.info("ai playlist stopped after %s", progress.took(self.clock()))
            progress.step("end", "Stopped: something went wrong.")
            await progress.update(
                status="failed", considering=[], error="something went wrong."
            )
            raise
        log.info(
            "ai playlist built in %s: %d of %d tracks",
            progress.took(self.clock()), outcome.tracks, outcome.requested,
        )
        progress.step(
            "end",
            f"Saved as “{outcome.name}” — {_counted(outcome, 'songs')}"
            + (", added to the queue" if outcome.queued else ""),
            outcome.shortfall,
        )
        await progress.update(
            status="done", considering=[], name=outcome.name, queued=outcome.queued,
            shortfall=outcome.shortfall,
        )
        return outcome

    def _reads(self, action: Action) -> bool:
        return (
            self.reader is not None and bool(action.query)
            and action.source in ("web", "taste")
        )

    async def _known_names(self, sid: str) -> list[str]:
        """Artists this server plays, then artists the catalog holds: what
        a misheard name is most likely to be. Names only — never who asked
        for a song."""
        names: list[str] = []
        for line in (await self._digest(sid))[:2 * KNOWN_FROM_HISTORY]:
            artist = line.split(" - ", 1)[0].strip() if " - " in line else ""
            if artist and artist not in names:
                names.append(artist)
            if len(names) == KNOWN_FROM_HISTORY:
                break
        if self.catalog is not None:
            for artist in await self.catalog.artist_names(KNOWN_FROM_CATALOG):
                if artist not in names:
                    names.append(artist)
        return names

    async def _understand(
        self, sid: str, action: Action, progress: BuildProgress,
    ) -> tuple[Action, str, str]:
        """Read the request once: (the action to build from — its topic
        corrected where a name was misheard — the playlist's title, "" when
        there is none, and the user's words with the same corrections made).
        Never raises: a reading that fails leaves the request exactly as
        heard."""
        if not self._reads(action):
            return action, "", action.prompt
        try:
            with progress.timed(
                self.clock, "understand", model=getattr(self.reader, "model", ""),
            ):
                reading = await self.reader.read(
                    topic=action.query, prompt=action.prompt, language=action.language,
                    known=await self._known_names(sid),
                    today=datetime.datetime.fromtimestamp(
                        self.clock(), datetime.UTC
                    ).strftime("%Y-%m-%d"),
                )
        except ModelError as exc:
            # Transcript-safe: ModelError carries a status or an exception type.
            log.warning("ai playlist request not read (%s)", exc)
            reading = None
        except Exception as exc:  # noqa: BLE001 — the build does not depend on it
            log.warning("ai playlist request not read: %s", type(exc).__name__)
            reading = None
        if reading is None:
            progress.step("request", f"Making a playlist of {clean_name(action.query)}")
            await progress.update()
            return action, "", action.prompt
        title = clean_name(reading.title)
        heard = action.query if reading.changed else ""
        progress.record(
            self.clock(), "understand", heard=action.query, topic=reading.topic,
            changed=reading.changed, title=title, summary=reading.summary,
            corrections=[{"heard": h, "meant": m} for h, m in reading.corrections],
        )
        detail = [reading.summary] if reading.summary else []
        if action.prompt:
            detail.append(f"Heard: “{action.prompt}”")
        if reading.changed:
            said = ", ".join(f"“{h}” as {m}" for h, m in reading.corrections)
            progress.step("request", f"Understood {said}", "\n".join(detail))
        else:
            progress.step(
                "request",
                reading.summary or f"Making a playlist of {clean_name(action.query)}",
                "\n".join(detail[1:] if reading.summary else detail),
            )
        await progress.update(
            topic=reading.topic, heard=heard, title=title, summary=reading.summary,
            label=title or self.label(dataclasses.replace(action, query=reading.topic)),
        )
        words = action.prompt
        for said, meant in reading.corrections:
            words = re.sub(re.escape(said), lambda _, m=meant: m, words, flags=re.IGNORECASE)
        return dataclasses.replace(action, query=reading.topic), title, words

    async def _brief(
        self, sid: str, action: Action, words: str, progress: BuildProgress,
    ) -> _Brief:
        """The request's conditions, read from ALL the user's words. Never
        raises. What cannot be read makes the build more careful, not less:
        a request that may be about time is searched for anew."""
        today = datetime.datetime.fromtimestamp(
            self.clock(), datetime.UTC
        ).strftime("%Y-%m-%d")
        query: PlaylistQuery | None = None
        if self.parser is not None and (action.query or words):
            try:
                with progress.timed(
                    self.clock, "conditions", model=getattr(self.parser, "model", ""),
                ):
                    query = await self.parser.parse(
                        topic=action.query, prompt=words, today=today
                    )
            except Exception as exc:  # noqa: BLE001 — the build does not depend on it
                # Type only: the request is transcribed speech.
                log.warning("ai playlist conditions not read: %s", type(exc).__name__)
        said = f"{action.query} {words}"
        unread = self.parser is not None and query is None
        # "The last six months" is arithmetic, and is done as such — also
        # when the model did it, and when it missed that there was any.
        window = spoken_window(words or action.query, today)
        if query is not None:
            query = grounded(query, said)
            if query.artists and vaguely_recent(said):
                window = None
        if window and (query is None or not query.date_to or query.date_to >= today):
            query = dataclasses.replace(
                query or PlaylistQuery(), date_from=window[0], date_to=window[1]
            )
        guard = Guard(query, today=today)
        fresh = unread or mentions_time(said) or bool(query and (
            query.date_from or query.date_to or query.needs_web
        ))
        key = topic_key(action.query)
        if action.source == "taste":
            # Per server: chosen from ITS history.
            key = f"s{sid}_{key or 't_'}"
        conditions = conditions_key(guard.query, today)
        fit_key = f"{key}_{conditions}" if key and conditions else key
        pool_key = "" if fresh else fit_key
        if pool_key and action.prompt:
            # The same words, not merely the same topic: a condition that
            # nothing above understood still tells two requests apart.
            pool_key += f"_{digest(_norm(action.prompt))}"
        if query is not None:
            progress.record(
                self.clock(), "conditions", filters=query.filters(),
                criteria=list(query.criteria), checks=guard.rules(), fresh=fresh,
            )
        if rules := guard.rules():
            progress.step("conditions", "Every song must fit", "\n".join(rules))
            await progress.update()
        return _Brief(
            guard, today, query=query, fresh=fresh, fit_key=fit_key, pool_key=pool_key,
        )

    async def _build(
        self, guild_id: int, action: Action, progress: BuildProgress
    ) -> BuildOutcome:
        sid = str(guild_id)
        count = action.count
        brief: _Brief | None = None
        if action.source in ("history_top", "history_recent"):
            with progress.timed(self.clock, "history"):
                tracks = await self._history_tracks(sid, action.source, count)
            base = "Most Played" if action.source == "history_top" else "Recently Played"
            # Nothing was weighed or looked up: the history IS the playlist.
            progress.record(
                self.clock(), "history",
                which="top" if action.source == "history_top" else "recent",
                found=len(tracks),
            )
            progress.step(
                "history",
                "Collected this server's "
                + ("most played songs" if action.source == "history_top"
                   else "recently played songs"),
                f"{len(tracks)} songs, straight from the play history.",
            )
            await progress.update(
                status="picking", found=len(tracks),
                basis=progress.based_on("history"),
                picked=[
                    {**_brief(t["title"], t["artist"]), "thumbnail": t["thumbnail"]}
                    for t in tracks
                ],
            )
        else:
            action, title, words = await self._understand(sid, action, progress)
            brief = await self._brief(sid, action, words, progress)
            tracks = await self._curated_tracks(sid, action, count, progress, brief)
            base = title or clean_name(action.query) or "For You"
        if not tracks:
            # The one shortfall there is nothing to save for.
            if brief is not None and brief.lookups_down:
                raise BuildError(
                    "YouTube isn't answering song searches right now. "
                    "Try again in a few minutes."
                )
            raise BuildError(
                "none of the songs found met the request."
                if brief is not None and brief.guard.rejected
                else "no playable songs were found."
            )
        shortfall = self._judge(tracks, count, brief, progress)

        taken = [
            str(p.get("name") or "")
            for p in [
                *await self.repo.list_playlists(sid),
                *await self.repo.list_ai_playlists(sid),
            ]
        ]
        name = unique_name(base, taken)
        # What ratings of this playlist are filed under: its name can be
        # used again once it is deleted.
        rating_key = secrets.token_hex(12)
        saved = {
            "ratingKey": rating_key,
            "tracks": tracks,
            "createdBy": CREATED_BY,
            "topic": action.query,
            # The topic as heard, when a misheard name in it was corrected,
            # and the sentence the request was read as.
            "heard": progress.data["heard"],
            "summary": progress.data["summary"],
            "source": action.source,
            "language": action.language,
            "requestedCount": count,
            # What the user was heard to say — the record's first line.
            "prompt": action.prompt,
            "effort": action.effort,
            "model": action.model if action.model in MODEL_TIERS else "",
            # Why it holds fewer songs than asked for; "" when it does not.
            "shortfall": shortfall,
            # How it was made: every step, and the totals.
            "log": progress.log,
            # Each stage's seconds, with the model and effort it ran on.
            "timing": progress.timings(),
            "basis": list(progress.data["basis"]),
            "stats": {
                "searched": bool(progress.data["searched"]),
                "found": int(progress.data["found"]),
                "picked": len(tracks),
                "skipped": int(progress.data["skipped"]),
                "rejected": int(progress.data["rejected"]),
                "seconds": round(max(0.0, self.clock() - progress.started), 1),
            },
        }
        await self.repo.save_ai_playlist(sid, name, saved)
        if self.catalog is not None:
            await self.catalog.file_playlist(rating_key, sid, name, saved)
        if brief is not None:
            # Before queueing: by the time a track plays, the catalog must
            # know which request it was chosen for ("Doesn't fit").
            await self._note_served(sid, action, tracks, brief)
        queued = await self._queue(guild_id, sid, tracks)
        return BuildOutcome(
            name, len(tracks), queued, count, shortfall,
            rating_key if self.catalog is not None else "",
        )

    def _judge(
        self, tracks: list[dict], count: int, brief: _Brief | None,
        progress: BuildProgress,
    ) -> str:
        """Record what the songs were checked for and how that went. Returns
        why there are fewer than asked for, "" when there are not."""
        missing = max(0, count - len(tracks))
        if brief is None:
            return "The play history holds no more songs." if missing else ""
        guard = brief.guard
        shortfall = ""
        if missing:
            shortfall = (
                "Looking songs up on YouTube stopped working partway."
                if brief.lookups_down
                else guard.why_short(int(progress.data["skipped"]))
            )
        rules, turned_away = guard.rules(), sum(guard.rejected.values())
        if rules or turned_away or missing:
            progress.record(
                self.clock(), "check", rules=rules, passed=len(tracks),
                rejected=dict(guard.rejected), confirmed=guard.confirmed,
                missing=missing, note=shortfall,
            )
        if rules or turned_away:
            progress.step(
                "check",
                f"Checked every song — {turned_away} did not fit"
                if turned_away else "Checked every song — all fit",
                "\n".join(rules),
            )
        return shortfall

    @property
    def catalog(self) -> Any:
        """The track catalog, or None. Read off the service each time so a
        bot (or a test) that has none simply has none."""
        return getattr(self.service, "catalog", None)

    async def _note_served(
        self, sid: str, action: Action, tracks: list[dict], brief: _Brief,
    ) -> None:
        if self.catalog is not None:
            await self.catalog.serve(
                sid, brief.fit_key or f"s{sid}_t_",
                clean_name(action.query) or "For You",
                [t["url"] for t in tracks],
            )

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

    async def _curated_tracks(
        self, sid: str, action: Action, count: int, progress: BuildProgress,
        brief: _Brief,
    ) -> list[dict]:
        taste: list[str] = []
        if action.source == "taste":
            taste = await self._digest(sid)
            if not taste and not action.query:
                raise BuildError("there is no play history yet.")
            if taste:
                # Said as its own step, before any search: the history was
                # read, and how much of it will steer the choice.
                progress.record(self.clock(), "taste", tracks=len(taste))
                progress.step(
                    "taste", "Read this server's play history",
                    f"{len(taste)} songs it plays most and most recently steer the choice.",
                )
                await progress.update(basis=progress.based_on("history"))
        key = brief.pool_key
        stored = await self.repo.get_topic_pool(key) if key else None
        entries = _pool_entries(stored)
        refreshed_at = stored.get("refreshedAt") if isinstance(stored, dict) else None
        uses = stored.get("uses") if isinstance(stored, dict) else None
        refreshed_at = refreshed_at if isinstance(refreshed_at, (int, float)) else 0.0
        uses = uses if isinstance(uses, int) and uses >= 0 else 0
        saturated = bool(stored.get("saturated")) if isinstance(stored, dict) else False
        last_search = stored.get("lastSearch") if isinstance(stored, dict) else None
        last_search = last_search if isinstance(last_search, dict) else {}
        now = self.clock()

        alive = sum(1 for e in entries if not e["dead"])
        # Asking for MORE effort than the pool's songs were found with is a
        # reason to search again: "thorough" must not be quietly served the
        # results of an earlier "quick" look. Once upgraded, the pool is at
        # that level and later requests reuse it like any other.
        pool_effort = last_search.get("effort")
        # The same goes for the model tier: songs a cheaper model found are
        # not what someone choosing a stronger one asked for.
        pool_tier = last_search.get("tier")
        tier = action.model if action.model in self.models else ""
        upgrade = bool(entries) and (
            _effort_rank(action.effort) > _effort_rank(pool_effort)
            or _tier_rank(tier) > _tier_rank(pool_tier)
        )
        wants_refresh = (
            not entries
            or now - refreshed_at > POOL_TTL_S
            or upgrade
            or (not saturated and (
                uses >= POOL_USES_PER_REFRESH or alive < 2 * count
            ))
        )
        # A search is due. Before paying for one, ask the catalog: the songs
        # this bot already knows, described and dated, may answer the request
        # outright, and whatever it cannot fill is searched for. A request
        # that calls for a real search — about time, "thorough", or for more
        # than its pool was found with — gets one: the catalog then fills no
        # more than half, and its other songs are kept in reserve.
        have: list[dict] = []
        have_names: list[str] = []
        reserve: list[dict] = []
        if wants_refresh and self._catalog_first(action):
            must_search = brief.fresh or upgrade or action.effort == "thorough"
            have, reserve, have_names = await self._from_catalog(
                sid, action, count, count // 2 if must_search else count,
                progress, brief,
            )
            if len(have) >= count:
                return have
        fresh = None
        if wants_refresh:
            before = len(entries)
            try:
                fresh = await self._refresh(
                    sid, action, count - len(have), taste, entries, progress,
                    brief, also_avoid=have_names,
                )
            except BuildError:
                if not have and not reserve:
                    raise
                # The search failed, but the catalog's songs are in hand: a
                # shorter playlist beats none.
                progress.record(self.clock(), "no_search", why="search-failed")
                progress.step("search", "The web search failed — using the catalog's songs")
            if fresh is not None:
                merged, result = fresh
                saturated = len(merged) - before < POOL_SATURATED_BELOW
                # Kept with the pool, so a later playlist drawn from it can
                # still say which search its songs came from.
                last_search = {
                    "at": now,
                    "queries": list(result.queries),
                    "sources": list(result.sources),
                    "note": result.note,
                    "reasoning": list(result.reasoning),
                    "criteria": list(result.criteria),
                    # The highest level this pool has been searched at.
                    "effort": max(
                        (action.effort, pool_effort), key=_effort_rank
                    ),
                    # ...and the strongest tier, with the model that answered.
                    "tier": max((tier, pool_tier or ""), key=_tier_rank),
                    "model": result.model,
                }
                self._record_search(
                    progress, action, result, added=len(merged) - before,
                    taste=bool(taste),
                )
                entries, refreshed_at, uses = merged, now, 0
                searches = max(1, result.searches)
                progress.step(
                    "search",
                    f"Searched the web — {searches} "
                    + ("search" if searches == 1 else "searches"),
                )
                progress.step(
                    "found", f"Found {len(result.candidates)} songs to choose from",
                    "\n".join(filter(None, [
                        result.note,
                        "Read: " + ", ".join(result.sources) if result.sources else "",
                    ])),
                )
            elif not entries and not have and not reserve:
                raise BuildError("the daily AI search limit has been reached.")
        if fresh is None and entries:
            # Drawn from songs an earlier search found: say which one.
            progress.based_on("pool")
            progress.step(
                "pool", "Using songs found by an earlier web search",
                "\n".join(filter(None, [
                    str(last_search.get("note") or ""),
                    "Searched for: " + ", ".join(
                        f"“{q}”" for q in last_search.get("queries") or []
                        if isinstance(q, str)
                    ) if last_search.get("queries") else "",
                ])),
            )
            progress.record(
                self.clock(), "pool",
                size=sum(1 for e in entries if not e["dead"]),
                searchedAt=last_search.get("at") or refreshed_at,
                queries=list(last_search.get("queries") or []),
                sources=list(last_search.get("sources") or []),
                note=str(last_search.get("note") or ""),
                reasoning=[
                    r for r in last_search.get("reasoning") or [] if isinstance(r, str)
                ],
                criteria=[
                    c for c in last_search.get("criteria") or [] if isinstance(c, str)
                ],
                effort=_effort_name(last_search.get("effort")),
                tier=pool_tier if pool_tier in MODEL_TIERS else "",
                model=str(last_search.get("model") or ""),
            )
        if entries:
            progress.data["note"] = str(last_search.get("note") or "")

        tracks = have
        if entries:
            tracks = await self._draw(entries, count, progress, brief, chosen=have)
        if len(tracks) < count and reserve:
            # Songs the catalog also had, held back in favour of the search.
            before = len(tracks)
            tracks = await self._draw(
                reserve, count, progress, brief, chosen=tracks, ordered=True,
            )
            if len(tracks) > before:
                progress.based_on("catalog")
        if len(tracks) < count and fresh is not None and not brief.lookups_down:
            tracks, entries = await self._top_up(
                sid, action, count, taste, entries, progress, brief, tracks,
            )
        if key and entries:
            await self.repo.save_topic_pool(key, {
                "topic": action.query,
                "entries": entries[-POOL_MAX_ENTRIES:],
                "refreshedAt": refreshed_at,
                "uses": uses + 1,
                "saturated": saturated,
                "lastSearch": last_search,
            })
        return tracks

    async def _top_up(
        self, sid: str, action: Action, count: int, taste: list[str],
        entries: list[dict], progress: BuildProgress, brief: _Brief,
        tracks: list[dict],
    ) -> tuple[list[dict], list[dict]]:
        """One more search, for a playlist its first search could not fill.
        Exactly one: a request that few songs meet comes out short, and says
        so. Returns (the tracks, all entries)."""
        progress.step(
            "more", f"Only {len(tracks)} of {count} songs fit — searching once more"
        )
        missing = count - len(tracks)
        try:
            again = await self._refresh(
                sid, action, count, taste, entries, progress, brief,
                want=max(TOP_UP_MIN, TOP_UP_PER_MISSING * missing),
                also_avoid=[f"{t['artist']} - {t['title']}".strip(" -") for t in tracks],
            )
        except BuildError:          # what there is, stands
            again = None
        if again is None:
            return tracks, entries
        merged, result = again
        new = merged[len(entries):]
        self._record_search(progress, action, result, added=len(new), taste=bool(taste))
        if new:
            tracks = await self._draw(new, count, progress, brief, chosen=tracks)
        return tracks, merged

    def _record_search(
        self, progress: BuildProgress, action: Action, result: Any,
        *, added: int, taste: bool,
    ) -> None:
        tier = action.model if action.model in self.models else ""
        progress.record(
            self.clock(), "search",
            queries=list(result.queries), sources=list(result.sources),
            note=result.note, reasoning=list(result.reasoning),
            criteria=list(result.criteria), effort=action.effort,
            # The tier asked for, and the model that answered. They differ
            # when the tier's model was refused and the default stood in —
            # which the record then says.
            tier=tier, model=result.model,
            fellBack=bool(tier) and result.model != self.models.get(tier),
            searches=max(1, result.searches),
            found=len(result.candidates), added=added, taste=taste,
        )

    async def _refresh(
        self, sid: str, action: Action, count: int,
        taste: list[str], entries: list[dict], progress: BuildProgress,
        brief: _Brief, *, also_avoid: list[str] | None = None, want: int = 0,
    ) -> tuple[list[dict], Any] | None:
        """One paid search, merged into `entries`: (merged entries, the
        curator's result). None when it could not run or failed — the caller
        then draws from what it already has, if anything. `also_avoid` are
        songs already chosen for this playlist ("Artist - Title"), `want` a
        number of candidates other than the usual."""
        day = datetime.datetime.fromtimestamp(
            self.clock(), datetime.UTC
        ).strftime("%Y-%m-%d")
        usage = await self.repo.get_ai_usage(sid) or {}
        spent = usage.get("searches") if usage.get("day") == day else 0
        spent = spent if isinstance(spent, int) and spent >= 0 else 0
        if spent >= self.daily_search_cap:
            progress.record(self.clock(), "no_search", why="daily-limit")
            progress.step("search", "Today's web searches are used up — no new search")
            return None

        # Only now, with the search about to run, does the build say so.
        progress.step("search", "Searching the web")
        await progress.update(
            status="searching", searched=True, basis=progress.based_on("web")
        )
        want = min(POOL_FETCH_MAX, want or max(POOL_FETCH_MIN, 2 * count))
        avoid = [
            *(f"{e['artist']} - {e['title']}".strip(" -") for e in entries),
            *(also_avoid or []),
        ][-AVOID_LIST_MAX:]
        shown_at = [self.clock() - LIVE_REFRESH_S]

        async def show(live: Any) -> None:
            # What the model is doing, as points a person can follow: a new
            # step is published the moment it appears, and the words behind
            # the newest one every few seconds — not every second, which
            # nobody could read. `update` never raises.
            queries = [str(q)[:_PROGRESS_TEXT_CHARS] for q in live.queries][:QUERIES_MAX]
            new_outline = progress.model_steps(getattr(live, "points", ()))
            progress.data["thinking"] = str(live.text)[:THINKING_MAX_CHARS]
            now = self.clock()
            if (
                new_outline or queries != progress.data["queries"]
                or now - shown_at[0] >= LIVE_REFRESH_S
            ):
                shown_at[0] = now
                await progress.update(queries=queries)

        tier = action.model if action.model in self.models else ""
        try:
            with progress.timed(
                self.clock, "search", effort=_effort_name(action.effort), tier=tier,
                model=self.models.get(tier) or getattr(self.curator, "model", ""),
            ) as timed:
                result = await self.curator.curate(
                    action.query, want=want, language=action.language,
                    taste=taste, avoid=avoid,
                    effort=action.effort, prompt=action.prompt,
                    # A thorough search may run several; never more than today
                    # has left.
                    max_searches=self.daily_search_cap - spent,
                    model=self.models.get(action.model),
                    on_progress=show,
                    today=brief.today, requirements=brief.requirements(),
                )
                timed.update(
                    model=result.model, thinking=result.thinking,
                    searches=max(1, result.searches),
                    fellBack=bool(tier) and result.model != self.models.get(tier),
                )
        except CuratorSpentError as exc:
            # Billed, though nothing usable came back.
            await self.repo.set_ai_usage(sid, day, spent + max(1, exc.searches))
            log.warning("ai playlist curation failed (%s)", exc)
            if entries:
                progress.record(self.clock(), "no_search", why="search-failed")
                return None
            raise BuildError("the song search failed. Try again.") from exc
        except CuratorError as exc:
            # Transcript-safe by construction: CuratorError messages carry a
            # status, an exception TYPE, or a fixed string.
            log.warning("ai playlist curation failed (%s)", exc)
            if entries:
                progress.record(self.clock(), "no_search", why="search-failed")
                return None
            raise BuildError("the song search failed. Try again.") from exc
        # Floor of 1: a call that answered was a call that searched
        # (tool_choice is "required"), whatever the response reported.
        await self.repo.set_ai_usage(sid, day, spent + max(1, result.searches))

        known = {candidate_key(e["title"], e["artist"]) for e in entries}
        merged = list(entries)
        new_songs: list[tuple[str, str]] = []
        for cand in result.candidates:
            ckey = candidate_key(cand.title, cand.artist)
            if ckey in known or looks_like_link(cand.search_text):
                continue
            known.add(ckey)
            new_songs.append((cand.title, cand.artist))
            merged.append({
                "title": cand.title, "artist": cand.artist,
                "reason": cand.reason,
                "track": None, "dead": False, "served": 0,
                "released": cand.released, "performer": cand.performer,
                "language": cand.language,
            })
        if self.catalog is not None and new_songs:
            # Every song a paid search found is kept — all of them, not just
            # the ones this playlist uses — so that the next request, on any
            # topic, can be answered from them.
            await self.catalog.add_songs(new_songs, source="build")
        return merged, result

    # ── the catalog, before the web ──────────────────────────────────────

    def _catalog_first(self, action: Action) -> bool:
        """Is this a build the catalog should be asked first? Not a taste
        playlist: that is chosen from this server's history, which the
        catalog does not hold."""
        return (
            self.librarian is not None and self.catalog is not None
            and action.source == "web" and bool(action.query)
        )

    async def _from_catalog(
        self, sid: str, action: Action, count: int, share: int,
        progress: BuildProgress, brief: _Brief,
    ) -> tuple[list[dict], list[dict], list[str]]:
        """(up to `share` tracks chosen from the catalog, the songs it also
        chose, and the names of the ones used as "Artist - Title"). All empty
        when the catalog had no answer; the reason is recorded."""
        progress.step("catalog", "Checking the song catalog")
        await progress.update()
        # A few more than needed: a link may since have died or been voted
        # down.
        tier = action.model if action.model in self.models else ""
        with progress.timed(self.clock, "catalog") as timed:
            answer = await self.librarian.ask(
                topic=action.query, prompt=action.prompt,
                want=count + max(2, count // 5), server_id=sid,
                topic_key=brief.fit_key, model=self.models.get(action.model),
                query=brief.query if self.parser is not None else None, partial=True,
            )
            if answer.model:
                timed.update(
                    model=answer.model, tier=tier,
                    fellBack=bool(tier) and answer.model != self.models.get(tier),
                )
            if answer.outcome == "failed":
                timed["failed"] = True
        progress.record(
            self.clock(), "catalog", outcome=answer.outcome, size=answer.size,
            matched=answer.matched, considered=answer.considered,
            chosen=len(answer.picks), note=answer.note,
            criteria=list(answer.criteria), filters=answer.filters(),
            taste=answer.taste,
        )
        if not answer.picks:
            progress.step(
                "catalog", "The song catalog does not have enough that fits yet",
                f"{answer.matched} of its {answer.size} described songs matched.",
            )
            return [], [], []
        progress.step(
            "catalog",
            f"Song catalog: chose {len(answer.picks)} of {answer.matched} songs that fit",
            answer.note,
        )
        progress.based_on("catalog")
        progress.data["note"] = answer.note
        entries = [
            {"title": p["title"], "artist": p["artist"], "reason": p["reason"],
             "track": None, "dead": False, "served": 0}
            for p in answer.picks
        ]
        tracks = await self._draw(entries, share, progress, brief, ordered=True)
        if not tracks:
            # None of its songs is used (yet): this playlist owes the
            # catalog nothing, and must not say otherwise.
            progress.data["basis"].remove("catalog")
            progress.data["note"] = ""
        used = [e for e in entries if e["served"]]
        reserve = [
            e for e in entries if not e["served"] and not e["dead"]
        ] if share < count else []
        return tracks, reserve, [
            f"{e['artist']} - {e['title']}".strip(" -")
            for e in (used if share < count else entries)
        ]

    async def _draw(
        self, entries: list[dict], count: int, progress: BuildProgress,
        brief: _Brief, *, chosen: list[dict] | None = None, ordered: bool = False,
    ) -> list[dict]:
        """Pick the songs (see _pick), and measure how long it takes."""
        with progress.timed(self.clock, "pick"):
            return await self._pick(
                entries, count, progress, brief, chosen=chosen, ordered=ordered,
            )

    async def _pick(
        self, entries: list[dict], count: int, progress: BuildProgress,
        brief: _Brief, *, chosen: list[dict] | None, ordered: bool,
    ) -> list[dict]:
        """Pick `count` playable tracks that meet the request from the pool,
        least-served first.

        Each candidate is checked (playlist_guard.py) before it is looked up,
        and a release date nobody but the search vouches for is confirmed
        with the music store while the build has checks left. One that fails
        is passed over for the next. An artist's third song waits until there
        is nothing else.

        `chosen` are tracks this playlist already has (from the catalog):
        they come first, count toward `count`, and are not picked twice.
        `ordered` takes the entries in the order given — the order a model
        ranked them in — instead of least-served first.

        Mutates `entries` in place — a resolved track is remembered so the
        next draw needs no YouTube search for it, a candidate with no
        acceptable result is marked dead, and each chosen entry's `served`
        goes up so the NEXT playlist on this topic prefers the others.

        What people said with the buttons under "Now Playing" is honoured
        here: a song voted out of `topic` is not drawn for it, and a
        remembered link since marked as the wrong version is forgotten, so
        the song is looked up again (and gets its next-best match).
        """
        guard, topic = brief.guard, brief.fit_key
        unfit: set[str] = set()
        if self.catalog is not None:
            rejected = await self.catalog.rejected()
            for entry in entries:
                if entry["track"] and entry["track"]["url"] in rejected:
                    entry["track"] = None
            if topic:
                unfit = await self.catalog.unfit(topic)
        order = [
            e for e in entries
            if not e["dead"] and id(e) not in brief.turned_away
            and candidate_key(e["title"], e["artist"]) not in unfit
        ]
        brief.considered += len(order)
        if not ordered:
            self.rng.shuffle(order)
            order.sort(key=lambda e: e["served"])   # stable: ties stay shuffled
        known: dict[int, dict] = {}
        if self.catalog is not None and order:
            found = await self.catalog.facts([(e["title"], e["artist"]) for e in order])
            known = {id(e): f for e, f in zip(order, found, strict=True)}
        guard.survey(order)
        order = guard.spread(order, lambda e: known.get(id(e), {}))

        chosen = list(chosen or [])
        seen_urls: set[str] = {t["url"] for t in chosen}
        skipped = int(progress.data["skipped"])    # a second draw carries on
        failed = 0                  # lookups YouTube did not answer

        def take(entry: dict, how: str) -> None:
            """Accept an entry's track. `how` is the ground it was matched
            on, or "remembered" for a track resolved by an earlier build."""
            track = entry["track"]
            if not track or len(chosen) >= count:
                return
            candidate = _brief(entry["title"], entry["artist"])
            reason = entry.get("reason") or ""
            if track["url"] in seen_urls:
                # Two candidates that turned out to be the same video.
                progress.record(
                    self.clock(), "skip", candidate=candidate, reason=reason,
                    why="duplicate",
                )
                return
            seen_urls.add(track["url"])
            facts = known.get(id(entry), {})
            guard.accept(entry, facts)
            chosen.append({k: track.get(k, "") for k in _TRACK_KEYS})
            entry["served"] += 1
            progress.record(
                self.clock(), "pick", candidate=candidate, reason=reason,
                track=_brief(track["title"], track["artist"]), how=how,
                released=facts.get("release_date") or entry.get("released") or "",
            )

        def fits(entry: dict) -> bool:
            """Does it meet the request, as far as is known now? Says so in
            the record when it does not."""
            problem = guard.problem(entry, known.get(id(entry)))
            if problem is None:
                return True
            why, detail = problem
            guard.reject(why)
            brief.turned_away[id(entry)] = entry
            progress.record(
                self.clock(), "skip", candidate=_brief(entry["title"], entry["artist"]),
                reason=entry.get("reason") or "", why=why, detail=detail,
            )
            return False

        def picked() -> list[dict]:
            return [
                {**_brief(t["title"], t["artist"]), "thumbnail": t["thumbnail"]}
                for t in chosen
            ]

        def going() -> None:
            progress.step(
                "pick", "Finding each song on YouTube",
                f"{len(chosen)} of {count} found"
                + (f", {skipped} had no acceptable match" if skipped else "")
                + (f", {failed} could not be looked up" if failed else "")
                + (f", {rejected()} did not fit the request" if rejected() else "") + ".",
            )

        def rejected() -> int:
            return sum(guard.rejected.values())

        going()
        await progress.update(
            status="picking", found=brief.considered, basis=list(progress.data["basis"]),
            candidates=[
                _brief(e["title"], e["artist"])
                for e in order[:PROGRESS_CANDIDATES_MAX]
            ],
        )

        # Once YouTube has stopped answering, only songs whose link is
        # already known can still be added.
        lookups_left = 0 if brief.lookups_down else 2 * count + 10
        asked = False
        errors_in_a_row = 0
        crowd: list[dict] = []      # an artist's third song and later
        waiting = list(order)
        while len(chosen) < count and (waiting or crowd):
            if not waiting:
                # Nothing else is left: more by the same artists it is.
                waiting, crowd, guard.per_artist = crowd, [], 0
            batch: list[dict] = []
            to_confirm: list[dict] = []
            while (
                waiting and len(batch) < RESOLVE_CONCURRENCY
                and len(chosen) + len(batch) < count
            ):
                entry = waiting.pop(0)
                if guard.crowded(entry):
                    crowd.append(entry)
                elif not fits(entry):
                    continue
                elif self._unconfirmed(brief, known.get(id(entry), {})):
                    brief.store_checks -= 1
                    to_confirm.append(entry)
                    batch.append(entry)
                elif entry["track"]:
                    take(entry, "remembered")
                elif lookups_left > 0:
                    batch.append(entry)
            if not batch:
                continue
            # The progress write rides alongside the lookups it describes
            # rather than in front of them: it costs the build no time.
            await asyncio.gather(
                progress.update(
                    considering=[_brief(e["title"], e["artist"]) for e in batch],
                    picked=picked(), skipped=skipped, rejected=rejected(),
                ),
                *(self._confirm(e, known, brief) for e in to_confirm),
            )
            # Checked again with what the store said, and against the rest
            # of the batch only once taken: two of it may be one song.
            batch = [e for e in batch if fits(e)]
            to_find = [e for e in batch if not e["track"]][:max(0, lookups_left)]
            lookups_left -= len(to_find)
            if to_find:
                if asked:
                    await self.sleep(LOOKUP_PAUSE_S)
                asked = True
            results = await asyncio.gather(
                *(self._resolve(e) for e in to_find), return_exceptions=True,
            )
            answers = {id(e): r for e, r in zip(to_find, results, strict=True)}
            for entry in batch:
                if entry["track"]:
                    if guard.crowded(entry):
                        crowd.append(entry)
                    elif fits(entry):
                        take(entry, "remembered")
                    continue
                if id(entry) not in answers:
                    continue                # no lookups left for it
                result = answers[id(entry)]
                candidate = _brief(entry["title"], entry["artist"])
                reason = entry.get("reason") or ""
                if isinstance(result, BaseException):
                    errors_in_a_row += 1
                    failed += 1
                    # Not a verdict on the song: the lookup itself failed.
                    progress.record(
                        self.clock(), "skip", candidate=candidate, reason=reason,
                        why="lookup-failed",
                    )
                    continue
                errors_in_a_row = 0
                if result is None:
                    entry["dead"] = True
                    skipped += 1
                    progress.record(
                        self.clock(), "skip", candidate=candidate, reason=reason,
                        why="no-match",
                    )
                    continue
                entry["track"], how = result
                if guard.crowded(entry):
                    crowd.append(entry)     # found, and kept for later
                elif fits(entry):
                    take(entry, how)
            going()
            if errors_in_a_row >= MAX_CONSECUTIVE_ERRORS:
                # Lavalink (or YouTube behind it) is failing, not the songs.
                # Stop asking rather than mark a whole pool dead.
                brief.lookups_down = True
                break
        going()
        await progress.update(
            considering=[], picked=picked(), skipped=skipped, rejected=rejected(),
        )
        return chosen

    def _unconfirmed(self, brief: _Brief, facts: dict) -> bool:
        """Is this a date to ask the music store about?"""
        return (
            self.facts is not None and brief.guard.dated and brief.store_checks > 0
            and not facts.get("release_date")
        )

    async def _confirm(self, entry: dict, known: dict[int, dict], brief: _Brief) -> None:
        """Ask the music store when a song came out, if that is not known,
        and keep the answer. Best-effort: no answer leaves the date the
        search gave."""
        facts = known.get(id(entry), {})
        try:
            found = await asyncio.wait_for(
                self.facts.lookup(entry["title"], entry["artist"]), STORE_CHECK_TIMEOUT_S
            )
        except StoreBusy:
            brief.store_checks = 0          # asked too often: not again this build
            return
        except Exception as exc:  # noqa: BLE001 — optional step
            log.warning("release date not confirmed: %s", type(exc).__name__)
            return
        if found is None:
            return
        known[id(entry)] = {**facts, **{k: v for k, v in found.as_dict().items() if v}}
        if self.catalog is not None:
            await self.catalog.save_facts(entry["title"], entry["artist"], found.as_dict())

    async def _resolve(self, entry: dict) -> tuple[dict, str] | None:
        """One candidate -> (track data, the ground it was matched on), or
        None when nothing acceptable came back. Raises on a transport fault,
        which is NOT evidence about the song.

        The ground is "remembered" when the track catalog already knew the
        song's link (found by any earlier build, on any topic, on any
        server) and no search was made."""
        return await self.service.find_song(entry["title"], entry["artist"])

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
