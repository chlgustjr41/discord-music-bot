"""The catalog's growth, on the session dashboard.

Two things cross between the bot and the dashboards here, both through
Firestore like everything else they share:

KEYWORDS, dashboard -> bot. Anyone on a session dashboard can add a keyword
  — a genre, an artist, a game or a show — for the catalog to search the web
  for (catalog/grow.py), and remove one. Each is a document under
  servers/{guild}/growKeywords, which a client may create and delete but
  never edit (firestore.rules). One listener over all of them (a collection
  group) keeps the grower's list current.

STATUS, bot -> dashboard. Onto each keyword document the bot writes where
  that keyword stands (queued, searched, next due…), and into
  catalogStatus/global what the catalog as a whole holds and how its
  searches are rationed. Written only when something changed.

What a keyword is NOT: a way to spend without limit. Whatever is added, the
grower makes at most CATALOG_GROW_DAILY_SEARCHES searches a day, the keyword
that has waited longest first; a server's dashboard may hold PER_SERVER
keywords, and more than that are marked "over-limit" and left alone.

The documents are written by web clients: nothing read from one is trusted,
logged, or allowed to raise. Snapshot callbacks arrive on an SDK thread and
hop to the bot loop before touching anything.
"""

import logging
import re
from dataclasses import dataclass, field
from typing import Any

from jacky.catalog.grow import clean_keyword, keyword_key

log = logging.getLogger("jacky.grow.keywords")

PER_SERVER = 10
STATUS_EVERY_S = 60
# The four fields the bot writes onto a keyword document.
_STATUS_FIELDS = ("status", "lastRunAt", "lastAdded", "nextRunAt")
_PATH = re.compile(r"servers/([0-9]{15,22})/growKeywords/([^/]{1,200})")


@dataclass
class Entry:
    server_id: str
    doc_id: str
    keyword: str            # cleaned; "" when it is not a usable keyword
    added_at: float
    shown: dict = field(default_factory=dict)   # status fields on the document
    accepted: bool = False


def _seconds(value: object) -> float:
    try:
        return float(value.timestamp())        # a Firestore timestamp
    except Exception:  # noqa: BLE001 — missing, pending or not a time at all
        return 0.0


def read_entry(path: object, data: object) -> Entry | None:
    """A keyword document -> Entry, or None when it is not one of ours."""
    match = _PATH.fullmatch(path) if isinstance(path, str) else None
    if match is None or not isinstance(data, dict):
        return None
    return Entry(
        server_id=match[1], doc_id=match[2],
        keyword=clean_keyword(data.get("keyword")),
        added_at=_seconds(data.get("addedAt")),
        shown={k: data.get(k) for k in _STATUS_FIELDS if k in data},
    )


def accept(entries: list[Entry], per_server: int = PER_SERVER) -> list[Entry]:
    """Mark which entries count: usable keywords, each server's oldest
    `per_server` (the same keyword twice counts once). Returns the accepted."""
    accepted: list[Entry] = []
    taken: dict[str, set[str]] = {}
    for entry in sorted(entries, key=lambda e: (e.added_at, e.doc_id)):
        entry.accepted = False
        if not entry.keyword:
            continue
        mine = taken.setdefault(entry.server_id, set())
        key = keyword_key(entry.keyword)
        if key in mine or len(mine) < per_server:
            mine.add(key)
            entry.accepted = True
            accepted.append(entry)
    return accepted


