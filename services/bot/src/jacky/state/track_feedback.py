"""`trackFeedback` on the server document: how the playing track stands.

The dashboard shows the buttons of "Now Playing" too, and has to be TOLD,
per track, that there are any and what to put on them: how many people like
the song, whether its video is marked as the wrong version, whether "Doesn't
fit" applies and to which request. That is this one bot-owned field (no
client may write it; firestore.rules), rewritten when a track starts and
after each press on it. Anyone with the session code can read it, so it holds
counts and never who said what: a person's own answers, and the presses
themselves, go through GET/POST /control/members/ratings (api/members.py).
"""

import logging
from typing import Any

log = logging.getLogger("jacky.feedback")


async def publish_track_feedback(holder: Any, server_id: str, url: object) -> None:
    """Write `trackFeedback` for `url`. `holder` is anything with `.catalog`
    and `.repo` (the bot, the player service). Nothing without a catalog.
    Never raises."""
    catalog = getattr(holder, "catalog", None)
    if catalog is None or not isinstance(url, str) or not url:
        return
    try:
        state = await catalog.feedback_state(server_id, url)
        await holder.repo.update_state(server_id, {
            "trackFeedback": {"url": url, **state},
        })
    except Exception as exc:  # noqa: BLE001 — playback matters more than buttons
        log.warning("track feedback not published: %s", type(exc).__name__)
