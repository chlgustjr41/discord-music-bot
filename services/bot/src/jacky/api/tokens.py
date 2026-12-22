"""Per-user control-API tokens. Raw token only ever exists client-side;
Firestore stores sha256(token) as the document id (spec §Decisions).

A token may carry a SCOPE. One without is a Stream Deck's: it controls
playback. One with is good for that one thing only and is refused everywhere
else, so what a browser keeps for the dashboard's members-only sections cannot
be used as a Stream Deck. Scoped tokens also expire; a deck's does not."""

import datetime
import hashlib
import secrets
import time
from typing import Any

CACHE_TTL_S = 300.0
TOUCH_MIN_INTERVAL_S = 60.0
SCOPE_DASHBOARD = "dashboard"   # the members-only sections (api/members.py)
SCOPED_TTL = datetime.timedelta(days=30)


def _now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def _expired(created_at: object) -> bool:
    try:
        created = datetime.datetime.fromisoformat(created_at)  # type: ignore[arg-type]
        return datetime.datetime.now(datetime.timezone.utc) - created > SCOPED_TTL
    except (TypeError, ValueError):
        return True


class TokenStore:
    def __init__(self, repo: Any) -> None:
        self.repo = repo
        # hash -> (userId, cached_at, scope)
        self._cache: dict[str, tuple[str, float, str]] = {}
        self._last_touch: dict[str, float] = {}

    @staticmethod
    def _hash(token: str) -> str:
        return hashlib.sha256(token.encode()).hexdigest()

    async def mint(self, user_id: str, user_name: str, scope: str = "") -> str:
        token = secrets.token_hex(32)
        h = self._hash(token)
        now = _now_iso()
        await self.repo.save_control_token(h, {
            "userId": user_id, "userName": user_name,
            "createdAt": now, "lastUsed": now,
            **({"scope": scope} if scope else {}),
        })
        self._cache[h] = (user_id, time.monotonic(), scope)
        return token

    async def resolve(self, token: str, scope: str = "") -> str | None:
        """Whose token this is, or None — also when it is a good token for
        something other than `scope`."""
        h = self._hash(token)
        hit = self._cache.get(h)
        if hit and time.monotonic() - hit[1] < CACHE_TTL_S:
            if hit[2] != scope:
                return None
            await self._maybe_touch(h)
            return hit[0]
        data = await self.repo.get_control_token(h)
        stored = (data or {}).get("scope") or ""
        if data is None or not data.get("userId") or (
            stored and _expired(data.get("createdAt"))
        ):
            self._cache.pop(h, None)
            return None
        self._cache[h] = (data["userId"], time.monotonic(), stored)
        if stored != scope:
            return None
        await self._maybe_touch(h)
        return data["userId"]

    async def _maybe_touch(self, h: str) -> None:
        now = time.monotonic()
        if now - self._last_touch.get(h, 0.0) >= TOUCH_MIN_INTERVAL_S:
            self._last_touch[h] = now
            await self.repo.touch_control_token(h, _now_iso())

    async def revoke(self, token: str) -> None:
        h = self._hash(token)
        self._cache.pop(h, None)
        await self.repo.delete_control_token(h)

    async def revoke_user(self, user_id: str) -> int:
        count = await self.repo.delete_control_tokens_for_user(user_id)
        self._cache = {h: v for h, v in self._cache.items() if v[0] != user_id}
        return count
