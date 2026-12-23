# ADR-0005: A track catalog in one SQLite file, not a RAG stack

**Status:** Accepted · 2026-12-20

## Context
Two problems with AI playlists and "play <song>":

1. **Wrong version.** Asked for a song, the bot sometimes played a dance
   practice, a cover by another act, or a TV stage. It took the first
   YouTube video result whose title matched.
2. **Complicated requests.** "Upbeat girl-group K-pop from the last two
   years, not BLACKPINK" was answered by one paid web search per topic and
   whatever the model recalled. Dates were only as good as the model's
   memory, and every new topic cost a search.

The proposal on the table was a LightRAG instance: tracks as graph nodes,
relations for genre and vibe, a graph that keeps growing.

## Decision
Keep the idea — **retrieve a large list of real candidates, then let a
model choose** — and drop the machinery. One SQLite file on a volume
(`CATALOG_PATH`, `/data/catalog.db`), opened by the bot with the standard
library's `sqlite3`, holding:

- each **song** (title, performer, the other names it is known under),
- the **links** found for it, with how each was chosen and people's votes,
- **facts** (release date, length) from a music store, **tags** (genres,
  moods, language) from a fixed vocabulary, and an **embedding** of that
  description,
- what was served to which server for which request, and every 👍 / 👎.

How it is used is in [TRACK-CATALOG.md](../TRACK-CATALOG.md).

### Why not LightRAG (or any graph / vector database)
- **The data is tabular.** A track has an artist, a date, a few tags. A
  request is filters over those plus a fuzzy "sound". LightRAG's value is
  extracting entities and relations from prose with a model; here that step
  would spend model calls inventing a graph we can write down directly.
- **Hard requirements are filters.** "From the last two years" must be
  exact. Graph or vector similarity returns what is *near*; a 2015 song is
  near a 2025 one in every way that matters to an embedding.
- **Size.** A personal bot will hold thousands of tracks, not millions.
  Comparing a request against every embedding in plain Python takes well
  under a second at that size. An index would add a dependency and nothing
  else.
- **The host.** The NAS has ~2 GiB of memory to spare and the bot runs in
  384 MiB with a read-only root filesystem and pinned dependencies. A
  second always-on service, or a Python ML stack in the bot, does not fit.
  This design adds no container and no package.

### Why not Firestore
Firestore is the source of truth for *state* (ADR-0003) and stays so. The
catalog is not state: it is knowledge that can be rebuilt. It also needs
what Firestore is poor at — scanning every row per request, joins, and many
small writes per build — and what it holds (every link ever chosen, every
vote) has no reader on the dashboard today.

## Consequences
- **Crash-only still holds.** The bot remains stateless in the sense that
  matters: delete the catalog and everything works — lookups search again,
  playlists search the web again. `open_catalog` returns `None` when the
  file cannot be opened, every catalog call is best-effort and never raises,
  and with no catalog the bot behaves exactly as before this ADR.
- **One more thing to carry on a host move:** the `catalog` volume. Losing
  it costs accumulated knowledge and votes, never a queue or a playlist.
- **One writer.** SQLite on a local volume, a single connection behind a
  lock. A second bot instance against the same file is not supported.
- **The security invariant is unchanged:** no model output ever supplies a
  link. Models name songs or point at list positions; links come only from
  Lavalink searches.
- **New outbound calls:** the iTunes Search API (a title and an artist; no
  key) and OpenAI's embeddings endpoint, both from the bot.
- **Changed 2026-12-23:** 👍 / 👎 became each person's taste and no longer
  confirm or reject a link; "Wrong version" is a button of its own.
- **Added since:** 👍 / 👎 and the grow keywords on the session dashboard,
  both through Firestore (TRACK-CATALOG.md). The dashboard cannot identify
  who is pressing, so the bot — not the rules — decides what a vote or a
  keyword is worth: votes only for the playing track and rate-limited,
  keywords under the same daily search budget as before.
- **Changed since (2026-12-21):** the bot now has one numeric package, numpy,
  for the dashboard's map of songs; the search itself still needs none. And
  the catalog has readers on the dashboard, but not through Firestore: the
  bot serves songs to members of the server itself.
- **Not done here:** rewriting already-saved playlists when a link is later
  rejected, and any
  trained model — the votes are collected with their features so that one
  can be trained later (see TRACK-CATALOG.md, "What the signals are for").
