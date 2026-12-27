"""The dashboard's members-only sections: the song catalog, the command
history, and the log — and ratings, which need a person to be from.

The rest of the dashboard needs a session code and no account. These sections
need to know WHO is looking: the catalog is not for the public, and the
command history says who asked for what, and what was said aloud. So the
visitor signs in with Discord (auth_routes.py), and every request here is
answered only if Discord says they are a member of the server it names.

The data is served from here, not through Firestore, because Firestore cannot
make that check: to it, every dashboard visitor is the same stranger.
firestore.rules therefore gives clients no access to either.

The log is the exception: a browser composes it from the live session, which
the rest of the page shows anyway. /check lets the dashboard keep it with the
other two.

Ratings (feedback.py) are each person's own: /ratings answers with what the
person asking has said, and never with anybody else's.
"""

import json
import logging
import re
import time
from dataclasses import dataclass
from typing import Any

from aiohttp import web

from jacky.api.cors import cors_headers, preflight
from jacky.api.ratelimit import SlidingWindow
from jacky.api.tokens import SCOPE_DASHBOARD
from jacky.feedback import VERDICTS
from jacky.state.track_feedback import publish_track_feedback

log = logging.getLogger("jacky.members")

# What TokenStore.mint produces: secrets.token_hex(32) — exactly 64 lowercase
# hex characters. Must change together with it (tests/test_control_api.py
# pins a freshly minted token against this same shape).
TOKEN_RE = re.compile(r"[0-9a-f]{64}")

PER_IP = (120, 60.0)        # requests, seconds — per client address
# Other suggestions, per server: each look compares every song the bot knows.
RENEWS = (10, 60.0)
# How long "is a member of this server, which is activated" is believed:
# asking costs a Firestore read and often a call to Discord, and an open
# panel asks every few seconds.
MEMBER_TTL_S = 120.0
COMMANDS_SHOWN = 30
SUGGESTED_MAX = 50          # more than a list ever has
_ROW_ID = re.compile(r"[A-Za-z0-9]{1,64}")      # Firestore's own ids


@dataclass(frozen=True)
class _Holder:
    """What publish_track_feedback needs."""
    catalog: Any
    repo: Any


def _playlist_name(name: object) -> bool:
    """Can it be a playlist's document id?"""
    return (
        isinstance(name, str) and 0 < len(name) <= 200
        and "/" not in name and name not in (".", "..") and not name.startswith("__")
    )


def _millis(value: Any) -> int:
    try:
        return int(value.timestamp() * 1000)
    except (AttributeError, TypeError, ValueError, OverflowError):
        return 0


def command_row(row: dict) -> dict:
    """One row as shown. Names each field that leaves the bot: rows from
    before 2026-08 still hold the person's Discord id."""
    count = row.get("callCount")
    return {
        "id": row["id"],
        **{k: str(row.get(k) or "") for k in ("command", "args", "user", "source", "transcript")},
        "callCount": count if isinstance(count, int) else 1,
        "timestamp": _millis(row.get("timestamp")),
    }


