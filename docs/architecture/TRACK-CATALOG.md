# The track catalog

What the bot knows about songs, and how that knowledge is used. The design
decision is [ADR-0005](decisions/0005-track-catalog.md); the code is
`services/bot/src/jacky/catalog/`, `audio/match.py` and `audio/finder.py`.

```
   someone plays or asks                    nobody asks
   ─────────────────────                    ───────────
   "play IU Blueming"                       chart playlists   (free, daily)
   an AI playlist's candidates              keyword searches  (paid, weekly, capped)
            │                                        │
            ▼                                        ▼
   ┌──────────────────────────────────────────────────────────────┐
   │ 1. FIND THE RIGHT RECORDING   YouTube Music first, scored,    │
   │                               covers / live / dance refused   │
   ├──────────────────────────────────────────────────────────────┤
   │ 2. REMEMBER IT                song ─▶ link, for every server  │
   │                               👍 / 👎 confirm or reject it     │
   ├──────────────────────────────────────────────────────────────┤
   │ 3. DESCRIBE IT (background)   release date · genres · moods   │
   │                               language · embedding            │
   └──────────────────────────────────────────────────────────────┘
            │
            ▼
   a playlist request ─▶ filters + ranking ─▶ shortlist ─▶ model picks
                         (only what is missing is searched on the web)
```

## 1. Finding the right recording

`audio/match.py`, `audio/finder.py`.

- **YouTube Music first.** `ytmsearch:` returns *songs* — a clean title and
  performer, the audio recording. `ytsearch:` returns *videos* and is the
  fallback.
- **Every result is read, then scored.** Words in the title say what kind
  of video it is: cover, dance practice, live, reaction, karaoke, sped-up,
  loop, remix (in English, Korean, Japanese and Chinese). A kind nobody
  asked for is never accepted. Among the rest: title match, performer match
  (channel beats a mention), music result or "- Topic" channel, length.
- **"Other Act - Song"** — an unlabelled cover — is caught by who leads the
  title. TV stage clips are caught by the show's name.
- **A song listed under another name** ("봄날" is "Spring Day" on YouTube
  Music) is found through the video results that carry both names.
- The same matcher serves AI playlists, `j!play <words>`, voice "play …",
  and the dashboard's replay.

## 2. Remembering it

`catalog/store.py`. One row per song, any number of names for it, any
number of links.

- A song found once is **not searched for again** — by any playlist, on any
  topic, on any server. The build record says "its link was already known".
- A song looked for in vain is not looked for again for 14 days.
- The answer to the same typed or spoken words is remembered for 30 days.

### 👍 / 👎

Buttons under every "Now Playing" post (`jacky/feedback.py`).

| Button | It is about | Effect |
|---|---|---|
| 👍 Right track | the **link**, for everyone | More 👍 than 👎: preferred over every other link for the song. |
| 👎 Wrong version | the **link**, for everyone | More 👎 than 👍: never chosen again, anywhere; the song gets its next-best match. |
| 🚫 Doesn't fit | the **song, for this request** | Not drawn for that request again. Shown only on tracks an AI playlist chose. |

One person counts once per link and verdict. A 👎 does not skip the track.

## 3. Describing it

`catalog/enrich.py`, in the background, 25 tracks at a time.

| What | From | Why from there |
|---|---|---|
| Release date, length | iTunes Search API (free, no key) | Dates must be right; a model's memory of them is not. |
| Genres, moods, language | `OPENAI_INTENT_MODEL` | Judgement — but held to the fixed lists in `catalog/vocabulary.py`, so a tag on a track and a tag in a request are the same string. |
| Embedding (256 numbers) | `OPENAI_EMBEDDING_MODEL` | For requests whose mood no tag names. |

A track that is not described yet is simply not offered to playlist
requests; finding and playing it are unaffected.

## Answering a playlist request

`catalog/librarian.py`, `catalog/retrieve.py`, called from
`AiPlaylistBuilder._curated_tracks`.

1. **Read the request** into a query: artists, excluded artists, a date
   range (worked out from today's date), languages — and genres, moods and
   a phrase for the sound.
2. **Filter** the catalog exactly on the first group.
3. **Rank** what is left: tag overlap + embedding similarity, raised by
   👍, lowered for what this server was served in the last three weeks.
4. **Shortlist** the best 150.
5. **A model picks** the songs that really fit and answers with their
   *numbers in the list* — so it cannot name a song that is not there. It
   is told that fewer than asked for, or none, is a correct answer.
6. **Whatever is missing is searched for on the web**, as before, with the
   songs already chosen on the avoid list.

The catalog is not asked when the topic's pool is still fresh, for
"thorough" requests, for taste playlists, or when the request is about what
is charting right now. The playlist's record on the dashboard shows the
catalog step: what the request was read as, how many songs matched, how
many the model saw.

Every candidate a paid search returns joins the catalog, so each search
makes the next one less likely.

## Growing on its own

`catalog/grow.py`, run by `catalog/worker.py` (one background task).

| Job | Cost | What it does |
|---|---|---|
| `grow-playlists` | free | Reads each `CATALOG_GROW_PLAYLISTS` link daily. Each new entry → one YouTube Music search → kept only if the result is the song the entry spells out. |
| `grow-keywords` | 1 web search per keyword per interval | For each `CATALOG_GROW_KEYWORDS` entry, searches for songs released in the last few weeks. Capped by `CATALOG_GROW_DAILY_SEARCHES`. |
| `find-links` | free | Looks up songs known by name only, three a minute at most. Unfindable ones are marked so. |
| `describe` | fractions of a cent | Section 3 above. |

## What the signals are for

Every vote, and every track that ran to its end or was skipped (with the
position it was skipped at), is kept in the `signals` table with the
features the link was chosen on (music or video result, rank, whether title
and performer matched, kinds of video found, length) and, for votes, the
request it was served for. Nothing is trained today. The data is shaped for:

- **A link-quality model** — features → probability a link is the right
  recording — to replace the hand-set weights in `match.score`.
- **A fit ranker** — (request, track) → probability of 👍 — to replace the
  hand-set weights in `retrieve.rank`.
- **A per-server taste vector** — the mean embedding of what a server
  finishes and upvotes — as one more ranking term.

A few hundred votes are needed before any of these beats the hand-set
weights; until then the votes act directly, as described above.

## Settings

All in `deploy/.env.example`, each documented there: `CATALOG_PATH`,
`CATALOG_FIRST`, `OPENAI_EMBEDDING_MODEL`, `CATALOG_GROW_PLAYLISTS`,
`CATALOG_GROW_KEYWORDS`, `CATALOG_GROW_INTERVAL_HOURS`,
`CATALOG_GROW_DAILY_SEARCHES`, `CATALOG_FIND_LINKS`.

## Looking inside

```bash
docker compose -f deploy/docker-compose.yml exec bot python - <<'PY'
import sqlite3
db = sqlite3.connect("file:/data/catalog.db?mode=ro", uri=True)
print(db.execute("SELECT COUNT(*), SUM(enriched_at IS NOT NULL) FROM tracks").fetchone())
for row in db.execute("SELECT artist, title, year FROM tracks ORDER BY added_at DESC LIMIT 10"):
    print(row)
PY
```

The bot also logs the catalog's size once at startup.