class GrowKeywordWatcher:
    def __init__(self, bot: Any, repo: Any, grower: Any, worker: Any = None) -> None:
        self.bot, self.repo, self.grower, self.worker = bot, repo, grower, worker
        self.entries: list[Entry] = []          # the documents that are ours
        self._documents: list[Entry] = []       # every document, as last seen
        self._unsubscribe = None

    def start(self) -> None:
        self._unsubscribe = (
            self.repo.db.collection_group("growKeywords").on_snapshot(self._on_snapshot)
        )
        log.info("grow keyword watcher started")

    def stop(self) -> None:
        if self._unsubscribe:
            self._unsubscribe.unsubscribe()
            self._unsubscribe = None

    def _on_snapshot(self, snapshot, changes, read_time) -> None:
        entries: list[Entry] = []
        skipped = 0
        for doc in snapshot:
            try:
                entry = read_entry(doc.reference.path, doc.to_dict())
            except Exception:  # noqa: BLE001 — one document must not stop the rest
                entry = None
            if entry is None:
                skipped += 1
            else:
                entries.append(entry)
        if skipped:
            log.warning("grow keyword watcher skipped %d malformed document(s)", skipped)
        self.bot.loop.call_soon_threadsafe(self.apply, entries)

    def apply(self, entries: list[Entry]) -> None:
        """On the bot loop: the full set of keyword documents, as of now."""
        self._documents = entries
        self.refresh()
        if self.worker is not None:
            self.worker.wake("publish-status")

    def refresh(self) -> None:
        """Work out which documents count, and tell the grower. Called for
        every snapshot and again before each status pass: the first snapshot
        can arrive before Discord has said which servers the bot is in, and
        the bot can join or leave one without any document changing."""
        # Only for servers this bot is in. The rules already require the
        # server document to exist, which only the bot creates; this also
        # drops servers it has since left.
        entries = [
            e for e in self._documents if self.bot.get_guild(int(e.server_id)) is not None
        ]
        accepted = accept(entries)
        self.entries = entries
        changed = self.grower.set_custom_keywords([e.keyword for e in accepted])
        # A new keyword is due at once: it must not wait out the job's
        # idle pause.
        if changed and self.worker is not None:
            self.worker.wake("grow-keywords")


class GrowStatusPublisher:
    """Writes what the dashboards show: catalogStatus/global, and the status
    fields on each keyword document. A job for CatalogWorker."""

    def __init__(
        self, repo: Any, catalog: Any, grower: Any, watcher: Any = None,
        *, interval_hours: int = 168,
    ) -> None:
        self.repo, self.catalog, self.grower = repo, catalog, grower
        self.watcher = watcher
        self.interval_hours = interval_hours
        self._published: dict | None = None

    async def status(self) -> dict:
        growth = await self.catalog.growth()
        states = await self.grower.keyword_states()
        builtin = {keyword_key(k) for k in self.grower.keywords}
        return {
            "songs": growth.get("tracks", 0),
            "playable": growth.get("playable", 0),
            "described": growth.get("enriched", 0),
            "grown": growth.get("grown", 0),
            "confirmed": growth.get("confirmed", 0),
            "rejected": growth.get("rejected", 0),
            "addedLately": growth.get("addedLately", 0),
            # Always empty: anyone can read this document, and songs are for
            # members only (catalog_tracks.py). Still here because dashboards
            # from before that expect a list.
            "recent": [],
            "schedule": {
                "keywordsEnabled": self.grower.keywords_enabled,
                "intervalHours": self.interval_hours,
                "dailySearches": self.grower.daily_searches,
                "searchesToday": await self.grower.searches_today(),
                "perServerLimit": PER_SERVER,
            },
            "builtinKeywords": [
                {k: v for k, v in state.items()}
                for key, state in states.items() if key in builtin
            ],
            "playlists": await self.grower.playlist_states(),
        }

    def _wanted(self, entry: Entry, states: dict[str, dict]) -> dict:
        if not entry.keyword:
            return {"status": "invalid"}
        if not entry.accepted:
            return {"status": "over-limit"}
        if not self.grower.keywords_enabled:
            return {"status": "off"}
        state = states.get(keyword_key(entry.keyword))
        if state is None:
            return {"status": "queued"}
        return {k: state[k] for k in _STATUS_FIELDS}

    async def job(self) -> float:
        status = await self.status()
        if status != self._published:
            await self.repo.set_catalog_status(status)
            self._published = status
        if self.watcher is not None:
            self.watcher.refresh()
            states = await self.grower.keyword_states()
            for entry in list(self.watcher.entries):
                wanted = self._wanted(entry, states)
                # Only the fields this status has: a document that was once
                # searched keeps its old numbers when it becomes
                # "over-limit", and they must not look like a difference
                # forever — every write here comes back as a snapshot.
                if any(entry.shown.get(k) != v for k, v in wanted.items()):
                    await self.repo.update_grow_keyword(
                        entry.server_id, entry.doc_id, wanted,
                    )
                    entry.shown = {**entry.shown, **wanted}
        return STATUS_EVERY_S
