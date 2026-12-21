"""👍 / 👎 under "Now Playing": how people correct what the bot picked.

Two different things can be wrong with a track, and they are different
facts, so they are different buttons:

- the VIDEO is wrong — a cover, a live cut, a dance practice instead of the
  song. That is true for every server and every future request, and the
  answer is to stop choosing that link ("Wrong version").
- the SONG is wrong for the playlist it was chosen for. That says nothing
  about the video and nothing about other playlists ("Doesn't fit" — shown
  only on tracks an AI playlist queued).

👍 says the opposite of both at once.

The buttons are discord.py dynamic items: each carries what it needs in its
custom id (`fb:<verdict>:<short id of the link>`), so one pressed after a
bot restart still works, and no per-message view is kept in memory. The
short id is turned back into a link by the catalog, which notes every link
that starts playing.

What a press DOES is in catalog/store.py (`Catalog.feedback`). Nothing here
touches playback: a 👎 does not skip the track.
"""

import logging
import re
import time
from typing import Any

import discord

from jacky.catalog import url_key
from jacky.state.track_feedback import publish_track_feedback

log = logging.getLogger("jacky.feedback")

# verdict -> (label, emoji, style). The verdicts are the catalog's.
BUTTONS: dict[str, tuple[str, str, discord.ButtonStyle]] = {
    "good": ("Right track", "👍", discord.ButtonStyle.success),
    "wrong": ("Wrong version", "👎", discord.ButtonStyle.secondary),
    "unfit": ("Doesn't fit", "🚫", discord.ButtonStyle.secondary),
}
# One person, one link, one verdict — per run of the bot. Bounded: beyond
# this the oldest half is forgotten, which at worst lets someone repeat a
# vote they cast a long time ago.
_REMEMBER_PRESSES = 20_000

_CUSTOM_ID = re.compile(r"fb:(?P<verdict>good|wrong|unfit):(?P<key>[0-9a-f]{24})")


# The dashboard's buttons are pressed by people nobody can be held to (the
# session code is the only capability), and a 👎 counts for every server. So
# a dashboard vote must be about the track that server is playing right now,
# and one server's dashboard may place only this many in this long.
WEB_VOTES_PER_WINDOW = 20
WEB_VOTE_WINDOW_S = 10 * 60
VERDICTS = ("good", "wrong", "unfit")
_MAX_VOTER_CHARS = 128