def register_member_routes(
    app: web.Application, *, repo: Any, token_store: Any, guild_for_member: Any,
    allowed_origins: frozenset[str], catalog_listing: Any = None,
    catalog_map: Any = None, suggestions: Any = None, feedback: Any = None,
) -> None:
    """guild_for_member: async (user_id, raw_guild_id) -> (guild, member,
    error_response), as in control.py."""
    ip_limiter = SlidingWindow(*PER_IP)
    renew_limiter = SlidingWindow(*RENEWS)
    # (user, guild) -> until when that is believed, and their name there
    confirmed: dict[tuple[str, str], tuple[float, str]] = {}
    commands: dict[str, tuple[int, list[dict]]] = {}        # guild -> (version, rows)

    async def options(request: web.Request) -> web.Response:
        return preflight(
            request, allowed_origins, methods="GET, POST",
            headers="Authorization, Content-Type",
        )

    def signed_in(handler):
        """handler(request, user_id, token) -> (body, status); a str body is
        JSON already."""
        async def wrapper(request: web.Request) -> web.Response:
            headers = cors_headers(request, allowed_origins)
            if headers is None:
                return web.Response(status=403)

            def answer(body: Any, status: int = 200) -> web.Response:
                response = web.Response(
                    text=body if isinstance(body, str) else json.dumps(body),
                    status=status, content_type="application/json",
                    headers={**headers, "Cache-Control": "no-store"},
                )
                response.enable_compression()
                return response

            # Set by the tunnel, which is the only way in — see auth_routes.
            client = request.headers.get("CF-Connecting-IP") or request.remote or "?"
            if not ip_limiter.allow(client):
                return answer({"error": "rate-limited"}, 429)
            scheme, _, token = request.headers.get("Authorization", "").partition(" ")
            # Shape first, lookup second: a lookup costs a Firestore read.
            if scheme != "Bearer" or not TOKEN_RE.fullmatch(token):
                return answer({"error": "unauthorized"}, 401)
            user_id = await token_store.resolve(token, SCOPE_DASHBOARD)
            if user_id is None:
                return answer({"error": "unauthorized"}, 401)
            return answer(*await handler(request, user_id, token))
        return wrapper

    def member(handler):
        """handler(request, server_id) -> (body, status), for a member of the
        server the request names in ?guildId=. Who it is, is in
        request["user"]: (Discord id, name)."""
        async def checked(request: web.Request, user_id: str, _token: str):
            raw = request.query.get("guildId", "")
            now = time.monotonic()
            until, name = confirmed.get((user_id, raw), (0.0, ""))
            if until > now:
                request["user"] = (user_id, name)
                return await handler(request, raw)
            guild, person, err = await guild_for_member(user_id, raw)
            if err is not None:
                return err.text, err.status
            for stale in [k for k, (until, _) in confirmed.items() if until <= now]:
                del confirmed[stale]
            name = str(getattr(person, "display_name", "") or "")
            confirmed[(user_id, str(guild.id))] = (now + MEMBER_TTL_S, name)
            request["user"] = (user_id, name)
            return await handler(request, str(guild.id))
        return signed_in(checked)

    async def sign_out(_request: web.Request, _user_id: str, token: str):
        await token_store.revoke(token)
        return {"ok": True}, 200

    async def check(_request: web.Request, _server_id: str):
        return {"ok": True}, 200

    def unless_known(request: web.Request, rendered: tuple[str, str]):
        tag, body = rendered
        if request.query.get("known") == tag:
            return {"tag": tag, "unchanged": True}, 200
        return body, 200

    async def catalog(request: web.Request, _server_id: str):
        rendered = await catalog_listing.read() if catalog_listing else None
        if rendered is None:
            return {"error": "no-catalog"}, 503
        return unless_known(request, rendered)

    async def song_map(request: web.Request, _server_id: str):
        rendered = await catalog_map.read() if catalog_map else None
        if rendered is None:        # not worked out yet: nothing is wrong
            return {"tag": "", "regions": [], "places": []}, 200
        return unless_known(request, rendered)

    async def suggested(_request: web.Request, server_id: str):
        listed = await suggestions.read(server_id) if suggestions else None
        if listed is None:
            return {"error": "no-catalog"}, 503
        # Tells the page that this bot can be asked for others.
        return {**listed, "renews": True}, 200

    async def renew_suggested(request: web.Request, server_id: str):
        """{"made": of the list that others should take the place of}."""
        made = (await sent(request)).get("made")
        if type(made) is not int or not 0 <= made < 2**53:
            return {"error": "bad-request"}, 400
        if not renew_limiter.allow(server_id):
            return {"error": "rate-limited"}, 429
        listed = await suggestions.renew(server_id, made) if suggestions else None
        if listed is None:
            return {"error": "no-catalog"}, 503
        return {**listed, "renews": True}, 200

    async def saw_suggested(request: web.Request, server_id: str):
        """{"made": of the list, "songs": [the ids somebody just looked at]}."""
        body = await sent(request)
        made, songs = body.get("made"), body.get("songs")
        if not isinstance(songs, list) or not 0 < len(songs) <= SUGGESTED_MAX or not all(
            type(number) is int and 0 < number < 2**53 for number in [made, *songs]
        ):
            return {"error": "bad-request"}, 400
        if suggestions:
            await suggestions.saw(server_id, made, songs)
        return {"ok": True}, 200

    async def command_history(_request: web.Request, server_id: str):
        # Read before the rows: a command logged meanwhile is read next time.
        version = repo.commands_version(server_id)
        held = commands.get(server_id)
        if held is None or held[0] != version:
            rows = await repo.recent_commands(server_id, COMMANDS_SHOWN)
            held = commands[server_id] = (version, [command_row(r) for r in rows])
        return {"commands": held[1]}, 200

    async def sent(request: web.Request) -> dict:
        try:
            body = json.loads(await request.read())
        except ValueError:
            body = None
        return body if isinstance(body, dict) else {}

    async def delete_commands(request: web.Request, server_id: str):
        """{"ids": [...]} deletes those rows, {"all": true} every one."""
        body = await sent(request)
        if body.get("all") is True:
            await repo.delete_commands(server_id, None)
            return {"ok": True}, 200
        ids = body.get("ids")
        if not isinstance(ids, list) or not 0 < len(ids) <= COMMANDS_SHOWN or not all(
            isinstance(i, str) and _ROW_ID.fullmatch(i) for i in ids
        ):
            return {"error": "bad-request"}, 400
        await repo.delete_commands(server_id, ids)
        return {"ok": True}, 200

    async def playing(server_id: str) -> dict:
        state = await repo.get_state(server_id) or {}
        track = state.get("currentTrack")
        track = track if isinstance(track, dict) else {}
        return {k: v if isinstance(v := track.get(k), str) else ""
                for k in ("url", "title", "artist")}

    async def ratings(request: web.Request, server_id: str):
        """What the person asking said about the track playing at ?url= (when
        given), and about this server's AI playlists."""
        if feedback is None:
            return {"error": "no-catalog"}, 503
        user_id, _name = request["user"]
        url = request.query.get("url", "")
        track = await feedback.catalog.opinion(user_id, server_id, url) if url else None
        if url and track is None:
            return {"error": "unavailable"}, 503
        playlists = await feedback.catalog.playlist_opinions(user_id, server_id)
        return {"track": track, "playlists": playlists}, 200

    async def rate_track(request: web.Request, server_id: str):
        """{"url", "verdict", "on"}: only for the track this server is
        playing right now, so that what is rated is a track that exists."""
        if feedback is None:
            return {"error": "no-catalog"}, 503
        body = await sent(request)
        url, verdict, on = body.get("url"), body.get("verdict"), body.get("on")
        if not (isinstance(url, str) and url) or verdict not in VERDICTS or not isinstance(on, bool):
            return {"error": "bad-request"}, 400
        track = await playing(server_id)
        if track["url"] != url:
            return {"track": None, "text": "That track is no longer playing, so it wasn't counted."}, 200
        mine, text = await feedback.set_track(server_id, *request["user"], track, verdict, on)
        if mine is not None:
            await publish_track_feedback(_Holder(feedback.catalog, repo), server_id, url)
        # Discord's answer is markdown; the dashboard shows plain text.
        return {"track": mine, "text": text.replace("**", "")}, 200

    async def rate_playlist(request: web.Request, server_id: str):
        """{"name", "value"}: 1, -1, or 0 to take it back."""
        if feedback is None:
            return {"error": "no-catalog"}, 503
        body = await sent(request)
        name, value = body.get("name"), body.get("value")
        if not _playlist_name(name) or type(value) is not int or value not in (-1, 0, 1):
            return {"error": "bad-request"}, 400
        mine, text = await feedback.set_playlist(repo, server_id, *request["user"], name, value)
        return {"playlist": mine, "text": text.replace("**", "")}, 200

    base = "/control/members"
    app.add_routes([
        web.post(f"{base}/sign-out", signed_in(sign_out)),
        web.get(f"{base}/check", member(check)),
        web.get(f"{base}/catalog", member(catalog)),
        web.get(f"{base}/map", member(song_map)),
        web.get(f"{base}/suggestions", member(suggested)),
        web.post(f"{base}/suggestions/seen", member(saw_suggested)),
        web.post(f"{base}/suggestions/renew", member(renew_suggested)),
        web.get(f"{base}/commands", member(command_history)),
        web.post(f"{base}/commands/delete", member(delete_commands)),
        web.get(f"{base}/ratings", member(ratings)),
        web.post(f"{base}/ratings/track", member(rate_track)),
        web.post(f"{base}/ratings/playlist", member(rate_playlist)),
        web.options(base + "/{path:.*}", options),
    ])
