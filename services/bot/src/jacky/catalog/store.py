"""The track catalog, in one SQLite file.

WHAT IT IS. One row per song the bot has ever looked for, and beside it the
YouTube links that were judged to be that song, with the grounds each was
chosen on. Finding the right video for a song is the expensive, error-prone
step of everything the bot plays (audio/match.py); the catalog makes it
something that is done once and then remembered — by every server, for
every later playlist — and something people can correct.

WHY NOT FIRESTORE. Firestore remains the source of truth for everything a
session IS (ADR-0003): queue, playlists, history. This is not that. It is an
index the bot builds for itself, asked questions Firestore answers badly
("songs from 2019 to 2022 by either of these artists, nearest to this mood")
and read thousands of rows at a time, which Firestore bills per row. And it
is rebuildable: lose the file and the bot looks songs up again, exactly as
it did before the catalog existed. Nothing in a session depends on it.

HOW IT FAILS. It does not. Every public method is best-effort: an error is
logged (by type only) and the method answers as an empty catalog would. A
full disk or a corrupt file must cost a lookup its shortcut, never a
playlist its existence.

Privacy: no Discord user ids, no names. A server id appears only beside the
links that server was served or reacted to, and the songs suggested to it.

The sqlite3 module is synchronous; every public method hops to a worker
thread, like the Firestore repository does, and one lock serialises them.
"""

import array
import asyncio
import hashlib
import json
import logging
import os
import sqlite3
import threading
import time
from collections.abc import Callable, Iterable
from typing import Any

from jacky.audio.match import MUSIC, Match, norm, tokens
from jacky.catalog.suggest import EARLY_S, REST_LONGEST, Memory, Suggestion

log = logging.getLogger("jacky.catalog")

# A remembered answer to "play <these words>" is trusted for this long, then
# searched for again — unless people confirmed it, which makes it permanent.
QUERY_TTL_S = 30 * 24 * 3600
# How often a track's enrichment is attempted before it is left as it is.
ENRICH_MAX_TRIES = 3
# Which kind of description a track has. Raise it when descriptions get
# better: every track described before is then described again, in the
# background, and goes on being offered with its old description meanwhile.
#   0  tags only    1  tags and `about`, a sentence or two on the sound
DESCRIPTION_VERSION = 1
# Rows a single catalog search may read. Far above what one bot will hold
# for years; it exists so that a query can never grow without bound.
SEARCH_SCAN_MAX = 30_000

# A song that could not be found is not looked for again for this long. Not
# forever: a new release may simply not have been uploaded yet.
DEAD_TTL_S = 14 * 24 * 3600

_SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks (
    id            INTEGER PRIMARY KEY,
    title         TEXT NOT NULL,
    artist        TEXT NOT NULL,
    -- the artist's words, space-separated with a space at each end, so one
    -- word is found with LIKE '% word %'
    artist_words  TEXT NOT NULL DEFAULT ' ',
    source        TEXT NOT NULL,          -- how it first got here
    added_at      REAL NOT NULL,
    dead_at       REAL,                   -- looked for, not found
    plays         INTEGER NOT NULL DEFAULT 0,
    -- filled in afterwards by enrichment (catalog/enrich.py)
    year          INTEGER,
    release_date  TEXT,
    genre         TEXT,
    duration      INTEGER,
    language      TEXT,
    enriched_at   REAL,
    enrich_tries  INTEGER NOT NULL DEFAULT 0,
    embedding     BLOB,
    embed_model   TEXT,                         -- of both embeddings
    about         TEXT NOT NULL DEFAULT '',     -- how it sounds, in words
    about_embedding BLOB,                       -- of `about`; `embedding` is of the tags
    described_as  INTEGER NOT NULL DEFAULT 0    -- DESCRIPTION_VERSION it has
);
-- Every spelling a song has been asked for under: "blueming|iu" and
-- "blueming|아이유iu" are one track.
CREATE TABLE IF NOT EXISTS aliases (
    key       TEXT PRIMARY KEY,
    track_id  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS urls (
    url          TEXT PRIMARY KEY,
    track_id     INTEGER NOT NULL,
    video_title  TEXT NOT NULL DEFAULT '',
    channel      TEXT NOT NULL DEFAULT '',
    thumbnail    TEXT NOT NULL DEFAULT '',
    duration     INTEGER NOT NULL DEFAULT 0,
    how          TEXT NOT NULL DEFAULT '',     -- the ground it was matched on
    score        REAL NOT NULL DEFAULT 0,
    features     TEXT NOT NULL DEFAULT '{}',   -- match.Reading.features()
    added_at     REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS urls_track ON urls (track_id);
-- What a song is like: its genres and moods, from a fixed vocabulary
-- (catalog/vocabulary.py), so a request can be matched on them exactly.
CREATE TABLE IF NOT EXISTS tags (
    track_id  INTEGER NOT NULL,
    kind      TEXT NOT NULL,        -- genre | mood
    tag       TEXT NOT NULL,
    PRIMARY KEY (track_id, kind, tag)
);
CREATE INDEX IF NOT EXISTS tags_tag ON tags (kind, tag);
-- Growing on its own (catalog/grow.py): when each source was last read
-- (`key` is "pl:<playlist url>", "kw:<keyword>" or "day:<YYYY-MM-DD>", whose
-- `count` is the paid searches made that day), and which playlist entries
-- have been looked at already, so that each costs one lookup, once.
CREATE TABLE IF NOT EXISTS grow (
    key    TEXT PRIMARY KEY,
    at     REAL NOT NULL,
    count  INTEGER NOT NULL DEFAULT 0,
    -- a playlist's own name; for a keyword, "failed" after a failed search
    label  TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS grow_seen (
    url  TEXT PRIMARY KEY,
    at   REAL NOT NULL
);
-- What each person thinks of a song: 👍 (1) or 👎 (-1), one answer per
-- person and song, theirs to change or take back. Taste, nothing else: it
-- says nothing about the video and changes nothing the bot picks. `url` is
-- what was playing; the song is found through `urls`, so an answer given on
-- one link of a song holds for its others. Title and artist are kept here
-- too, for a link that is no catalog track.
CREATE TABLE IF NOT EXISTS ratings (
    user_id    TEXT NOT NULL,           -- Discord user id
    url        TEXT NOT NULL,
    value      INTEGER NOT NULL,        -- 1 | -1
    title      TEXT NOT NULL DEFAULT '',
    artist     TEXT NOT NULL DEFAULT '',
    server_id  TEXT NOT NULL DEFAULT '',
    at         REAL NOT NULL,
    PRIMARY KEY (user_id, url)
);
CREATE INDEX IF NOT EXISTS ratings_url ON ratings (url);
-- The AI playlists made, with what each was asked for and made with, and
-- what each person thinks of one as an ANSWER TO ITS REQUEST. Both outlive
-- the playlist: deleting it does not undo how well it was made.
CREATE TABLE IF NOT EXISTS playlists (
    key        TEXT PRIMARY KEY,        -- `ratingKey` on the playlist
    server_id  TEXT NOT NULL,
    name       TEXT NOT NULL,
    prompt     TEXT NOT NULL DEFAULT '',
    topic      TEXT NOT NULL DEFAULT '',
    source     TEXT NOT NULL DEFAULT '',
    model      TEXT NOT NULL DEFAULT '',
    effort     TEXT NOT NULL DEFAULT '',
    requested  INTEGER NOT NULL DEFAULT 0,
    picked     INTEGER NOT NULL DEFAULT 0,
    at         REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS playlist_ratings (
    user_id  TEXT NOT NULL,
    key      TEXT NOT NULL,
    value    INTEGER NOT NULL,          -- 1 | -1
    at       REAL NOT NULL,
    PRIMARY KEY (user_id, key)
);
-- The name each rater last went by, so an analysis can be read.
CREATE TABLE IF NOT EXISTS raters (
    user_id  TEXT PRIMARY KEY,
    name     TEXT NOT NULL DEFAULT ''
);
-- Who placed which correction ("wrong" version, "unfit" for `topic`), so
-- that each counts once and can be taken back. The totals are in `votes`
-- and `topic_votes`.
CREATE TABLE IF NOT EXISTS corrections (
    user_id  TEXT NOT NULL,
    url      TEXT NOT NULL,
    kind     TEXT NOT NULL,             -- wrong | unfit
    topic    TEXT NOT NULL DEFAULT '',
    at       REAL NOT NULL,
    PRIMARY KEY (user_id, url, kind, topic)
);
-- Corrections of a link as a VERSION: is this video the song's own recording?
-- Its own table, not columns of `urls`, because any link that played can be
-- voted on — also one someone pasted, which is no catalog track. A link
-- with more 👎 than 👍 is "rejected" and never chosen again; one with more
-- 👍 is "confirmed" and preferred over every other link for its song.
CREATE TABLE IF NOT EXISTS votes (
    url   TEXT PRIMARY KEY,
    up    INTEGER NOT NULL DEFAULT 0,
    down  INTEGER NOT NULL DEFAULT 0
);
-- Which AI playlist put a link in front of which server, and for what
-- request: the context a "doesn't fit" vote needs, and what keeps the next
-- playlist from repeating the last one.
CREATE TABLE IF NOT EXISTS served (
    server_id  TEXT NOT NULL,
    url        TEXT NOT NULL,
    track_id   INTEGER,
    topic      TEXT NOT NULL,       -- ai_playlist.topic_key of the request
    label      TEXT NOT NULL,       -- the topic as it was said, for replies
    at         REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS served_lookup ON served (server_id, url);
-- 👍 / 👎 on a song as a FIT for a request: right song, wrong playlist.
CREATE TABLE IF NOT EXISTS topic_votes (
    topic     TEXT NOT NULL,
    track_id  INTEGER NOT NULL,
    up        INTEGER NOT NULL DEFAULT 0,
    down      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (topic, track_id)
);
-- Every link that has started playing, whatever it was: what a feedback
-- button's short id is turned back into.
CREATE TABLE IF NOT EXISTS seen (
    hash    TEXT PRIMARY KEY,
    url     TEXT NOT NULL,
    title   TEXT NOT NULL DEFAULT '',
    artist  TEXT NOT NULL DEFAULT '',
    at      REAL NOT NULL
);
-- The answer last given to "play <these words>".
CREATE TABLE IF NOT EXISTS queries (
    key   TEXT PRIMARY KEY,
    url   TEXT NOT NULL,
    at    REAL NOT NULL,
    hits  INTEGER NOT NULL DEFAULT 0
);
-- What happened to a link once it was playing, one row per event: the
-- record a model can later be trained on. `features` is the link's reading
-- at the time, so a row stands on its own.
CREATE TABLE IF NOT EXISTS signals (
    id         INTEGER PRIMARY KEY,
    at         REAL NOT NULL,
    server_id  TEXT NOT NULL DEFAULT '',
    url        TEXT NOT NULL,
    track_id   INTEGER,
    kind       TEXT NOT NULL,
    context    TEXT NOT NULL DEFAULT '',
    features   TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS signals_url ON signals (url);
CREATE INDEX IF NOT EXISTS signals_server ON signals (server_id, track_id);
-- The songs suggested to a server ("You might like"), one row each time. The
-- rows with a server's latest `made_at` are its list; the older ones are why
-- a song is not suggested again so soon (catalog/suggest.py).
CREATE TABLE IF NOT EXISTS suggestions (
    server_id  TEXT NOT NULL,
    track_id   INTEGER NOT NULL,
    because    INTEGER NOT NULL,    -- the song played that it is most like
    made_at    INTEGER NOT NULL,    -- of the whole list, in seconds
    times      INTEGER NOT NULL,    -- running, without anybody taking it
    heard_at   REAL NOT NULL,       -- when it was last played there; 0 = never
    seen_at    REAL                 -- when somebody first looked at it
);
CREATE INDEX IF NOT EXISTS suggestions_server ON suggestions (server_id, track_id);
"""


# Any link of the same song as this one (which may be no catalog track).
# Takes the link twice.
_SAME_SONG = (
    "(url = ? OR url IN (SELECT u.url FROM urls u WHERE u.track_id = "
    "(SELECT track_id FROM urls WHERE url = ?)))"
)

# Every table that points at a track, for when two tracks become one.
_TRACK_TABLES = (
    "aliases", "urls", "signals", "served", "topic_votes", "tags", "suggestions",
)


class CatalogUnavailable(Exception):
    """The catalog file cannot be opened. The bot runs without one."""


def url_key(url: str) -> str:
    """A short, fixed-length id for a link — what a Discord button carries
    (a custom id holds 100 characters; a SoundCloud link can be longer)."""
    return hashlib.sha256(url.encode("utf-8", "replace")).hexdigest()[:24]


def alias_key(title: str, artist: str) -> str:
    return f"{norm(title)}|{norm(artist)}"


def _words(text: str) -> str:
    return " " + " ".join(sorted(tokens(text))) + " " if tokens(text) else " "


def pack_vector(vector: Iterable[float]) -> bytes:
    """An embedding as the bytes kept in the `embedding` column (float32)."""
    return array.array("f", vector).tobytes()


def unpack_vector(blob: bytes | None) -> list[float]:
    if not blob:
        return []
    values = array.array("f")
    values.frombytes(blob)
    return values.tolist()


def _track_data(row: sqlite3.Row) -> dict:
    """A `urls` row joined to its track, as the Firestore track shape."""
    return {
        "title": row["video_title"] or row["title"],
        "artist": row["channel"] or row["artist"],
        "url": row["url"],
        "thumbnail": row["thumbnail"],
        "duration": row["duration"],
    }


class Catalog:
    def __init__(self, path: str, *, clock: Callable[[], float] = time.time) -> None:
        self.path = path
        self.clock = clock
        self._lock = threading.Lock()
        try:
            self._db = sqlite3.connect(path, check_same_thread=False)
            self._db.row_factory = sqlite3.Row
            if path != ":memory:":
                self._db.execute("PRAGMA journal_mode=WAL")
                self._db.execute("PRAGMA synchronous=NORMAL")
            self._db.executescript(_SCHEMA)
            self._upgrade()
            self._db.commit()
        except sqlite3.Error as exc:
            raise CatalogUnavailable(f"{type(exc).__name__}: {exc}") from exc
        # Links people marked as the wrong version. Small, read on every
        # lookup, changed only by feedback — so held in memory.
        self._rejected: set[str] | None = None

    def _upgrade(self) -> None:
        """Columns a catalog made by an earlier version does not have yet:
        CREATE TABLE IF NOT EXISTS leaves an existing table as it is."""
        have = {row["name"] for row in self._db.execute("PRAGMA table_info(tracks)")}
        if "described_as" in have:
            return
        if "about" not in have:
            self._db.execute("ALTER TABLE tracks ADD COLUMN about TEXT NOT NULL DEFAULT ''")
        if "about_embedding" not in have:
            self._db.execute("ALTER TABLE tracks ADD COLUMN about_embedding BLOB")
        # The attempts counted so far were for the description they have.
        self._db.execute("UPDATE tracks SET enrich_tries = 0 WHERE enriched_at IS NOT NULL")
        self._db.execute(
            "ALTER TABLE tracks ADD COLUMN described_as INTEGER NOT NULL DEFAULT 0"
        )

    def close(self) -> None:
        with self._lock:
            self._db.close()

    # ── plumbing ─────────────────────────────────────────────────────────

    async def _call(self, fn: Callable[..., Any], *args: Any, default: Any = None) -> Any:
        """Run `fn` on a worker thread, inside one transaction. Never
        raises: on any error the transaction is rolled back and `default` is
        the answer (see HOW IT FAILS in the module docstring)."""
        def run() -> Any:
            with self._lock:
                try:
                    result = fn(*args)
                    self._db.commit()
                    return result
                except Exception:
                    self._db.rollback()
                    raise
        try:
            return await asyncio.to_thread(run)
        except Exception as exc:  # noqa: BLE001 — best-effort by design
            # Type only: arguments are song names people asked for by voice.
            log.warning("catalog %s failed: %s", fn.__name__.lstrip("_"),
                        type(exc).__name__)
            return default

    def _one(self, sql: str, *params: Any) -> sqlite3.Row | None:
        return self._db.execute(sql, params).fetchone()

    def _all(self, sql: str, *params: Any) -> list[sqlite3.Row]:
        return self._db.execute(sql, params).fetchall()

    # ── identity ─────────────────────────────────────────────────────────

    def _track_id_for(self, title: str, artist: str) -> int | None:
        row = self._one(
            "SELECT track_id FROM aliases WHERE key = ?", alias_key(title, artist)
        )
        return row["track_id"] if row else None

    def _new_track(self, title: str, artist: str, source: str) -> int:
        cursor = self._db.execute(
            "INSERT INTO tracks (title, artist, artist_words, source, added_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (title, artist, _words(artist), source, self.clock()),
        )
        return cursor.lastrowid

    def _add_alias(self, title: str, artist: str, track_id: int) -> None:
        if norm(title):
            self._db.execute(
                "INSERT OR IGNORE INTO aliases (key, track_id) VALUES (?, ?)",
                (alias_key(title, artist), track_id),
            )

    def _merge(self, keep: int, drop: int) -> None:
        """Two rows turned out to be one song (two spellings, resolved to the
        same video). Everything of `drop` becomes `keep`'s."""
        for table in _TRACK_TABLES:
            # OR IGNORE: where both already hold the same row (the same tag,
            # a vote on the same topic), `keep`'s stands and `drop`'s goes.
            self._db.execute(
                f"UPDATE OR IGNORE {table} SET track_id = ? WHERE track_id = ?",
                (keep, drop),
            )
            self._db.execute(f"DELETE FROM {table} WHERE track_id = ?", (drop,))
        self._db.execute(
            "UPDATE tracks SET plays = plays + (SELECT plays FROM tracks WHERE id = ?) "
            "WHERE id = ?", (drop, keep),
        )
        self._db.execute("DELETE FROM tracks WHERE id = ?", (drop,))

    def _ensure_track(self, title: str, artist: str, source: str,
                      url: str = "") -> int:
        """The track `title` by `artist` is, creating it if new. A link
        already filed under another spelling makes the two one track."""
        by_name = self._track_id_for(title, artist)
        row = self._one("SELECT track_id FROM urls WHERE url = ?", url) if url else None
        by_url = row["track_id"] if row else None
        if by_name is not None and by_url is not None and by_name != by_url:
            self._merge(by_url, by_name)
            return by_url
        track_id = by_name if by_name is not None else by_url
        if track_id is None:
            track_id = self._new_track(title, artist, source)
        self._add_alias(title, artist, track_id)
        return track_id

    # ── songs and their links ────────────────────────────────────────────

    def _known_track(self, title: str, artist: str) -> dict | None:
        track_id = self._track_id_for(title, artist)
        if track_id is None:
            return None
        row = self._one(
            "SELECT u.*, t.title, t.artist FROM urls u "
            "JOIN tracks t ON t.id = u.track_id LEFT JOIN votes v ON v.url = u.url "
            "WHERE u.track_id = ? AND COALESCE(v.down, 0) <= COALESCE(v.up, 0) "
            "ORDER BY (COALESCE(v.up, 0) > COALESCE(v.down, 0)) DESC, "
            "u.score DESC, u.added_at LIMIT 1",
            track_id,
        )
        return _track_data(row) if row else None

    async def known_track(self, title: str, artist: str) -> dict | None:
        """The link already chosen for this song, as track data — the
        confirmed one if people confirmed one, else the best-scoring that
        nobody rejected. None when the song is unknown or has no usable link."""
        return await self._call(self._known_track, title, artist)

    def _is_dead(self, title: str, artist: str) -> bool:
        track_id = self._track_id_for(title, artist)
        if track_id is None:
            return False
        row = self._one("SELECT dead_at FROM tracks WHERE id = ?", track_id)
        return bool(row and row["dead_at"] and self.clock() - row["dead_at"] < DEAD_TTL_S)

    async def is_dead(self, title: str, artist: str) -> bool:
        """Was this song looked for recently and not found?"""
        return bool(await self._call(self._is_dead, title, artist, default=False))

    def _mark_dead(self, title: str, artist: str, source: str) -> None:
        track_id = self._ensure_track(title, artist, source)
        self._db.execute(
            "UPDATE tracks SET dead_at = ? WHERE id = ?", (self.clock(), track_id)
        )

    async def mark_dead(self, title: str, artist: str, *, source: str = "build") -> None:
        await self._call(self._mark_dead, title, artist, source)

    def _remember(self, title: str, artist: str, track: dict,
                  match: Match | None, source: str) -> int | None:
        url = track.get("url") or ""
        if not url or not norm(title):
            return None
        track_id = self._ensure_track(title, artist, source, url)
        reading = match.reading if match else None
        if reading is not None and reading.source == MUSIC:
            # A music result's own title and performer are clean data: the
            # song is also known under them from now on.
            self._add_alias(track.get("title") or "", track.get("artist") or "", track_id)
        self._db.execute(
            "INSERT OR IGNORE INTO urls (url, track_id, video_title, channel, "
            "thumbnail, duration, how, score, features, added_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                url, track_id, track.get("title") or "", track.get("artist") or "",
                track.get("thumbnail") or "", int(track.get("duration") or 0),
                match.how if match else "", match.score if match else 0.0,
                json.dumps(reading.features() if reading else {}),
                self.clock(),
            ),
        )
        self._db.execute("UPDATE tracks SET dead_at = NULL WHERE id = ?", (track_id,))
        return track_id

    async def remember(
        self, title: str, artist: str, track: dict, match: Match | None = None,
        *, source: str = "build",
    ) -> int | None:
        """File `track` (title/artist/url/thumbnail/duration) as the link for
        the song `title` by `artist`. `match` is how it was chosen. Returns
        the track id."""
        return await self._call(self._remember, title, artist, track, match, source)

    def _add_songs(self, songs: list[tuple[str, str]], source: str) -> int:
        added = 0
        for title, artist in songs:
            if not norm(title) or self._track_id_for(title, artist) is not None:
                continue
            self._add_alias(title, artist, self._new_track(title, artist, source))
            added += 1
        return added

    async def add_songs(self, songs: Iterable[tuple[str, str]], *, source: str) -> int:
        """Note songs (title, artist) that exist, before any link is known
        for them. Returns how many were new."""
        return await self._call(self._add_songs, list(songs), source, default=0) or 0

    # ── links people rejected ────────────────────────────────────────────

    def _rejected_urls(self) -> set[str]:
        if self._rejected is None:
            self._rejected = {
                r["url"] for r in self._all("SELECT url FROM votes WHERE down > up")
            }
        return set(self._rejected)

    async def rejected(self) -> set[str]:
        """Every link marked as the wrong version. Never chosen again."""
        return await self._call(self._rejected_urls, default=set()) or set()

    # ── "play <these words>" ─────────────────────────────────────────────

    def _query_url(self, query: str) -> str | None:
        key = norm(query)
        row = self._one("SELECT url, at FROM queries WHERE key = ?", key) if key else None
        if row is None or row["url"] in self._rejected_urls():
            return None
        confirmed = self._one(
            "SELECT 1 FROM votes WHERE url = ? AND up > down", row["url"]
        )
        if not confirmed and self.clock() - row["at"] > QUERY_TTL_S:
            return None
        self._db.execute("UPDATE queries SET hits = hits + 1 WHERE key = ?", (key,))
        return row["url"]

    async def query_url(self, query: str) -> str | None:
        """The link played last time these words were asked for, if it is
        still to be trusted."""
        return await self._call(self._query_url, query)

    def _remember_query(self, query: str, track: dict, match: Match | None) -> None:
        url, key = track.get("url") or "", norm(query)
        if not url or not key:
            return
        self._db.execute(
            "INSERT INTO queries (key, url, at) VALUES (?, ?, ?) "
            "ON CONFLICT (key) DO UPDATE SET url = excluded.url, at = excluded.at",
            (key, url, self.clock()),
        )
        if match is not None and match.reading.source == MUSIC:
            # Found as a song: its title and performer are known, so it is a
            # catalog track like any other.
            self._remember(
                track.get("title") or "", track.get("artist") or "", track, match, "play"
            )

    async def remember_query(self, query: str, track: dict, match: Match | None) -> None:
        await self._call(self._remember_query, query, track, match)

    # ── what was played, and how it went ─────────────────────────────────

    def _note_play(self, server_id: str, track: dict) -> None:
        url = track.get("url") or ""
        if not url:
            return
        self._db.execute(
            "INSERT INTO seen (hash, url, title, artist, at) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT (hash) DO UPDATE SET at = excluded.at",
            (url_key(url), url, str(track.get("title") or ""),
             str(track.get("artist") or ""), self.clock()),
        )
        self._db.execute(
            "UPDATE tracks SET plays = plays + 1 "
            "WHERE id = (SELECT track_id FROM urls WHERE url = ?)", (url,),
        )

    async def note_play(self, server_id: str, track: dict) -> None:
        await self._call(self._note_play, server_id, track)

    def _signal(self, server_id: str, url: str, kind: str, context: str) -> None:
        row = self._one("SELECT track_id, features FROM urls WHERE url = ?", url)
        self._db.execute(
            "INSERT INTO signals (at, server_id, url, track_id, kind, context, features) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (self.clock(), server_id, url, row["track_id"] if row else None, kind,
             context, row["features"] if row else "{}"),
        )

    async def note_end(self, server_id: str, url: str, *, finished: bool,
                       position_s: int | None = None) -> None:
        """A track stopped playing: it ran to its end, or was skipped at
        `position_s` (None: nobody knows where). The song rests after either
        (catalog/suggest.py), longest after a skip that is known to be early."""
        if url:
            await self._call(
                self._signal, server_id, url,
                "finish" if finished else "skip",
                "" if position_s is None else str(max(0, int(position_s))),
            )

    def _seen(self, key: str) -> dict | None:
        row = self._one("SELECT url, title, artist FROM seen WHERE hash = ?", key)
        return dict(row) if row else None

    async def seen(self, key: str) -> dict | None:
        """The played link a `url_key` stands for."""
        return await self._call(self._seen, key)

    # ── what people said about it ────────────────────────────────────────

    def _serve(self, server_id: str, topic: str, label: str, urls: list[str]) -> None:
        now = self.clock()
        for url in urls:
            row = self._one("SELECT track_id FROM urls WHERE url = ?", url)
            self._db.execute(
                "INSERT INTO served (server_id, url, track_id, topic, label, at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (server_id, url, row["track_id"] if row else None, topic, label, now),
            )

    async def serve(self, server_id: str, topic: str, label: str,
                    urls: Iterable[str]) -> None:
        """An AI playlist for `topic` put these links in front of a server."""
        if topic:
            await self._call(self._serve, server_id, topic, label, list(urls))

    def _served_for(self, server_id: str, url: str) -> sqlite3.Row | None:
        return self._one(
            "SELECT topic, label, track_id FROM served WHERE server_id = ? AND url = ? "
            "ORDER BY at DESC, rowid DESC LIMIT 1", server_id, url,
        )

    def _vote(self, url: str, column: str) -> None:
        self._db.execute(
            f"INSERT INTO votes (url, {column}) VALUES (?, 1) "
            f"ON CONFLICT (url) DO UPDATE SET {column} = {column} + 1", (url,),
        )
        self._rejected = None

    def _topic_vote(self, topic: str, track_id: int, column: str) -> None:
        self._db.execute(
            f"INSERT INTO topic_votes (topic, track_id, {column}) VALUES (?, ?, 1) "
            f"ON CONFLICT (topic, track_id) DO UPDATE SET {column} = {column} + 1",
            (topic, track_id),
        )

    def _feedback(self, server_id: str, url: str, verdict: str) -> dict:
        served = self._served_for(server_id, url)
        topic = served["topic"] if served else ""
        label = served["label"] if served else ""
        fit_track = served["track_id"] if served else None
        if verdict == "good":
            # The right recording — and, when an AI playlist chose it, the
            # right song for what was asked.
            self._vote(url, "up")
            if fit_track is not None:
                self._topic_vote(topic, fit_track, "up")
        elif verdict == "wrong":
            self._vote(url, "down")
        elif verdict == "unfit":
            if fit_track is None:
                return {"ok": False, "why": "no-context"}
            self._topic_vote(topic, fit_track, "down")
        else:
            return {"ok": False, "why": "unknown"}
        self._signal(server_id, url, verdict, topic)
        votes = self._one("SELECT up, down FROM votes WHERE url = ?", url)
        return {
            "ok": True, "verdict": verdict, "label": label,
            "rejected": bool(votes and votes["down"] > votes["up"]),
            "known": self._one("SELECT 1 FROM urls WHERE url = ?", url) is not None,
        }

    async def feedback(self, server_id: str, url: str, verdict: str) -> dict:
        """Count one judgement of `url`. People place theirs through
        `correct`, which counts each person once.

        "good"  — the right recording (and a good fit, if an AI playlist
                  chose it): counts toward confirming the link. No button
                  says this: a 👍 is about taste (`rate`).
        "wrong" — a cover, a live cut, the wrong video: counts toward
                  rejecting the link, which then is never chosen again.
        "unfit" — the right song in the wrong playlist: counts against the
                  song for the request it was chosen for, and nowhere else.

        Answers {"ok", "verdict", "label", "rejected", "known"}; "ok" is
        False (with "why") when the vote could not be placed."""
        return await self._call(
            self._feedback, server_id, url, verdict,
            default={"ok": False, "why": "unavailable"},
        ) or {"ok": False, "why": "unavailable"}

    async def feedback_state(self, server_id: str, url: str) -> dict:
        """Where `url` stands, for showing the buttons next to it: how many
        people like and dislike the song, whether the link is rejected, and —
        when an AI playlist chose it for this server — the request "Doesn't
        fit" would be about. Counts only, never who."""
        def read() -> dict:
            votes = self._one("SELECT up, down FROM votes WHERE url = ?", url)
            served = self._served_for(server_id, url)
            liked = {r["value"]: r["n"] for r in self._all(
                "SELECT value, COUNT(DISTINCT user_id) AS n FROM ratings "
                f"WHERE {_SAME_SONG} GROUP BY value", url, url,
            )}
            return {
                "up": liked.get(1, 0), "down": liked.get(-1, 0),
                "rejected": bool(votes and votes["down"] > votes["up"]),
                "canUnfit": served is not None,
                "label": served["label"] if served else "",
            }
        blank = {"up": 0, "down": 0, "rejected": False, "canUnfit": False, "label": ""}
        return await self._call(read, default=blank) or blank

    # ── what each person thinks (feedback.py) ────────────────────────────

    def _know_rater(self, user_id: str, name: str) -> None:
        self._db.execute(
            "INSERT INTO raters (user_id, name) VALUES (?, ?) ON CONFLICT (user_id) "
            "DO UPDATE SET name = excluded.name WHERE excluded.name != ''",
            (user_id, name),
        )

    def _opinion(self, user_id: str, server_id: str, url: str) -> dict:
        row = self._one(
            f"SELECT value FROM ratings WHERE user_id = ? AND {_SAME_SONG} "
            "ORDER BY at DESC LIMIT 1", user_id, url, url,
        )
        served = self._served_for(server_id, url)
        placed = {(r["kind"], r["topic"]) for r in self._all(
            "SELECT kind, topic FROM corrections WHERE user_id = ? AND url = ?", user_id, url,
        )}
        return {
            "value": row["value"] if row else 0,
            "wrong": ("wrong", "") in placed,
            "unfit": served is not None and ("unfit", served["topic"]) in placed,
        }

    async def opinion(self, user_id: str, server_id: str, url: str) -> dict | None:
        """What this person said about what is playing: {"value": 1 | 0 | -1,
        "wrong", "unfit"}; None when it cannot be read."""
        return await self._call(self._opinion, user_id, server_id, url)

    async def rate(
        self, user_id: str, name: str, server_id: str, track: dict, value: int,
    ) -> dict | None:
        """This person likes (1) or dislikes (-1) the song `track` (url,
        title, artist) is, or takes back what they said (0). Answers their
        `opinion`, None when it could not be stored."""
        def write() -> dict:
            url = track["url"]
            self._know_rater(user_id, name)
            self._db.execute(
                f"DELETE FROM ratings WHERE user_id = ? AND {_SAME_SONG}", (user_id, url, url)
            )
            if value:
                self._db.execute(
                    "INSERT INTO ratings (user_id, url, value, title, artist, server_id, at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (user_id, url, 1 if value > 0 else -1, track.get("title") or "",
                     track.get("artist") or "", server_id, self.clock()),
                )
            return self._opinion(user_id, server_id, url)
        return await self._call(write)

    async def correct(
        self, user_id: str, name: str, server_id: str, url: str, kind: str, on: bool,
    ) -> dict:
        """This person says the link is the "wrong" version, or the song
        "unfit" for the request it was chosen for — or (`on` False) takes it
        back. Each person counts once. Answers their `opinion` with "ok" and
        `feedback`'s "label" and "rejected"; "ok" False (with "why") when it
        could not be placed."""
        def write() -> dict:
            served = self._served_for(server_id, url)
            if kind not in ("wrong", "unfit"):
                return {"ok": False, "why": "unknown"}
            if kind == "unfit" and (served is None or served["track_id"] is None):
                return {"ok": False, "why": "no-context"}
            topic = served["topic"] if kind == "unfit" else ""
            said = (user_id, url, kind, topic)
            if on:
                self._know_rater(user_id, name)
                if self._db.execute(
                    "INSERT OR IGNORE INTO corrections (user_id, url, kind, topic, at) "
                    "VALUES (?, ?, ?, ?, ?)", (*said, self.clock()),
                ).rowcount:
                    self._feedback(server_id, url, kind)
            elif self._db.execute(
                "DELETE FROM corrections WHERE user_id = ? AND url = ? AND kind = ? "
                "AND topic = ?", said,
            ).rowcount:
                if kind == "wrong":
                    self._db.execute(
                        "UPDATE votes SET down = MAX(0, down - 1) WHERE url = ?", (url,)
                    )
                    self._rejected = None
                else:
                    self._db.execute(
                        "UPDATE topic_votes SET down = MAX(0, down - 1) "
                        "WHERE topic = ? AND track_id = ?", (topic, served["track_id"]),
                    )
            votes = self._one("SELECT up, down FROM votes WHERE url = ?", url)
            return {
                "ok": True, **self._opinion(user_id, server_id, url),
                "label": served["label"] if served else "",
                "rejected": bool(votes and votes["down"] > votes["up"]),
            }
        return await self._call(write) or {"ok": False, "why": "unavailable"}

    async def file_playlist(self, key: str, server_id: str, name: str, facts: dict) -> None:
        """Note an AI playlist and what it was asked for: the context a
        rating of it needs. `facts` is the saved playlist."""
        def text(field: str) -> str:
            value = facts.get(field)
            return value if isinstance(value, str) else ""

        def write() -> None:
            stats, asked = facts.get("stats"), facts.get("requestedCount")
            picked = stats.get("picked") if isinstance(stats, dict) else 0
            self._db.execute(
                "INSERT OR IGNORE INTO playlists (key, server_id, name, prompt, topic, "
                "source, model, effort, requested, picked, at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (key, server_id, name, text("prompt"), text("topic"), text("source"),
                 text("model"), text("effort"), asked if isinstance(asked, int) else 0,
                 picked if isinstance(picked, int) else 0, self.clock()),
            )
        await self._call(write)

    async def rate_playlist(
        self, user_id: str, name: str, key: str, value: int | None,
    ) -> dict | None:
        """This person says the AI playlist `key` answers its request well
        (1) or badly (-1), or takes that back (0). None as `value` leaves
        their answer as it is. Returns {"value", "up", "down", "server_id",
        "name"}, or None when there is no such playlist on file."""
        def write() -> dict | None:
            playlist = self._one("SELECT server_id, name FROM playlists WHERE key = ?", key)
            if playlist is None:
                return None
            if value is not None:
                self._know_rater(user_id, name)
                self._db.execute(
                    "DELETE FROM playlist_ratings WHERE user_id = ? AND key = ?", (user_id, key)
                )
            if value:
                self._db.execute(
                    "INSERT INTO playlist_ratings (user_id, key, value, at) VALUES (?, ?, ?, ?)",
                    (user_id, key, 1 if value > 0 else -1, self.clock()),
                )
            counts = {r["value"]: r["n"] for r in self._all(
                "SELECT value, COUNT(*) AS n FROM playlist_ratings WHERE key = ? "
                "GROUP BY value", key,
            )}
            mine = self._one(
                "SELECT value FROM playlist_ratings WHERE user_id = ? AND key = ?", user_id, key,
            )
            return {
                **dict(playlist), "value": mine["value"] if mine else 0,
                "up": counts.get(1, 0), "down": counts.get(-1, 0),
            }
        return await self._call(write)

    async def playlist_opinions(self, user_id: str, server_id: str) -> dict[str, int]:
        """This person's ratings of this server's AI playlists: key -> value."""
        def read() -> dict[str, int]:
            return {r["key"]: r["value"] for r in self._all(
                "SELECT r.key, r.value FROM playlist_ratings r "
                "JOIN playlists p ON p.key = r.key "
                "WHERE r.user_id = ? AND p.server_id = ?", user_id, server_id,
            )}
        return await self._call(read, default={}) or {}

    def _was_served(self, server_id: str, url: str) -> bool:
        return self._served_for(server_id, url) is not None

    async def was_served(self, server_id: str, url: str) -> bool:
        """Did an AI playlist put this link in front of this server? (Only
        then does "doesn't fit" mean anything.)"""
        return bool(await self._call(self._was_served, server_id, url, default=False))

    def _unfit(self, topic: str) -> set[str]:
        rows = self._all(
            "SELECT a.key FROM topic_votes v JOIN aliases a ON a.track_id = v.track_id "
            "WHERE v.topic = ? AND v.down > v.up", topic,
        )
        return {r["key"] for r in rows}

    async def unfit(self, topic: str) -> set[str]:
        """Every spelling (alias_key) of the songs voted out of `topic`."""
        return await self._call(self._unfit, topic, default=set()) or set()

    # ── what a song is like (catalog/enrich.py fills this in) ────────────

    def _pending_enrichment(self, limit: int) -> list[dict]:
        rows = self._all(
            "SELECT id, title, artist, year, genre, enriched_at IS NOT NULL AS again "
            "FROM tracks "
            "WHERE (enriched_at IS NULL OR described_as < ?) AND enrich_tries < ? "
            # Songs with no description at all before those with an old one;
            # then songs with a playable link: they are the ones a playlist
            # can use the moment they are described.
            "ORDER BY enriched_at IS NOT NULL, "
            "EXISTS (SELECT 1 FROM urls u WHERE u.track_id = tracks.id) DESC, "
            "enrich_tries, added_at LIMIT ?",
            DESCRIPTION_VERSION, ENRICH_MAX_TRIES, limit,
        )
        return [{**dict(r), "again": bool(r["again"])} for r in rows]

    async def pending_enrichment(self, limit: int) -> list[dict]:
        """Tracks (id, title, artist, year, genre) to describe, oldest first:
        those never described, then — `again` — those whose description is
        of an earlier DESCRIPTION_VERSION."""
        return await self._call(self._pending_enrichment, limit, default=[]) or []

    def _save_enrichment(self, track_id: int, facts: dict | None,
                         tags: dict | None, embedding: bytes | None,
                         about_embedding: bytes | None,
                         embed_model: str, complete: bool) -> None:
        self._db.execute(
            "UPDATE tracks SET enrich_tries = enrich_tries + 1 WHERE id = ?", (track_id,)
        )
        if facts:
            # COALESCE the other way round for the year: a release date from
            # a store beats a model's recollection, never the reverse.
            self._db.execute(
                "UPDATE tracks SET year = COALESCE(?, year), "
                "release_date = COALESCE(?, release_date), genre = COALESCE(?, genre), "
                "duration = COALESCE(?, duration) WHERE id = ?",
                (facts.get("year"), facts.get("release_date"), facts.get("genre"),
                 facts.get("duration"), track_id),
            )
        if tags is None:
            return          # not described yet: it stays pending
        if complete:
            self._db.execute(
                "UPDATE tracks SET described_as = ?, enrich_tries = 0 WHERE id = ?",
                (DESCRIPTION_VERSION, track_id),
            )
        if tags.get("known") is False and self._one(
            "SELECT 1 FROM tracks WHERE id = ? AND enriched_at IS NOT NULL", track_id,
        ):
            return          # known before, not this time: what it has stands
        self._db.execute(
            "UPDATE tracks SET year = COALESCE(year, ?), language = ?, about = ?, "
            "enriched_at = ? WHERE id = ?",
            (tags.get("year"), tags.get("language") or None, tags.get("about") or "",
             self.clock(), track_id),
        )
        self._db.execute("DELETE FROM tags WHERE track_id = ?", (track_id,))
        for kind in ("genre", "mood"):
            for tag in tags.get(f"{kind}s") or ():
                self._db.execute(
                    "INSERT OR IGNORE INTO tags (track_id, kind, tag) VALUES (?, ?, ?)",
                    (track_id, kind, tag),
                )
        if embedding:
            self._db.execute(
                "UPDATE tracks SET embedding = ?, about_embedding = ?, embed_model = ? "
                "WHERE id = ?",
                (embedding, about_embedding, embed_model, track_id),
            )

    async def save_enrichment(
        self, track_id: int, *, facts: dict | None = None, tags: dict | None = None,
        embedding: bytes | None = None, about_embedding: bytes | None = None,
        embed_model: str = "", complete: bool = True,
    ) -> None:
        """Store what was learned about a track, and count the attempt.

        `facts` are from a music store (year, release_date, genre, duration);
        `tags` are the model's description (about, year, language, genres,
        moods). A track counts as described, and is offered, once it has
        `tags`. Without them, or while not `complete` (its embedding is still
        missing), it is tried again, up to ENRICH_MAX_TRIES times."""
        await self._call(
            self._save_enrichment, track_id, facts, tags, embedding,
            about_embedding, embed_model,
            complete,
        )

    def _describe(self, track_id: int) -> dict | None:
        row = self._one(
            "SELECT id, title, artist, year, release_date, genre, duration, language, "
            "about, enriched_at FROM tracks WHERE id = ?", track_id,
        )
        if row is None:
            return None
        tags = self._all("SELECT kind, tag FROM tags WHERE track_id = ? ORDER BY tag", track_id)
        return {
            **dict(row),
            "genres": [t["tag"] for t in tags if t["kind"] == "genre"],
            "moods": [t["tag"] for t in tags if t["kind"] == "mood"],
        }

    async def describe(self, title: str, artist: str) -> dict | None:
        """Everything known about one song, or None."""
        def find() -> dict | None:
            track_id = self._track_id_for(title, artist)
            return self._describe(track_id) if track_id is not None else None
        return await self._call(find)

    def _facts(self, songs: list[tuple[str, str]]) -> list[dict]:
        out = []
        for title, artist in songs:
            track_id = self._track_id_for(title, artist)
            row = self._one(
                "SELECT year, release_date, language FROM tracks WHERE id = ?", track_id,
            ) if track_id is not None else None
            out.append({k: v for k, v in dict(row).items() if v} if row else {})
        return out

    async def facts(self, songs: Iterable[tuple[str, str]]) -> list[dict]:
        """What is known of each song (title, artist) that a request can be
        checked against: year, release_date, language. One dict per song, in
        order, with only the facts there are."""
        songs = list(songs)
        found = await self._call(self._facts, songs)
        return found if found is not None else [{} for _ in songs]

    def _save_facts(self, title: str, artist: str, facts: dict) -> None:
        track_id = self._track_id_for(title, artist)
        if track_id is not None:
            self._db.execute(
                "UPDATE tracks SET year = COALESCE(?, year), "
                "release_date = COALESCE(?, release_date), genre = COALESCE(?, genre), "
                "duration = COALESCE(?, duration) WHERE id = ?",
                (facts.get("year"), facts.get("release_date"), facts.get("genre"),
                 facts.get("duration"), track_id),
            )

    async def save_facts(self, title: str, artist: str, facts: dict) -> None:
        """Keep what a music store said of a song the catalog knows. Not a
        description: the song is still described in its turn."""
        await self._call(self._save_facts, title, artist, facts)

    # ── asking the catalog for songs (catalog/retrieve.py ranks them) ────

    async def described(self) -> int:
        """How many tracks can be offered to a request at all."""
        def count() -> int:
            return self._one(
                "SELECT COUNT(*) FROM tracks WHERE enriched_at IS NOT NULL"
            )[0]
        return await self._call(count, default=0) or 0

    def _last_here(self, server_id: str) -> dict[int, float]:
        """track id -> when it was last in front of this server, whichever
        way: in an AI playlist, played, or suggested on the dashboard."""
        return {row["track_id"]: row["at"] for row in self._all(
            "SELECT track_id, MAX(at) AS at FROM ("
            "  SELECT track_id, at FROM served WHERE server_id = ?1 "
            "  UNION ALL SELECT track_id, at FROM signals "
            "    WHERE server_id = ?1 AND kind IN ('finish', 'skip') "
            "  UNION ALL SELECT track_id, seen_at FROM suggestions "
            "    WHERE server_id = ?1 AND seen_at IS NOT NULL) "
            "WHERE track_id IS NOT NULL GROUP BY track_id", server_id,
        )}

    def _search(self, year_from: int | None, year_to: int | None,
                server_id: str, topic: str, embed_model: str) -> list[dict]:
        where, params = ["t.enriched_at IS NOT NULL"], []
        where.append("(t.dead_at IS NULL OR t.dead_at < ?)")
        params.append(self.clock() - DEAD_TTL_S)
        if year_from is not None:
            where.append("t.year >= ?")
            params.append(year_from)
        if year_to is not None:
            where.append("t.year <= ?")
            params.append(year_to)
        rows = self._all(
            "SELECT t.id, t.title, t.artist, t.year, t.release_date, "
            "t.language, t.plays, t.embedding, t.about_embedding, t.embed_model, "
            "(SELECT group_concat(tag, '|') FROM tags g "
            "  WHERE g.track_id = t.id AND g.kind = 'genre') AS genres, "
            "(SELECT group_concat(tag, '|') FROM tags g "
            "  WHERE g.track_id = t.id AND g.kind = 'mood') AS moods, "
            "(SELECT up - down FROM topic_votes v "
            "  WHERE v.track_id = t.id AND v.topic = ?) AS fit "
            f"FROM tracks t WHERE {' AND '.join(where)} LIMIT ?",
            topic, *params, SEARCH_SCAN_MAX,
        )
        here = self._last_here(server_id) if server_id else {}
        out = []
        for row in rows:
            item = {**dict(row), "served_at": here.get(row["id"])}
            item["genres"] = (row["genres"] or "").split("|") if row["genres"] else []
            item["moods"] = (row["moods"] or "").split("|") if row["moods"] else []
            # Kept packed (4 bytes a number, not a Python float each): a
            # few thousand of these are held at once. A vector from another
            # embeddings model is not comparable, so it is left out.
            comparable = not embed_model or row["embed_model"] == embed_model
            for column in ("embedding", "about_embedding"):
                vector = array.array("f")
                if row[column] and comparable:
                    vector.frombytes(row[column])
                item[column] = vector
            del item["embed_model"]
            out.append(item)
        return out

    async def search(
        self, *, year_from: int | None = None, year_to: int | None = None,
        server_id: str = "", topic: str = "", embed_model: str = "",
    ) -> list[dict]:
        """Every described, findable track — within a span of years, when
        one is given — with what a ranking needs: tags, the embeddings (only
        those made by `embed_model`, when that is given), when it was last in
        front of `server_id` (`served_at`), and its net votes for `topic`."""
        return await self._call(
            self._search, year_from, year_to, server_id, topic, embed_model,
            default=[],
        ) or []

    # ── growing on its own (catalog/grow.py) ─────────────────────────────

    async def grow_state(self, key: str) -> dict:
        """{"at", "count", "label"} for a grow source or day; zeros when
        unknown."""
        blank = {"at": 0.0, "count": 0, "label": ""}

        def get() -> dict:
            row = self._one("SELECT at, count, label FROM grow WHERE key = ?", key)
            return dict(row) if row else dict(blank)
        return await self._call(get, default=None) or dict(blank)

    async def set_grow_state(
        self, key: str, *, at: float, count: int = 0, label: str = "",
    ) -> None:
        def put() -> None:
            self._db.execute(
                "INSERT INTO grow (key, at, count, label) VALUES (?, ?, ?, ?) "
                "ON CONFLICT (key) DO UPDATE SET at = excluded.at, "
                "count = excluded.count, label = excluded.label",
                (key, at, count, label),
            )
        await self._call(put)

    async def names_by(self, performer: str, limit: int) -> list[str]:
        """Songs whose artist carries every word of `performer`, newest
        first, as "Artist - Title": what a search about that artist is told
        it need not find again."""
        words = _words(performer).split()

        def names() -> list[str]:
            if not words:
                return []
            where = " AND ".join("artist_words LIKE ?" for _ in words)
            return [
                f"{r['artist']} - {r['title']}".strip(" -") for r in self._all(
                    f"SELECT title, artist FROM tracks WHERE {where} "
                    "ORDER BY added_at DESC, id DESC LIMIT ?",
                    *(f"% {word} %" for word in words), limit,
                )
            ]
        return await self._call(names, default=[]) or []

    async def growth(self, *, days: int = 7) -> dict:
        """What the dashboard shows of the catalog: its sizes, and how
        many songs arrived in the last `days`."""
        def read() -> dict:
            since = self.clock() - days * 86400
            return {
                **self._stats(),
                "addedLately": self._one(
                    "SELECT COUNT(*) FROM tracks WHERE added_at >= ?", since
                )[0],
            }
        return await self._call(read, default={}) or {}

    async def grow_unseen(self, urls: Iterable[str]) -> list[str]:
        """Those of `urls` no grow pass has looked at, and that are not
        already some track's link — in the order given."""
        def unseen() -> list[str]:
            out = []
            for url in urls:
                if self._one(
                    "SELECT 1 FROM grow_seen WHERE url = ? "
                    "UNION ALL SELECT 1 FROM urls WHERE url = ?", url, url,
                ) is None:
                    out.append(url)
            return out
        return await self._call(unseen, default=[]) or []

    async def mark_grow_seen(self, url: str) -> None:
        def mark() -> None:
            self._db.execute(
                "INSERT OR IGNORE INTO grow_seen (url, at) VALUES (?, ?)",
                (url, self.clock()),
            )
        await self._call(mark)

    async def pending_links(self, limit: int) -> list[dict]:
        """Songs (title, artist) known by name only: no link yet, and not
        looked for in vain. Newest first — what was just added is what is
        most likely to be asked for next."""
        def pending() -> list[dict]:
            return [dict(r) for r in self._all(
                "SELECT title, artist FROM tracks t WHERE dead_at IS NULL "
                "AND NOT EXISTS (SELECT 1 FROM urls u WHERE u.track_id = t.id) "
                "ORDER BY added_at DESC, id DESC LIMIT ?", limit,
            )]
        return await self._call(pending, default=[]) or []

    async def artist_names(self, limit: int) -> list[str]:
        """The artists with the most songs here, most first: names a
        misheard request is likely to have meant."""
        def names() -> list[str]:
            return [
                r["artist"] for r in self._all(
                    "SELECT artist, COUNT(*) AS n FROM tracks WHERE artist != '' "
                    "GROUP BY artist ORDER BY n DESC, artist LIMIT ?", limit,
                )
            ]
        return await self._call(names, default=[]) or []

    async def recent_names(self, limit: int) -> list[str]:
        """The most recently added songs as "Artist - Title": what a search
        for new releases is told it need not find again."""
        def names() -> list[str]:
            return [
                f"{r['artist']} - {r['title']}".strip(" -") for r in self._all(
                    "SELECT title, artist FROM tracks ORDER BY added_at DESC, id DESC LIMIT ?",
                    limit,
                )
            ]
        return await self._call(names, default=[]) or []

    # ── the whole catalog, for the dashboard (state/catalog_tracks.py) ───

    @property
    def revision(self) -> int:
        """Goes up whenever anything in the file is written (the bot is its
        only writer): the same number twice means nothing to read again."""
        return self._db.total_changes

    def _listing(self, limit: int) -> list[dict]:
        tracks = self._all(
            "SELECT id, title, artist, source, added_at, dead_at, plays, year, "
            "release_date, duration, language, about, enriched_at FROM tracks "
            "ORDER BY id DESC LIMIT ?", limit,
        )
        if not tracks:
            return []
        oldest = tracks[-1]["id"]
        # Each track's links, the one that would be played first — the same
        # order as _known_track, so the list never shows another link.
        best: dict[int, sqlite3.Row] = {}
        for row in self._all(
            "SELECT u.track_id, u.url, u.thumbnail, u.duration, "
            "COALESCE(v.up, 0) AS up, COALESCE(v.down, 0) AS down "
            "FROM urls u LEFT JOIN votes v ON v.url = u.url WHERE u.track_id >= ? "
            "ORDER BY COALESCE(v.down, 0) > COALESCE(v.up, 0), "
            "COALESCE(v.up, 0) > COALESCE(v.down, 0) DESC, u.score DESC, u.added_at",
            oldest,
        ):
            best.setdefault(row["track_id"], row)
        tags: dict[tuple[int, str], list[str]] = {}
        for row in self._all(
            "SELECT track_id, kind, tag FROM tags WHERE track_id >= ? ORDER BY tag", oldest,
        ):
            tags.setdefault((row["track_id"], row["kind"]), []).append(row["tag"])
        out = []
        for t in tracks:
            link = best.get(t["id"])
            rejected = link is not None and link["down"] > link["up"]
            usable = link is not None and not rejected
            out.append({
                "id": t["id"], "title": t["title"], "artist": t["artist"],
                "source": t["source"], "addedAt": t["added_at"], "plays": t["plays"],
                "year": t["year"], "released": t["release_date"],
                "language": t["language"],
                "genres": tags.get((t["id"], "genre"), []),
                "moods": tags.get((t["id"], "mood"), []),
                "described": t["enriched_at"] is not None, "about": t["about"],
                "url": link["url"] if usable else "",
                "thumbnail": link["thumbnail"] if usable else "",
                "duration": (link["duration"] if usable else 0) or t["duration"] or 0,
                "up": link["up"] if link else 0, "down": link["down"] if link else 0,
                "state": (
                    "ready" if usable else "rejected" if rejected
                    else "missing" if t["dead_at"] else "waiting"
                ),
            })
        return out

    async def listing(self, limit: int) -> list[dict] | None:
        """The newest `limit` tracks with everything known about each, newest
        first. "state" is "ready" (has a link to play), "waiting" (not looked
        up yet), "missing" (looked for in vain) or "rejected" (people marked
        its only links wrong). None — not [] — when it could not be read:
        the caller must not take a failure for an empty catalog."""
        return await self._call(self._listing, limit, default=None)

    def _embedded(self, limit: int, embed_model: str) -> list[dict]:
        rows = self._all(
            "SELECT id, embedding, about_embedding, "
            "(SELECT group_concat(tag, '|') FROM (SELECT tag FROM tags g "
            "  WHERE g.track_id = t.id AND g.kind = 'genre' ORDER BY tag)) AS genres, "
            "(SELECT group_concat(tag, '|') FROM (SELECT tag FROM tags g "
            "  WHERE g.track_id = t.id AND g.kind = 'mood' ORDER BY tag)) AS moods "
            "FROM tracks t WHERE embedding IS NOT NULL AND embed_model = ? "
            "ORDER BY id DESC LIMIT ?", embed_model, limit,
        )
        out = []
        for row in rows:
            item: dict = {"id": row["id"]}
            for kind in ("genres", "moods"):
                item[kind] = row[kind].split("|") if row[kind] else []
            for column in ("embedding", "about_embedding"):
                item[column] = array.array("f", row[column] or b"")
            out.append(item)
        return out

    async def embedded(self, limit: int, embed_model: str) -> list[dict] | None:
        """The newest `limit` tracks that have an embedding made by
        `embed_model`: {id, genres, moods, embedding, about_embedding}, for
        the map (catalog/songmap.py). None when it could not be read."""
        return await self._call(self._embedded, limit, embed_model, default=None)

    def _played(self, plays: dict[str, int], embed_model: str) -> list[dict]:
        out: dict[int, dict] = {}
        for url, count in plays.items():
            row = self._one(
                "SELECT t.id, t.embedding, t.about_embedding FROM urls u "
                "JOIN tracks t ON t.id = u.track_id WHERE u.url = ? "
                "AND t.embedding IS NOT NULL AND t.embed_model = ?", url, embed_model,
            )
            if row is None:
                continue
            song = out.setdefault(row["id"], {
                "id": row["id"], "plays": 0,
                "embedding": array.array("f", row["embedding"]),
                "about_embedding": array.array("f", row["about_embedding"] or b""),
            })
            song["plays"] += count
        return list(out.values())

    async def played(self, plays: dict[str, int], embed_model: str) -> list[dict]:
        """{link: times played} as the songs behind the links, with their
        embeddings, for catalog/taste.py. Links the catalog does not know,
        and songs not described yet, are left out."""
        return await self._call(self._played, plays, embed_model, default=[]) or []

    # ── suggesting songs (catalog/suggest.py chooses them) ───────────────

    def _suggestable(self, after: int, limit: int, embed_model: str) -> list[dict]:
        return [
            {
                "id": row["id"], "artist": row["artist"],
                "embedding": array.array("f", row["embedding"]),
                "about_embedding": array.array("f", row["about_embedding"] or b""),
            }
            for row in self._all(
                "SELECT id, artist, embedding, about_embedding FROM tracks t "
                "WHERE id > ? AND embedding IS NOT NULL AND embed_model = ? "
                "AND EXISTS (SELECT 1 FROM urls u LEFT JOIN votes v ON v.url = u.url "
                "  WHERE u.track_id = t.id AND COALESCE(v.down, 0) <= COALESCE(v.up, 0)) "
                "ORDER BY id LIMIT ?", after, embed_model, limit,
            )
        ]

    async def suggestable(self, after: int, limit: int, embed_model: str) -> list[dict] | None:
        """The next `limit` songs after id `after` that can be played and
        have an embedding: {id, artist, embedding, about_embedding}. In
        parts, so that a large catalog is never in memory all at once. None
        when it could not be read."""
        return await self._call(self._suggestable, after, limit, embed_model, default=None)

    def _ids_of(self, tracks: Iterable[dict]) -> list[int | None]:
        out = []
        for track in tracks:
            row = self._one("SELECT track_id FROM urls WHERE url = ?", track.get("url") or "")
            out.append(row["track_id"] if row else self._track_id_for(
                str(track.get("title") or ""), str(track.get("artist") or ""),
            ))
        return out

    async def ids_of(self, tracks: Iterable[dict]) -> set[int]:
        """The songs these tracks ({url, title, artist}) are, by link or else
        by name; without those the catalog does not know."""
        found = await self._call(self._ids_of, list(tracks), default=[]) or []
        return {i for i in found if i is not None}

    def _memory(self, server_id: str, history: list[tuple[dict, float]]) -> Memory:
        played: dict[int, float] = {}
        skipped: dict[int, float] = {}
        for track_id, (_, at) in zip(
            self._ids_of(track for track, _ in history), history, strict=True,
        ):
            if track_id is not None:
                played[track_id] = max(at, played.get(track_id, 0.0))
        # With MAX, SQLite takes the other columns from the row that has it:
        # how the song went the LAST time it played.
        for row in self._all(
            "SELECT track_id, kind, context, MAX(at) AS at FROM signals "
            "WHERE server_id = ? AND kind IN ('finish', 'skip') "
            "AND track_id IS NOT NULL GROUP BY track_id", server_id,
        ):
            song, at = row["track_id"], row["at"]
            played[song] = max(at, played.get(song, 0.0))
            seconds = row["context"]
            if row["kind"] == "skip" and seconds.isdigit() and int(seconds) < EARLY_S:
                skipped[song] = at
        return Memory(
            played=played, skipped=skipped,
            served={r["track_id"]: r["at"] for r in self._all(
                "SELECT track_id, MAX(at) AS at FROM served "
                "WHERE server_id = ? AND track_id IS NOT NULL GROUP BY track_id", server_id,
            )},
            suggested={r["track_id"]: (r["at"], r["times"]) for r in self._all(
                "SELECT track_id, times, MAX(seen_at) AS at FROM suggestions "
                "WHERE server_id = ? AND seen_at IS NOT NULL GROUP BY track_id", server_id,
            )},
        )

    async def memory(self, server_id: str, history: list[tuple[dict, float]]) -> Memory | None:
        """What happened to which song on this server, and when. `history`
        is its play log, (track, last played at): the catalog's own record
        begins later. None when it could not be read."""
        return await self._call(self._memory, server_id, history, default=None)

    def _suggestions(self, server_id: str) -> dict:
        rows = self._all(
            # Joined to the songs: one that was found to be another song
            # since is gone, and so is what it was suggested for.
            "SELECT s.track_id AS id, s.because, s.made_at, s.heard_at, "
            "EXISTS (SELECT 1 FROM signals g WHERE g.server_id = s.server_id "
            "  AND g.track_id = s.track_id AND g.kind IN ('finish', 'skip') "
            "  AND g.at >= s.made_at) AS taken "
            "FROM suggestions s JOIN tracks t ON t.id = s.track_id "
            "JOIN tracks b ON b.id = s.because "
            "WHERE s.server_id = ?1 AND s.made_at = "
            "  (SELECT MAX(made_at) FROM suggestions WHERE server_id = ?1) "
            "ORDER BY s.rowid", server_id,
        )
        return {
            "made": rows[0]["made_at"] if rows else 0,
            # By song: two of them may have turned out to be one since.
            "songs": list({
                r["id"]: {"id": r["id"], "because": r["because"], "heard": int(r["heard_at"])}
                for r in rows if not r["taken"]
            }.values()),
        }

    async def suggestions(self, server_id: str) -> dict | None:
        """The server's list: {"made", "songs": [{id, because, heard}]},
        without the songs played since it was made. None when it could not
        be read."""
        return await self._call(self._suggestions, server_id, default=None)

    def _suggest(self, server_id: str, made: int, songs: list[Suggestion]) -> None:
        # A list nobody looked at suggested nothing. And what is older than
        # any rest has nothing left to say.
        self._db.execute(
            "DELETE FROM suggestions WHERE (server_id = ? AND made_at < ? "
            "AND seen_at IS NULL) OR made_at < ?",
            (server_id, made, made - 2 * REST_LONGEST),
        )
        self._db.executemany(
            "INSERT INTO suggestions (server_id, track_id, because, made_at, times, heard_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [(server_id, s.id, s.because, made, s.times, s.heard) for s in songs],
        )

    async def suggest(self, server_id: str, made: int, songs: Iterable[Suggestion]) -> None:
        """Puts these on the list made at `made`: a new list, or more songs
        for the one there is."""
        await self._call(self._suggest, server_id, made, list(songs))

    async def saw_suggestions(self, server_id: str, made: int, songs: Iterable[int]) -> None:
        """Somebody looked at these songs of that list: they begin to rest."""
        def saw() -> None:
            now = self.clock()
            self._db.executemany(
                "UPDATE suggestions SET seen_at = ? WHERE server_id = ? "
                "AND track_id = ? AND made_at = ? AND seen_at IS NULL",
                [(now, server_id, song, made) for song in songs],
            )
        await self._call(saw)

    # ── numbers ──────────────────────────────────────────────────────────

    def _stats(self) -> dict:
        def count(sql: str) -> int:
            return self._one(sql)[0]
        return {
            "tracks": count("SELECT COUNT(*) FROM tracks"),
            "links": count("SELECT COUNT(*) FROM urls"),
            "confirmed": count("SELECT COUNT(*) FROM votes WHERE up > down"),
            "rejected": count("SELECT COUNT(*) FROM votes WHERE down > up"),
            "enriched": count("SELECT COUNT(*) FROM tracks WHERE enriched_at IS NOT NULL"),
            "playable": count(
                "SELECT COUNT(*) FROM tracks t WHERE EXISTS "
                "(SELECT 1 FROM urls u WHERE u.track_id = t.id)"
            ),
            "grown": count("SELECT COUNT(*) FROM tracks WHERE source = 'grow'"),
        }

    async def stats(self) -> dict:
        return await self._call(self._stats, default={}) or {}


def open_catalog(path: str) -> Catalog | None:
    """The catalog at `path`, or None — with one log line saying why — when
    no path is configured or the file cannot be opened. The bot is complete
    without it."""
    if not path:
        log.info("no CATALOG_PATH set: running without a track catalog")
        return None
    try:
        if path != ":memory:":
            os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        return Catalog(path)
    except (OSError, CatalogUnavailable) as exc:
        log.warning("track catalog unavailable (%s): running without one",
                    type(exc).__name__)
        return None
