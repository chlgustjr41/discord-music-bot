"""What people think of a track and of an AI playlist, and how they correct
what the bot picked.

Three different things, which must not be mixed up:

- 👍 / 👎 on a TRACK is taste: this person likes the song, or does not. It
  is kept per person, for finding out what each of them likes, and changes
  nothing the bot does.
- 👍 / 👎 on an AI PLAYLIST says whether it is a good answer to what was
  asked. Kept per person too, with the request and what it was made with.
- a correction of a PICK. "Wrong version": the video is a cover, a live cut,
  not the song — true for every server, so the link is not chosen again.
  "Doesn't fit": the right song in the wrong playlist; it is not drawn for
  that request again (shown only on tracks an AI playlist queued).

Every one is one person's to give once, change, and take back: pressing the
same button again withdraws it. Who the person is, Discord says: a press in
Discord carries it, and the dashboard asks for a Discord sign-in
(api/members.py).

The buttons in Discord are discord.py dynamic items: each carries what it
needs in its custom id (`fb:<verdict>:<short id of the link>`,
`pl:<up|down>:<the playlist's rating key>`), so one pressed after a bot
restart still works, and no per-message view is kept in memory. The short id
is turned back into a link by the catalog, which notes every link that
starts playing.

What an answer DOES is in catalog/store.py. Nothing here touches playback:
a 👎 does not skip the track.
"""

import asyncio
import logging
import re
import secrets
from typing import Any

import discord

from jacky.catalog import url_key
from jacky.state.track_feedback import publish_track_feedback

log = logging.getLogger("jacky.feedback")

# verdict -> (label, emoji, style)
BUTTONS: dict[str, tuple[str, str, discord.ButtonStyle]] = {
    "like": ("Like", "👍", discord.ButtonStyle.secondary),
    "dislike": ("Dislike", "👎", discord.ButtonStyle.secondary),
    "wrong": ("Wrong version", "🔁", discord.ButtonStyle.secondary),
    "unfit": ("Doesn't fit", "🚫", discord.ButtonStyle.secondary),
}
VERDICTS = tuple(BUTTONS)
TASTE = {"like": 1, "dislike": -1}
# "good" is the 👍 ("Right track") under posts from before ratings were about
# taste. Someone pressing it today is pressing a thumbs up.
_CUSTOM_ID = re.compile(r"fb:(?P<verdict>good|like|dislike|wrong|unfit):(?P<key>[0-9a-f]{24})")
_PLAYLIST_ID = re.compile(r"pl:(?P<way>up|down):(?P<key>[0-9a-f]{24})")

UNAVAILABLE = "Couldn't record that just now."
GONE = "I no longer have a record of that playlist."


class FeedbackHandler:
    """Turns a press into what the catalog keeps, and a sentence to answer
    with. Separate from the Discord glue below so it can be tested, and used
    by the dashboard's routes as well."""

    def __init__(self, catalog: Any) -> None:
        self.catalog = catalog
        self._keying = asyncio.Lock()

    # ── a track ──────────────────────────────────────────────────────────

    async def set_track(
        self, server_id: str, user_id: object, name: str, track: dict,
        verdict: str, on: bool,
    ) -> tuple[dict | None, str]:
        """Place (`on`) or withdraw one answer about `track` (url, title,
        artist). Returns (this person's answers now — None when it could not
        be placed —, the reply in Discord markdown)."""
        user, title = str(user_id), track.get("title") or "that track"
        if verdict in TASTE:
            mine = await self.catalog.rate(
                user, name, server_id, track, TASTE[verdict] if on else 0
            )
            if mine is None:
                return None, UNAVAILABLE
            if not on:
                return mine, f"Taken back — no rating from you for **{title}**."
            return mine, (
                f"👍 Noted — you like **{title}**." if verdict == "like"
                else f"👎 Noted — **{title}** isn't your taste."
            )
        result = await self.catalog.correct(user, name, server_id, track["url"], verdict, on)
        if not result["ok"]:
            if result["why"] == "no-context":
                return None, (
                    "That track wasn't chosen for a playlist, so there is nothing "
                    "to un-fit it from."
                )
            return None, UNAVAILABLE
        mine = {k: result[k] for k in ("value", "wrong", "unfit")}
        if not on:
            return mine, f"Taken back — your correction of **{title}** no longer counts."
        if verdict == "wrong":
            return mine, (
                f"🔁 Got it — that video won't be picked for **{title}** again. "
                "Next time, the next-best match is used."
            ) if result["rejected"] else "🔁 Noted."
        label = result["label"] or "that playlist"
        return mine, f"🚫 Got it — **{title}** won't be suggested for “{label}” again."

    async def press_track(
        self, guild_id: int, user_id: int, name: str, verdict: str, key: str,
    ) -> str:
        """A button under a post in Discord: gives the answer, or withdraws
        it when this person had given it already."""
        verdict = "like" if verdict == "good" else verdict
        track = await self.catalog.seen(key)
        if not track:
            return "I no longer have a record of that track."
        sid = str(guild_id)
        mine = await self.catalog.opinion(str(user_id), sid, track["url"])
        if mine is None:
            return UNAVAILABLE
        given = mine["value"] == TASTE[verdict] if verdict in TASTE else mine[verdict]
        return (await self.set_track(sid, user_id, name, track, verdict, not given))[1]

    # ── an AI playlist ───────────────────────────────────────────────────

    async def press_playlist(
        self, repo: Any, guild_id: int, user_id: int, name: str, way: str, key: str,
    ) -> str:
        value = 1 if way == "up" else -1
        before = await self.catalog.rate_playlist(str(user_id), name, key, None)
        if before is None or before["server_id"] != str(guild_id):
            return GONE
        value = 0 if before["value"] == value else value
        now = await self.catalog.rate_playlist(str(user_id), name, key, value)
        if now is None:
            return UNAVAILABLE
        await self._show(repo, now, key)
        return playlist_reply(now["name"], value)

    async def set_playlist(
        self, repo: Any, server_id: str, user_id: object, name: str,
        playlist: str, value: int,
    ) -> tuple[dict | None, str]:
        """The dashboard's: rate the saved playlist called `playlist`.
        Returns ({"key", "value"} or None, the reply)."""
        async with self._keying:
            saved = await repo.get_ai_playlist(server_id, playlist)
            if saved is None:
                return None, GONE
            key = saved.get("ratingKey")
            if not isinstance(key, str) or not key:
                # Made before playlists could be rated.
                key = secrets.token_hex(12)
                await repo.update_ai_playlist(server_id, playlist, {"ratingKey": key})
            # Also for a new one: the catalog file may have been replaced.
            await self.catalog.file_playlist(key, server_id, playlist, saved)
        now = await self.catalog.rate_playlist(str(user_id), name, key, value)
        if now is None:
            return None, UNAVAILABLE
        await self._show(repo, now, key)
        return {"key": key, "value": value}, playlist_reply(playlist, value)

    async def _show(self, repo: Any, now: dict, key: str) -> None:
        """Put the totals on the playlist, for the dashboard. Counts only:
        anyone with the session code can read them. Never raises."""
        try:
            saved = await repo.get_ai_playlist(now["server_id"], now["name"])
            # Deleted since — or deleted, and its name used for another.
            if saved is not None and saved.get("ratingKey") == key:
                await repo.update_ai_playlist(
                    now["server_id"], now["name"],
                    {"rating": {"up": now["up"], "down": now["down"]}},
                )
        except Exception as exc:  # noqa: BLE001 — the rating itself is stored
            log.warning("playlist rating not shown: %s", type(exc).__name__)


