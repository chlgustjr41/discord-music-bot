"""Does a change to the catalog's descriptions make its search better?

    OPENAI_API_KEY=... python -m evals.search_eval        (or: make eval-search)

Describes ~100 well-known songs (songs.txt) exactly as the bot does, asks
the 20-odd requests of requests.json of them, and counts, among the first
TOP songs the ranking puts forward:

  found   of the songs that should be there, the share that is
  wrong   songs that should NOT be there but are

and, over the whole ranking, `prec`: average precision, 100% when every
song that should be there comes before every other. It moves when a song
climbs from 40th to 12th, which `found` cannot see.

twice: with the descriptions as they are ("with about": one embedding
of the tags, one of the sentences on how each song sounds), and with the
embedding of the tags alone ("tags only").
Nothing else differs between the two, so a difference is the sentences'.

It measures the ranking alone (catalog/retrieve.py). Requests carry their
parsed form, so the request parser is not in it, nor is the model that
picks from the shortlist. TOP is far smaller than the real shortlist of 150
because the test catalog is that much smaller than a real one.

It calls OpenAI: five description calls, then a few embedding calls. What
the model said is kept in .cache/ (git-ignored), so a second run repeats
none of the description calls; --fresh asks again. No bot, catalog file or
Firestore is touched.

ADDING TO IT. A request that went wrong on the real bot is the best
addition: put it in requests.json with songs that should and should not
come up. Every title must be in songs.txt.
"""

import argparse
import asyncio
import hashlib
import json
import os
import sys
from pathlib import Path

import aiohttp

from jacky.api.catalog_models import (
    EMBEDDING_DIMENSIONS,
    TAG_BATCH,
    TAGGER_PROMPT,
    Embedder,
    ModelError,
    ModelRefused,
    TrackTagger,
)
from jacky.catalog.enrich import card
from jacky.catalog.retrieve import PlaylistQuery, rank

HERE = Path(__file__).parent
TOP = 10
DEFAULT_MODEL = "gpt-4o-mini"       # as jacky/config.py


class _NoJitter:
    """The ranking shuffles near-ties; a measurement must not."""

    def random(self) -> float:
        return 0.0


def load_songs() -> list[dict]:
    songs = []
    for line in (HERE / "songs.txt").read_text(encoding="utf-8").splitlines():
        if line.strip() and not line.startswith("#"):
            title, artist, year = (part.strip() for part in line.split(" | "))
            songs.append({"title": title, "artist": artist, "year": int(year)})
    return songs


def load_requests() -> list[dict]:
    return json.loads((HERE / "requests.json").read_text(encoding="utf-8"))


def to_query(request: dict) -> PlaylistQuery:
    return PlaylistQuery(
        genres=tuple(request["genres"]), moods=tuple(request["moods"]), vibe=request["vibe"],
    )


def precision(titles: list[str], request: dict) -> float:
    """Average precision of the ranking; a song not in it counts as 0."""
    should, hits, total = set(request["should"]), 0, 0.0
    for place, title in enumerate(titles, 1):
        if title in should:
            hits += 1
            total += hits / place
    return total / len(should)


def score(titles: list[str], request: dict, top: int = TOP) -> tuple[float, int, float]:
    """(share of `should` found, number of `shouldNot` present) in the
    first `top` titles, and the average precision of them all."""
    first = set(titles[:top])
    should = set(request["should"])
    found = len(first & should) / min(top, len(should))
    return found, len(first & set(request["shouldNot"])), precision(titles, request)


def evaluate(songs: list[dict], vectors: list[list[float]],
             requests: list[dict], asked: list[list[float]],
             abouts: list[list[float]] | None = None) -> list[tuple[float, int, float]]:
    """Each request's score over `songs` with these embeddings of their tags
    and, when given, of their sentences ([] for a song without)."""
    rows = [
        {**song, "embedding": vector, "about_embedding": about}
        for song, vector, about in zip(songs, vectors, abouts or [[]] * len(songs), strict=True)
    ]
    out = []
    for request, vector in zip(requests, asked, strict=True):
        ranked = rank(rows, to_query(request), vector, now=0.0, rng=_NoJitter(), limit=len(rows))
        titles = [row["title"] for row in ranked if row["relevant"]]
        out.append(score(titles, request))
    return out