class FeedbackHandler:
    """Turns a button press into a catalog vote and a sentence to answer
    with. Separate from the Discord glue below so it can be tested."""

    def __init__(self, catalog: Any, *, clock=time.monotonic) -> None:
        self.catalog = catalog
        self.clock = clock
        self._pressed: dict[tuple[object, str, str], None] = {}
        self._web_votes: dict[str, list[float]] = {}

    async def record(self, guild_id: int, user_id: int, verdict: str, key: str) -> str:
        seen = await self.catalog.seen(key)
        if not seen:
            return "I no longer have a record of that track."
        return await self._place(
            str(guild_id), user_id, verdict, seen["url"], seen.get("title") or ""
        )

    async def record_web(
        self, server_id: str, vote: object, current: object,
    ) -> tuple[str, str, str] | None:
        """A vote written by the dashboard (`trackVote` on the server
        document) -> (voter, verdict, the answer in plain words), or None
        when it is not a vote at all. `current` is the server's
        currentTrack: a dashboard vote counts only for what is playing.

        Everything in `vote` was written by a web client; nothing in it is
        trusted, and nothing here raises on any shape of it."""
        if not isinstance(vote, dict):
            return None
        url, verdict, voter = vote.get("url"), vote.get("verdict"), vote.get("voter")
        if not (isinstance(url, str) and url and isinstance(voter, str) and voter):
            return None
        if verdict not in VERDICTS:
            return None
        voter = voter[:_MAX_VOTER_CHARS]
        playing = current.get("url") if isinstance(current, dict) else None
        if url != playing:
            return voter, verdict, "That track is no longer playing, so the vote wasn't counted."
        now = self.clock()
        recent = [t for t in self._web_votes.get(server_id, []) if now - t < WEB_VOTE_WINDOW_S]
        if len(recent) >= WEB_VOTES_PER_WINDOW:
            self._web_votes[server_id] = recent
            return voter, verdict, "Too many votes from this dashboard just now. Try again later."
        title = current.get("title") if isinstance(current.get("title"), str) else ""
        text = await self._place(server_id, f"web:{voter}", verdict, url, title)
        self._web_votes[server_id] = [*recent, now]
        # The Discord answer is markdown; the dashboard shows plain text.
        return voter, verdict, text.replace("**", "")

    async def _place(
        self, server_id: str, voter: object, verdict: str, url: str, title: str,
    ) -> str:
        press = (voter, url_key(url), verdict)
        if press in self._pressed:
            return "You already said so — it's counted."
        result = await self.catalog.feedback(server_id, url, verdict)
        if not result.get("ok"):
            if result.get("why") == "no-context":
                return "That track wasn't chosen for a playlist, so there is nothing to un-fit it from."
            return "Couldn't record that just now."
        self._pressed[press] = None
        if len(self._pressed) > _REMEMBER_PRESSES:
            for old in list(self._pressed)[: _REMEMBER_PRESSES // 2]:
                del self._pressed[old]
        title = title or "that track"
        if verdict == "good":
            return f"👍 Noted — **{title}** is the right track."
        if verdict == "wrong":
            if result.get("rejected"):
                return (
                    f"👎 Got it — that video won't be picked for **{title}** again. "
                    "Next time, the next-best match is used."
                )
            return "👎 Noted. Others marked this video as right, so it stays for now."
        label = result.get("label") or "that playlist"
        return f"🚫 Got it — **{title}** won't be suggested for “{label}” again."


class FeedbackButton(
    discord.ui.DynamicItem[discord.ui.Button],
    template=_CUSTOM_ID.pattern,
):
    def __init__(self, verdict: str, key: str) -> None:
        label, emoji, style = BUTTONS[verdict]
        super().__init__(discord.ui.Button(
            label=label, emoji=emoji, style=style,
            custom_id=f"fb:{verdict}:{key}",
        ))
        self.verdict, self.key = verdict, key

    @classmethod
    async def from_custom_id(
        cls, interaction: discord.Interaction, item: discord.ui.Button,
        match: re.Match,
    ) -> "FeedbackButton":
        return cls(match["verdict"], match["key"])

    async def callback(self, interaction: discord.Interaction) -> None:
        handler = getattr(interaction.client, "feedback", None)
        if handler is None or interaction.guild_id is None:
            text = "Feedback isn't available right now."
        else:
            try:
                text = await handler.record(
                    interaction.guild_id, interaction.user.id, self.verdict, self.key
                )
                await _refresh_dashboard(interaction.client, interaction.guild_id, self.key)
            except Exception as exc:  # noqa: BLE001 — a press must get an answer
                log.warning("feedback failed: %s", type(exc).__name__)
                text = "Couldn't record that just now."
        # Only the person who pressed sees the answer.
        await interaction.response.send_message(text, ephemeral=True)


async def _refresh_dashboard(bot: Any, guild_id: int, key: str) -> None:
    """After a press in Discord: if that track is the one playing, the
    dashboard's counts next to it are brought up to date."""
    state = await bot.repo.get_state(str(guild_id)) or {}
    current = state.get("currentTrack")
    url = current.get("url") if isinstance(current, dict) else None
    if isinstance(url, str) and url and url_key(url) == key:
        await publish_track_feedback(bot, str(guild_id), url)


def feedback_view(url: str, *, fit: bool = False) -> discord.ui.View:
    """The buttons for one "Now Playing" post. `fit` adds "Doesn't fit"."""
    view = discord.ui.View(timeout=None)
    key = url_key(url)
    for verdict in ("good", "wrong", "unfit") if fit else ("good", "wrong"):
        view.add_item(FeedbackButton(verdict, key))
    return view


async def view_for(bot: Any, guild_id: int, track: object) -> discord.ui.View | None:
    """The feedback buttons to post under `track`, or None: when the bot
    runs without a catalog (there would be nowhere to record a press), or
    the track has no link. "Doesn't fit" is offered only when an AI playlist
    put this track in front of this server — otherwise there is no request
    for it to fit. Never raises."""
    catalog = getattr(bot, "catalog", None)
    if catalog is None or getattr(bot, "feedback", None) is None:
        return None
    url = track.get("url") if isinstance(track, dict) else None
    if not isinstance(url, str) or not url:
        return None
    try:
        return feedback_view(url, fit=await catalog.was_served(str(guild_id), url))
    except Exception as exc:  # noqa: BLE001 — the post matters more than its buttons
        log.warning("feedback buttons unavailable: %s", type(exc).__name__)
        return None