def playlist_reply(name: str, value: int) -> str:
    if value > 0:
        return f"👍 Noted — **{name}** is a good match for what was asked."
    if value < 0:
        return f"👎 Noted — **{name}** missed what was asked."
    return f"Taken back — no rating from you for **{name}**."


def _button(verdict_label: tuple, custom_id: str) -> discord.ui.Button:
    label, emoji, style = verdict_label
    return discord.ui.Button(label=label, emoji=emoji, style=style, custom_id=custom_id)


async def _answer(interaction: discord.Interaction, press: Any) -> None:
    """Run `press(handler, guild id, user id, name)` and tell only the person
    who pressed what came of it."""
    handler = getattr(interaction.client, "feedback", None)
    if handler is None or interaction.guild_id is None:
        text = "Feedback isn't available right now."
    else:
        try:
            text = await press(
                handler, interaction.guild_id, interaction.user.id,
                str(interaction.user.display_name),
            )
        except Exception as exc:  # noqa: BLE001 — a press must get an answer
            log.warning("feedback failed: %s", type(exc).__name__)
            text = UNAVAILABLE
    await interaction.response.send_message(text, ephemeral=True)


class FeedbackButton(
    discord.ui.DynamicItem[discord.ui.Button],
    template=_CUSTOM_ID.pattern,
):
    def __init__(self, verdict: str, key: str) -> None:
        look = BUTTONS["like" if verdict == "good" else verdict]
        super().__init__(_button(look, f"fb:{verdict}:{key}"))
        self.verdict, self.key = verdict, key

    @classmethod
    async def from_custom_id(
        cls, interaction: discord.Interaction, item: discord.ui.Button,
        match: re.Match,
    ) -> "FeedbackButton":
        return cls(match["verdict"], match["key"])

    async def callback(self, interaction: discord.Interaction) -> None:
        async def press(handler: FeedbackHandler, guild_id: int, user_id: int, name: str):
            text = await handler.press_track(guild_id, user_id, name, self.verdict, self.key)
            await _refresh_dashboard(interaction.client, guild_id, self.key)
            return text

        await _answer(interaction, press)


class PlaylistButton(
    discord.ui.DynamicItem[discord.ui.Button],
    template=_PLAYLIST_ID.pattern,
):
    LOOK = {
        "up": ("Matches the request", "👍", discord.ButtonStyle.secondary),
        "down": ("Misses the request", "👎", discord.ButtonStyle.secondary),
    }

    def __init__(self, way: str, key: str) -> None:
        super().__init__(_button(self.LOOK[way], f"pl:{way}:{key}"))
        self.way, self.key = way, key

    @classmethod
    async def from_custom_id(
        cls, interaction: discord.Interaction, item: discord.ui.Button,
        match: re.Match,
    ) -> "PlaylistButton":
        return cls(match["way"], match["key"])

    async def callback(self, interaction: discord.Interaction) -> None:
        async def press(handler: FeedbackHandler, guild_id: int, user_id: int, name: str):
            return await handler.press_playlist(
                interaction.client.repo, guild_id, user_id, name, self.way, self.key
            )

        await _answer(interaction, press)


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
    for verdict in VERDICTS if fit else VERDICTS[:-1]:
        view.add_item(FeedbackButton(verdict, key))
    return view


def playlist_view(key: str) -> discord.ui.View:
    """The buttons under the post that says an AI playlist is ready."""
    view = discord.ui.View(timeout=None)
    for way in PlaylistButton.LOOK:
        view.add_item(PlaylistButton(way, key))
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
