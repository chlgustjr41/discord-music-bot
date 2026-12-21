"""`trackFeedback` on the server document: the dashboard's side of 👍 / 👎.

The buttons under "Now Playing" in Discord carry everything they need in
their own id. The dashboard's cannot: it has to be TOLD, per track, where
the link stands — its votes, whether "Doesn't fit" applies and to which
request — and, after a vote from there, what came of it. That is this one
bot-owned field (no client may write it; firestore.rules), rewritten when a
track starts and after each vote on it.

The other half of the contract is `trackVote`, which a client writes and
the listener consumes (state/listener.py, feedback.FeedbackHandler.record_web).
"""

import logging
from typing import Any

log = logging.getLogger("jacky.feedback")


async def publish_track_feedback(
    holder: Any, server_id: str, url: object, *, last: dict | None = None,
) -> None:
    """Write `trackFeedback` for `url`. `holder` is anything with `.catalog`
    and `.repo` (the bot, the player service). `last` is the answer to the
    vote just placed from the dashboard: {"voter", "verdict", "text"}.
    Nothing without a catalog. Never raises."""
    catalog = getattr(holder, "catalog", None)
    if catalog is None or not isinstance(url, str) or not url:
        return
    try:
        state = await catalog.feedback_state(server_id, url)
        await holder.repo.update_state(server_id, {
            "trackFeedback": {"url": url, **state, "last": last},
        })
    except Exception as exc:  # noqa: BLE001 — playback matters more than buttons
        log.warning("track feedback not published: %s", type(exc).__name__)
