"""Firestore repositories. Firestore is the single source of truth (ADR-0003).

Schema is the pre-existing contract shared with the web dashboard
(frontend/) — collections `servers`, `serverOwners`,
`sessionCodes` and the per-server subcollections. Field names must not
change without a coordinated frontend release.

The google-cloud-firestore client is synchronous; every public method here
is async and hops to a worker thread so Firestore latency never blocks the
gateway heartbeat.
"""

import asyncio
import random
import secrets
import string
from typing import Any

from firebase_admin import firestore
from google.api_core.exceptions import NotFound

# 6 chars is the dashboard's human-typeable format (frontend contract).
# secrets (CSPRNG) keeps codes unpredictable; codes are also single-session
# and invalidated on every session end, which bounds their exposure.
SESSION_CODE_LENGTH = 6


def generate_session_code(length: int = SESSION_CODE_LENGTH) -> str:
    chars = string.ascii_uppercase + string.digits
    return "".join(secrets.choice(chars) for _ in range(length))


class ServerRepository:
    def __init__(self, db: Any) -> None:
        self.db = db
        self._commands_version: dict[str, int] = {}

    async def _run(self, fn, *args):
        return await asyncio.to_thread(fn, *args)

    # ── activation ──────────────────────────────────────────────────────

    def _is_activated(self, server_id: str) -> bool:
        doc = self.db.collection("serverOwners").document(server_id).get()
        return doc.exists and doc.to_dict().get("isActive", False)

    async def is_activated(self, server_id: str) -> bool:
        return await self._run(self._is_activated, server_id)

    # ── server state ────────────────────────────────────────────────────

    def _get_state(self, server_id: str) -> dict | None:
        doc = self.db.collection("servers").document(server_id).get()
        return doc.to_dict() if doc.exists else None

    async def get_state(self, server_id: str) -> dict | None:
        return await self._run(self._get_state, server_id)

    def _update_state(self, server_id: str, data: dict) -> None:
        self.db.collection("servers").document(server_id).set(data, merge=True)

    async def update_state(self, server_id: str, data: dict) -> None:
        await self._run(self._update_state, server_id, data)

    def _init_state(self, server_id: str) -> None:
        ref = self.db.collection("servers").document(server_id)
        if not ref.get().exists:
            ref.set({
                "sessionCode": None,
                "currentTrack": None,
                "queue": [],
                "isPlaying": False,
                "isPaused": False,
                "loopMode": "off",
                "volume": 80,
                "voiceChannelId": None,
                "textChannelId": None,
                "idleTimeoutMinutes": 5,
            })

    async def init_state(self, server_id: str) -> None:
        await self._run(self._init_state, server_id)

    def _active_server_ids(self) -> list[str]:
        docs = self.db.collection("servers").stream()
        return [d.id for d in docs if (d.to_dict() or {}).get("voiceChannelId")]

    async def active_server_ids(self) -> list[str]:
        """Servers whose docs claim a live voice session — startup convergence set."""
        return await self._run(self._active_server_ids)

    # ── queue ───────────────────────────────────────────────────────────

    async def get_queue(self, server_id: str) -> list:
        state = await self.get_state(server_id)
        queue = state.get("queue", []) if state else []
        # Client-writable: a `queue` that is not a list is treated as empty.
        return queue if isinstance(queue, list) else []

    def _add_to_queue(self, server_id: str, track: dict) -> None:
        self.db.collection("servers").document(server_id).update(
            {"queue": firestore.ArrayUnion([track])}
        )

    async def add_to_queue(self, server_id: str, track: dict) -> None:
        await self._run(self._add_to_queue, server_id, track)

    async def remove_from_queue(self, server_id: str, index: int) -> dict | None:
        queue = await self.get_queue(server_id)
        if not (0 <= index < len(queue)):
            return None
        removed = queue.pop(index)
        await self.update_state(server_id, {"queue": queue})
        return removed

    async def reorder_queue(self, server_id: str, from_idx: int, to_idx: int) -> bool:
        queue = await self.get_queue(server_id)
        if not (0 <= from_idx < len(queue) and 0 <= to_idx < len(queue)):
            return False
        track = queue.pop(from_idx)
        queue.insert(to_idx, track)
        await self.update_state(server_id, {"queue": queue})
        return True

    async def shuffle_queue(self, server_id: str) -> int:
        queue = await self.get_queue(server_id)
        random.shuffle(queue)
        await self.update_state(server_id, {"queue": queue})
        return len(queue)

    async def clear_queue(self, server_id: str) -> None:
        await self.update_state(server_id, {"queue": [], "currentTrack": None})

    async def pop_next_track(self, server_id: str) -> dict | None:
        state = await self.get_state(server_id)
        if not state:
            return None
        queue = state.get("queue", [])
        # Client-writable: a `queue` that is not a list is treated as empty
        # (popping from a string or a map would raise or return nonsense).
        if not isinstance(queue, list) or not queue:
            return None
        track = queue.pop(0)
        await self.update_state(server_id, {"queue": queue})
        return track

    async def set_current_track(self, server_id: str, track: dict | None) -> None:
        await self.update_state(
            server_id,
            {"currentTrack": track, "isPlaying": track is not None, "isPaused": False},
        )

    # ── session codes ───────────────────────────────────────────────────

    def _set_session_code(self, server_id: str, code: str) -> None:
        self._invalidate_session_code(server_id)
        self._update_state(server_id, {"sessionCode": code})
        self.db.collection("sessionCodes").document(code).set({
            "serverId": server_id,
            "createdAt": firestore.SERVER_TIMESTAMP,
        })

    async def set_session_code(self, server_id: str, code: str) -> None:
        await self._run(self._set_session_code, server_id, code)

    def _invalidate_session_code(self, server_id: str) -> None:
        state = self._get_state(server_id)
        if state and state.get("sessionCode"):
            self.db.collection("sessionCodes").document(state["sessionCode"]).delete()
            self._update_state(server_id, {"sessionCode": None})

    async def invalidate_session_code(self, server_id: str) -> None:
        await self._run(self._invalidate_session_code, server_id)

    # ── search results (web dashboard) ──────────────────────────────────

    async def set_search_results(
        self, server_id: str, results: list, playlist_name: str | None = None
    ) -> None:
        await self.update_state(server_id, {
            "searchResults": results,
            "searchQuery": None,  # cleared to signal completion to the web app
            "searchPlaylistName": playlist_name,
        })

    # ── playlists ───────────────────────────────────────────────────────

    def _save_playlist(self, server_id: str, name: str, tracks: list, created_by: str) -> None:
        (self.db.collection("servers").document(server_id)
         .collection("playlists").document(name).set({
             "name": name,
             "tracks": tracks,
             "createdBy": created_by,
             "createdAt": firestore.SERVER_TIMESTAMP,
         }))

    async def save_playlist(
        self, server_id: str, name: str, tracks: list, created_by: str
    ) -> None:
        await self._run(self._save_playlist, server_id, name, tracks, created_by)

    def _load_playlist(self, server_id: str, name: str) -> dict | None:
        doc = (self.db.collection("servers").document(server_id)
               .collection("playlists").document(name).get())
        return doc.to_dict() if doc.exists else None

    async def load_playlist(self, server_id: str, name: str) -> dict | None:
        return await self._run(self._load_playlist, server_id, name)

    def _list_playlists(self, server_id: str) -> list:
        docs = (self.db.collection("servers").document(server_id)
                .collection("playlists").stream())
        return [{"name": d.id, **d.to_dict()} for d in docs]

    async def list_playlists(self, server_id: str) -> list:
        return await self._run(self._list_playlists, server_id)

    def _delete_playlist(self, server_id: str, name: str) -> None:
        (self.db.collection("servers").document(server_id)
         .collection("playlists").document(name).delete())

    async def delete_playlist(self, server_id: str, name: str) -> None:
        await self._run(self._delete_playlist, server_id, name)

    # ── AI playlists ────────────────────────────────────────────────────
    # Playlists the bot built from a voice request. Their own subcollection
    # rather than rows in `playlists`: the dashboard lists them in a separate
    # section, they carry fields `playlists` is not allowed to hold (see
    # validPlaylist in firestore.rules), and clients can read and delete them
    # but never write one.

    def _save_ai_playlist(self, server_id: str, name: str, data: dict) -> None:
        (self.db.collection("servers").document(server_id)
         .collection("aiPlaylists").document(name).set({
             **data,
             "name": name,
             "createdAt": firestore.SERVER_TIMESTAMP,
         }))

    async def save_ai_playlist(self, server_id: str, name: str, data: dict) -> None:
        await self._run(self._save_ai_playlist, server_id, name, data)

    def _ai_playlist(self, server_id: str, name: str) -> Any:
        return (self.db.collection("servers").document(server_id)
                .collection("aiPlaylists").document(name))

    async def get_ai_playlist(self, server_id: str, name: str) -> dict | None:
        doc = await self._run(lambda: self._ai_playlist(server_id, name).get())
        return doc.to_dict() if doc.exists else None

    async def update_ai_playlist(self, server_id: str, name: str, patch: dict) -> None:
        """Raises when it is gone: a rating must not bring one back."""
        await self._run(lambda: self._ai_playlist(server_id, name).update(patch))

    def _list_ai_playlists(self, server_id: str) -> list:
        docs = (self.db.collection("servers").document(server_id)
                .collection("aiPlaylists").stream())
        return [{**(d.to_dict() or {}), "name": d.id} for d in docs]

    async def list_ai_playlists(self, server_id: str) -> list:
        return await self._run(self._list_ai_playlists, server_id)

    # Live progress of the build in flight, for the dashboard. ONE document
    # per server, overwritten by each build: clients may read it and nothing
    # else (firestore.rules).

    def _set_ai_build(self, server_id: str, data: dict) -> None:
        (self.db.collection("servers").document(server_id)
         .collection("aiBuilds").document("current").set({
             **data,
             "updatedAt": firestore.SERVER_TIMESTAMP,
         }))

    async def set_ai_build(self, server_id: str, data: dict) -> None:
        await self._run(self._set_ai_build, server_id, data)

    # Candidate pools per topic, and the per-server daily search count. Both
    # are bot-only bookkeeping: no rule grants a client any access to them
    # (firestore.rules ends in a deny-all).

    def _get_topic_pool(self, key: str) -> dict | None:
        doc = self.db.collection("aiTopicPools").document(key).get()
        return doc.to_dict() if doc.exists else None

    async def get_topic_pool(self, key: str) -> dict | None:
        return await self._run(self._get_topic_pool, key)

    def _save_topic_pool(self, key: str, data: dict) -> None:
        self.db.collection("aiTopicPools").document(key).set(data)

    async def save_topic_pool(self, key: str, data: dict) -> None:
        await self._run(self._save_topic_pool, key, data)

    def _get_ai_usage(self, server_id: str) -> dict | None:
        doc = self.db.collection("aiUsage").document(server_id).get()
        return doc.to_dict() if doc.exists else None

    async def get_ai_usage(self, server_id: str) -> dict | None:
        return await self._run(self._get_ai_usage, server_id)

    def _set_ai_usage(self, server_id: str, day: str, searches: int) -> None:
        self.db.collection("aiUsage").document(server_id).set(
            {"day": day, "searches": searches}
        )

    async def set_ai_usage(self, server_id: str, day: str, searches: int) -> None:
        await self._run(self._set_ai_usage, server_id, day, searches)

    # The catalog's growth, for the dashboards (state/grow_keywords.py).
    # catalogStatus/global is one bot-written document anyone may read; a
    # keyword document is created and deleted by clients, and the bot only
    # ever adds its status fields to one that still exists.

    def _set_catalog_status(self, data: dict) -> None:
        self.db.collection("catalogStatus").document("global").set({
            **data, "updatedAt": firestore.SERVER_TIMESTAMP,
        })

    async def set_catalog_status(self, data: dict) -> None:
        await self._run(self._set_catalog_status, data)

    # catalogStatus/jobs: how the catalog's jobs stand (catalog_jobs.py).

    def _set_catalog_jobs(self, data: dict) -> None:
        self.db.collection("catalogStatus").document("jobs").set({
            **data, "updatedAt": firestore.SERVER_TIMESTAMP,
        })

    async def set_catalog_jobs(self, data: dict) -> None:
        await self._run(self._set_catalog_jobs, data)

    def _delete_catalog_run(self, server_id: str, job: str) -> None:
        (self.db.collection("servers").document(server_id)
         .collection("catalogRuns").document(job).delete())

    async def delete_catalog_run(self, server_id: str, job: str) -> None:
        await self._run(self._delete_catalog_run, server_id, job)

    def _update_grow_keyword(self, server_id: str, doc_id: str, data: dict) -> None:
        ref = (self.db.collection("servers").document(server_id)
               .collection("growKeywords").document(doc_id))
        try:
            ref.update(data)
        except NotFound:
            pass        # removed on the dashboard in the meantime

    async def update_grow_keyword(self, server_id: str, doc_id: str, data: dict) -> None:
        await self._run(self._update_grow_keyword, server_id, doc_id, data)

    # ── history ─────────────────────────────────────────────────────────

    def _save_history(
        self, server_id: str, session_id: str, tracks: list, started_at: str, ended_at: str
    ) -> None:
        (self.db.collection("servers").document(server_id)
         .collection("history").document(session_id).set({
             "startedAt": started_at,
             "endedAt": ended_at,
             "tracks": tracks,
         }))

    async def save_history(
        self, server_id: str, session_id: str, tracks: list, started_at: str, ended_at: str
    ) -> None:
        await self._run(self._save_history, server_id, session_id, tracks, started_at, ended_at)

    def _get_history(self, server_id: str, limit: int) -> list:
        docs = (self.db.collection("servers").document(server_id)
                .collection("history")
                .order_by("startedAt", direction=firestore.Query.DESCENDING)
                .limit(limit).stream())
        return [{"id": d.id, **d.to_dict()} for d in docs]

    async def get_history(self, server_id: str, limit: int = 10) -> list:
        return await self._run(self._get_history, server_id, limit)

    # ── command / music logs ────────────────────────────────────────────

    def _log_command(
        self, server_id: str, command: str, args: str, user: str,
        source: str, transcript: str,
    ) -> None:
        # NO Discord user id in these rows, and no parameter to carry one.
        # commandHistory is shown to every member of the server; the
        # display name is what the dashboard shows, and the snowflake that
        # used to sit beside it was read by nothing while identifying the
        # person across every server they are in.
        coll = self.db.collection("servers").document(server_id).collection("commandHistory")
        # Source is filtered in Python, not with a third `where`: a Firestore
        # equality filter never matches documents MISSING the field, and every
        # row written before this feature has no `source`. Without this split,
        # a voice "play X" would merge into the Discord "play X" row and
        # relabel it.
        existing = [
            d for d in coll.where("command", "==", command)
                           .where("args", "==", args).limit(10).stream()
            if (d.to_dict().get("source") or "discord") == source
        ]
        if existing:
            existing[0].reference.update({
                "user": user,
                # Rows written before the id was dropped still hold one; this
                # write is rewriting the row anyway, so it takes it out.
                "userId": firestore.DELETE_FIELD,
                "timestamp": firestore.SERVER_TIMESTAMP,
                "callCount": firestore.Increment(1),
                "source": source,
                "transcript": transcript,
            })
        else:
            coll.add({
                "command": command,
                "args": args,
                "user": user,
                "timestamp": firestore.SERVER_TIMESTAMP,
                "callCount": 1,
                "source": source,
                "transcript": transcript,
            })

    async def log_command(
        self, server_id: str, command: str, args: str, user: str,
        *, source: str = "discord", transcript: str = "",
    ) -> None:
        await self._run(
            self._log_command, server_id, command, args, user, source, transcript,
        )
        self._commands_changed(server_id)

    def _commands_changed(self, server_id: str) -> None:
        self._commands_version[server_id] = self.commands_version(server_id) + 1

    def commands_version(self, server_id: str) -> int:
        """Goes up whenever the command history changes. The bot is its only
        writer, so the same number twice means nothing to read again."""
        return self._commands_version.get(server_id, 0)

    def _recent_commands(self, server_id: str, limit: int) -> list:
        docs = (self.db.collection("servers").document(server_id)
                .collection("commandHistory")
                .order_by("timestamp", direction=firestore.Query.DESCENDING)
                .limit(limit).stream())
        return [{"id": d.id, **(d.to_dict() or {})} for d in docs]

    async def recent_commands(self, server_id: str, limit: int) -> list:
        return await self._run(self._recent_commands, server_id, limit)

    def _delete_commands(self, server_id: str, ids: list[str] | None) -> None:
        coll = self.db.collection("servers").document(server_id).collection("commandHistory")
        refs = (
            [d.reference for d in coll.select([]).stream()] if ids is None
            else [coll.document(i) for i in ids]
        )
        for start in range(0, len(refs), 400):      # a batch holds 500 writes
            batch = self.db.batch()
            for ref in refs[start:start + 400]:
                batch.delete(ref)
            batch.commit()

    async def delete_commands(self, server_id: str, ids: list[str] | None) -> None:
        """Delete these rows of the command history, or (None) all of them."""
        try:
            await self._run(self._delete_commands, server_id, ids)
        finally:
            self._commands_changed(server_id)

    def _log_music(self, server_id: str, track: dict) -> None:
        url = track.get("url", "")
        coll = self.db.collection("servers").document(server_id).collection("musicHistory")
        if url:
            existing = list(coll.where("url", "==", url).limit(1).stream())
            if existing:
                existing[0].reference.update({
                    **track,
                    "addedAt": firestore.SERVER_TIMESTAMP,
                    "playCount": firestore.Increment(1),
                })
                return
        coll.add({**track, "addedAt": firestore.SERVER_TIMESTAMP, "playCount": 1})

    async def log_music(self, server_id: str, track: dict) -> None:
        await self._run(self._log_music, server_id, track)

    def _music_history(self, server_id: str, field: str, limit: int) -> list:
        docs = (self.db.collection("servers").document(server_id)
                .collection("musicHistory")
                .order_by(field, direction=firestore.Query.DESCENDING)
                .limit(limit).stream())
        return [d.to_dict() or {} for d in docs]

    async def music_history_top(self, server_id: str, limit: int) -> list:
        """Most-started tracks first. `playCount` counts starts, so a track
        that was skipped still counted."""
        return await self._run(self._music_history, server_id, "playCount", limit)

    async def music_history_recent(self, server_id: str, limit: int) -> list:
        """Most recently played first: `addedAt` is rewritten on every play."""
        return await self._run(self._music_history, server_id, "addedAt", limit)

    # ── control tokens ──────────────────────────────────────────────────

    def _save_control_token(self, token_hash: str, data: dict) -> None:
        self.db.collection("controlTokens").document(token_hash).set(data)

    async def save_control_token(self, token_hash: str, data: dict) -> None:
        await self._run(self._save_control_token, token_hash, data)

    def _get_control_token(self, token_hash: str) -> dict | None:
        doc = self.db.collection("controlTokens").document(token_hash).get()
        return doc.to_dict() if doc.exists else None

    async def get_control_token(self, token_hash: str) -> dict | None:
        return await self._run(self._get_control_token, token_hash)

    def _delete_control_token(self, token_hash: str) -> None:
        self.db.collection("controlTokens").document(token_hash).delete()

    async def delete_control_token(self, token_hash: str) -> None:
        await self._run(self._delete_control_token, token_hash)

    def _delete_control_tokens_for_user(self, user_id: str) -> int:
        docs = list(
            self.db.collection("controlTokens").where("userId", "==", user_id).stream()
        )
        for doc in docs:
            doc.reference.delete()
        return len(docs)

    async def delete_control_tokens_for_user(self, user_id: str) -> int:
        return await self._run(self._delete_control_tokens_for_user, user_id)

    def _touch_control_token(self, token_hash: str, iso_now: str) -> None:
        self.db.collection("controlTokens").document(token_hash).set(
            {"lastUsed": iso_now}, merge=True
        )

    async def touch_control_token(self, token_hash: str, iso_now: str) -> None:
        await self._run(self._touch_control_token, token_hash, iso_now)