def report(requests: list[dict], before: list, after: list) -> str:
    def cells(scores) -> str:
        found, wrong, prec = scores
        return f"{found:5.0%} {wrong:5} {prec:5.0%}"

    def total(scores: list) -> tuple[float, int, float]:
        found, wrong, prec = zip(*scores, strict=True)
        return sum(found) / len(scores), sum(wrong), sum(prec) / len(scores)

    head = "found wrong  prec"
    lines = [f"{'':38}  {'tags only':17}   with about", f"{'request':38}  {head}   {head}"]
    for request, b, a in zip(requests, before, after, strict=True):
        change = a[2] - b[2]
        mark = "+" if change > 0.02 else "-" if change < -0.02 else ""
        lines.append(f"{request['topic'][:38]:38}  {cells(b)}   {cells(a)}  {mark}".rstrip())
    lines.append(f"{'ALL':38}  {cells(total(before))}   {cells(total(after))}")
    return "\n".join(lines)


async def describe(tagger: TrackTagger, songs: list[dict], fresh: bool) -> list[dict]:
    """`songs` with the model's description, from the cache when the songs,
    the prompt and the model are the ones it was made with."""
    key = hashlib.sha256(
        json.dumps([tagger.model, TAGGER_PROMPT, songs]).encode()
    ).hexdigest()[:16]
    cache = HERE / ".cache" / f"tags-{key}.json"
    if cache.exists() and not fresh:
        return json.loads(cache.read_text(encoding="utf-8"))
    batches = [songs[i:i + TAG_BATCH] for i in range(0, len(songs), TAG_BATCH)]
    answers = await asyncio.gather(*(tagger.tag(batch) for batch in batches))
    out = []
    for batch, tags in zip(batches, answers, strict=True):
        if len(tags) != len(batch):
            raise ModelError("some songs were not described: run it again")
        out.extend({**tags[i], **song} for i, song in enumerate(batch))
    cache.parent.mkdir(exist_ok=True)
    cache.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    return out


async def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--fresh", action="store_true", help="describe the songs again")
    parser.add_argument("--dimensions", type=int, default=EMBEDDING_DIMENSIONS,
                        help="size of the embeddings (the bot uses %(default)s)")
    args = parser.parse_args(argv)
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        print("Set OPENAI_API_KEY: this asks OpenAI to describe and embed songs.")
        return 2
    songs, requests = load_songs(), load_requests()
    async with aiohttp.ClientSession() as http:
        tagger = TrackTagger(http, key, os.environ.get("OPENAI_INTENT_MODEL") or DEFAULT_MODEL)
        embedder = Embedder(
            http, key, os.environ.get("OPENAI_EMBEDDING_MODEL") or "text-embedding-3-small",
            dimensions=args.dimensions,
        )
        try:
            described = await describe(tagger, songs, args.fresh)
            vectors, abouts, asked = await asyncio.gather(
                embedder.embed([card(song) for song in described]),
                embedder.embed([song["about"] for song in described]),
                embedder.embed([to_query(r).text(r["topic"]) for r in requests]),
            )
        except ModelRefused as exc:
            print(f"Stopped: {exc}. OpenAI refused the account: check its credit, "
                  "limits and key.")
            return 1
        except ModelError as exc:
            print(f"Stopped: {exc}")
            return 1
    abouts = [v if song["about"] else [] for v, song in zip(abouts, described, strict=True)]
    print(f"{len(songs)} songs ({sum(bool(s['about']) for s in described)} with about), "
          f"{len(requests)} requests, first {TOP}, {tagger.model}, "
          f"{args.dimensions} dimensions\n")
    print(report(requests, evaluate(described, vectors, requests, asked),
                 evaluate(described, vectors, requests, asked, abouts)))
    return 0


if __name__ == "__main__":
    # Titles are not all ASCII; a Windows console may be.
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(asyncio.run(main()))
