"""Release date, genre and length of a song, from the iTunes Search API.

Why a store and not the model: a request like "songs from this year" is
only as good as the dates behind it, and a language model's memory of a
release date is unreliable for old songs and absent for new ones — which are
exactly the ones a K-pop playlist is asked for. A store's catalogue is the
record itself.

Why this store: the API needs no key and no account, answers a plain search
in one request, and carries all three facts on the result. What is sent is
a song title and an artist name — nothing about any server or person.

It lists covers and karaoke versions next to the original, so a result is
only believed when it names the same title AND the same performer; of those,
the EARLIEST release date is the song's (later ones are reissues and
compilations).

Best-effort: any failure is "nothing known", and the caller carries on —
except being told to slow down (StoreBusy), which is not an answer about the
song and must not be recorded as one.
"""

from dataclasses import dataclass
from typing import Any

import aiohttp

from jacky.audio.match import norm, tokens

URL = "https://itunes.apple.com/search"
TIMEOUT_S = 15
RESULTS = 8


class StoreBusy(Exception):
    """The store refused the request as one too many. Ask again later."""


@dataclass(frozen=True)
class Facts:
    year: int
    release_date: str      # YYYY-MM-DD
    genre: str             # the store's own genre name, as written
    duration: int          # seconds; 0 when the store gave none

    def as_dict(self) -> dict:
        return {
            "year": self.year, "release_date": self.release_date,
            "genre": self.genre or None, "duration": self.duration or None,
        }


def storefronts(title: str, artist: str) -> list[str]:
    """Which national stores to ask, in order. A song is listed under the
    name its home store gives it, so text in Korean or Japanese is looked
    for there as well."""
    text = f"{title}{artist}"
    stores = ["US"]
    if any("\uac00" <= ch <= "\ud7a3" for ch in text):
        stores.append("KR")
    elif any("\u3040" <= ch <= "\u30ff" for ch in text):
        stores.append("JP")
    return stores


def pick_facts(title: str, artist: str, results: object) -> Facts | None:
    """The facts of `title` by `artist` among a search's results, or None.
    Never raises: the results are a third party's JSON."""
    title_norm, artist_tokens = norm(title), tokens(artist)
    best: Facts | None = None
    for entry in results if isinstance(results, list) else []:
        if not isinstance(entry, dict) or entry.get("kind") != "song":
            continue
        name, by = entry.get("trackName"), entry.get("artistName")
        date = entry.get("releaseDate")
        if not (isinstance(name, str) and isinstance(by, str) and isinstance(date, str)):
            continue
        name_norm = norm(name)
        if not title_norm or not (title_norm in name_norm or name_norm in title_norm):
            continue
        if not artist_tokens & tokens(by):
            continue
        day = date[:10]
        if len(day) != 10 or not day[:4].isdigit() or not 1900 <= int(day[:4]) <= 2100:
            continue
        genre = entry.get("primaryGenreName")
        length = entry.get("trackTimeMillis")
        facts = Facts(
            year=int(day[:4]), release_date=day,
            genre=genre[:60] if isinstance(genre, str) else "",
            duration=length // 1000 if isinstance(length, int) and length > 0 else 0,
        )
        if best is None or facts.release_date < best.release_date:
            best = facts
    return best


class ItunesFacts:
    def __init__(self, http: Any) -> None:
        self.http = http

    async def lookup(self, title: str, artist: str) -> Facts | None:
        """Facts for one song, or None. Up to one request per storefront.
        Raises StoreBusy when the store is rate-limiting."""
        for country in storefronts(title, artist):
            try:
                async with self.http.get(
                    URL,
                    params={"term": f"{artist} {title}".strip(), "entity": "song",
                            "limit": str(RESULTS), "country": country},
                    timeout=aiohttp.ClientTimeout(total=TIMEOUT_S),
                ) as resp:
                    if resp.status in (403, 429):
                        raise StoreBusy
                    if resp.status != 200:
                        continue
                    # Served as text/javascript, which aiohttp would refuse.
                    payload = await resp.json(content_type=None)
            except StoreBusy:
                raise
            except Exception:  # noqa: BLE001 — optional by design
                continue
            facts = pick_facts(
                title, artist,
                payload.get("results") if isinstance(payload, dict) else None,
            )
            if facts is not None:
                return facts
        return None
