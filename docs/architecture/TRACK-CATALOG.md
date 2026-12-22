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

Buttons under every "Now Playing" post in Discord, and next to the playing
track on the session dashboard (`jacky/feedback.py`). Both count the same.

On the dashboard they are icon buttons: the name ("Like", "Dislike · wrong
version", "Doesn't fit …") appears on hover and on keyboard focus, and is
the button's label for a screen reader. Discord shows the names in full.

| Button | It is about | Effect |
|---|---|---|
| 👍 Right track | the **link**, for everyone | More 👍 than 👎: preferred over every other link for the song. |
| 👎 Wrong version | the **link**, for everyone | More 👎 than 👍: never chosen again, anywhere; the song gets its next-best match. |
| 🚫 Doesn't fit | the **song, for this request** | Not drawn for that request again. Shown only on tracks an AI playlist chose. |

One person counts once per link and verdict. A 👎 does not skip the track.

**From the dashboard** the vote travels through Firestore, like every other
dashboard action:

| Field on `servers/{guild}` | Written by | Holds |
|---|---|---|
| `trackVote` | the dashboard | `{url, verdict, voter, at}` — a command; the bot places it and clears it. |
| `trackFeedback` | the bot only | `{url, up, down, rejected, canUnfit, label, last}` — where the playing link stands, and the answer to the last dashboard vote. Rewritten when a track starts and after each vote on it. |

The dashboard shows its buttons only when `trackFeedback.url` is the playing
track, so a bot without a catalog shows none. Nobody on a dashboard can be
identified (the session code is the only capability) and a 👎 counts for
every server, so the bot is strict about what it accepts: a dashboard vote
counts only for the track **that server is playing right now**, once per
browser per verdict, and at most 20 per server per ten minutes.

## 3. Describing it

`catalog/enrich.py`, in the background, 25 tracks at a time.

| What | From | Why from there |
|---|---|---|
| Release date, length | iTunes Search API (free, no key) | Dates must be right; a model's memory of them is not. |
| Genres, moods, language | `OPENAI_INTENT_MODEL` | Judgement — but held to the fixed lists in `catalog/vocabulary.py`, so a tag on a track and a tag in a request are the same string. |
| `about`: a sentence or two on how it sounds, what it is about, when one would play it | `OPENAI_INTENT_MODEL` | "Sparse piano and a hushed voice" says what no tag does. Empty when the model does not know the song itself. |
| Two embeddings (256 numbers each): of the facts and tags, and of `about` | `OPENAI_EMBEDDING_MODEL` | For requests whose mood no tag names. Kept apart because in one text the sentences drown the tags. |

A track that is not described yet is simply not offered to playlist
requests; finding and playing it are unaffected.

**When descriptions get better**, raise `DESCRIPTION_VERSION` in
`catalog/store.py`. Every track described before is then described again in
the background, after all new ones. Until its turn it is offered with the
description it has. The music store is not asked again, and a track the model
does not recognise this time keeps what it had.

**To see whether a change helps**, run the search test set
(`services/bot/evals/`): about a hundred well-known songs and twenty-odd
requests, each with songs that should and should not come up.

```bash
OPENAI_API_KEY=... make eval-search
```

It calls OpenAI (a few calls), and touches no bot, catalog or Firestore. A
request that went wrong on the real bot is the best thing to add to it.

## Answering a playlist request

`catalog/librarian.py`, `catalog/retrieve.py`, called from
`AiPlaylistBuilder._curated_tracks`.

1. **Take the request** as the builder read it
   ([AI-PLAYLISTS.md](AI-PLAYLISTS.md), section 2): artists, excluded artists, a date
   range (worked out from today's date), languages — and genres, moods and
   a phrase for the sound.
2. **Filter** the catalog exactly on the first group.
3. **Rank** what is left: tag overlap + embedding similarity (the mean of the two), raised by
   👍, lowered for what this server was served in the last three weeks, and
   nudged (at most 0.03) toward songs close to what this server plays most
   (`catalog/taste.py`): enough to choose between songs that fit about
   equally, not to bring in one that does not.
4. **Shortlist** the best 150.
5. **A model picks** the songs that really fit and answers with their
   *numbers in the list* — so it cannot name a song that is not there. It
   is told that fewer than asked for, or none, is a correct answer.
6. **Whatever is missing is searched for on the web**, as before, with the
   songs already chosen on the avoid list.

A request that calls for a real search always gets one: when it is about
time, "thorough", or asks for more than its pool was found with, the catalog
fills at most half of the playlist and its other matches are kept in reserve
for what the search cannot fill.

The catalog is not asked when the request's own pool is still fresh, for
taste playlists, or when the request is about what is charting right now.
The playlist's record on the dashboard shows the
catalog step: what the request was read as, how many songs matched, how
many the model saw.

Every candidate a paid search returns joins the catalog, so each search
makes the next one less likely.

## Growing on its own

`catalog/grow.py`, run by `catalog/worker.py` (one background task).

| Job | Cost | What it does |
|---|---|---|
| `grow-playlists` | free | Reads each `CATALOG_GROW_PLAYLISTS` link daily. Each new entry → one YouTube Music search → kept only if the result is the song the entry spells out. |
| `grow-keywords` | 1 web search per keyword per interval | Searches the web for each keyword — the operator's (`CATALOG_GROW_KEYWORDS`) and the ones people add on a dashboard. The model first works out what the keyword names: an **artist or group** gets their newest, then best-known songs; a **genre, scene, game or show** gets its recent releases. The keyword that has waited longest goes first. Capped by `CATALOG_GROW_DAILY_SEARCHES`, whatever is added. |
| `find-links` | free | Looks up songs known by name only, three a minute at most. Unfindable ones are marked so. |
| `describe` | fractions of a cent | Section 3 above. |
| `publish-status` | free | Writes what the dashboard shows (below). Only when something changed. |
| `song-map` | free | Works out the map of songs (below). Only on a bot with the Discord sign-in. |

### On the dashboard

The **Song Catalog** panel of the session dashboard shows the catalog's size,
every song in it, the growth jobs, how searches are rationed, and this
server's keywords — which anyone there can add and remove
(`jacky/state/grow_keywords.py`).

| Document | Written by | Holds |
|---|---|---|
| `servers/{guild}/growKeywords/{id}` | the dashboard creates and deletes; the bot adds status | `{keyword, addedBy, addedAt}` + `{status, lastRunAt, lastAdded, nextRunAt}` |
| `catalogStatus/global` | the bot only | songs, playable, added this week, the schedule, the operator's keywords and charts |
| `catalogStatus/jobs` | the bot only | per job: `{available, state, text, at, readyAt}` — how its last requested run went |
| `servers/{guild}/catalogRuns/{job}` | the dashboard creates; the bot deletes | `{at}` — "run this job once, now" |

#### The list of songs

`jacky/state/catalog_tracks.py`, `jacky/api/members.py`. **For members of the
Discord server only.** The catalog is a file only the bot can read, and the
bot hands it out itself, at `GET /control/members/catalog`: the visitor signs
in with Discord and the bot asks Discord whether they are in the server whose
dashboard is open. It is not copied to Firestore, which cannot make that
check. The dashboard asks every two minutes and is not sent a list it already
has. The newest 30,000 songs are listed.

Each song shows its link, length, release date, language, genres, moods,
plays, votes, when it was added, what is still missing (no link yet, not
found, not described), and **who it is here because of** — the `source` its
row was created with:

| `source` | Shown as | Counts as |
|---|---|---|
| `play` | Person · asked for by name | added by people |
| `build` | Person · AI playlist request — also a candidate the search returned and the playlist did not use | added by people |
| `grow` | Growth job | added by growth jobs |

A song keeps the source it first arrived by, however often it is played later.

The catalog is shared, so members of every server see the same list. It never
says who asked for a song, or on which server. The catalog's size, schedule
and jobs (the documents above) are still readable by anyone; they name no
song.

#### The map of songs

`jacky/catalog/songmap.py` works it out; `jacky/state/catalog_map.py` keeps
it in memory. **For members only**, like the list: `GET /control/members/map`.
Every song with an embedding (the newest 5,000) is a dot, and
similar songs lie close together.

- **The closest songs of each song are exact**: from the full embeddings,
  with the similarity the search uses. The dashboard says why two are close
  from what they share: performer, genres, moods, language, years, sound.
- **The places are an approximation** (t-SNE). Neighbours stay together; the
  distance between two far-apart regions means little.
- **Regions** are named by the genre and mood that set them apart.

It is worked out when embeddings changed, at most every 30 minutes, in a
thread, and again after a restart. The embeddings themselves never leave the
bot.

Searching, "What we play" and "You might like" are the browser's own work,
from the map and this server's `musicHistory`: no model call, and
they change the moment a song is played. A song is suggested when it is among
the closest songs of what the server plays, more so the more often that was
played (`frontend/src/lib/songMap.ts`).

#### Run now

`jacky/state/catalog_jobs.py`. One button per job; a job this bot does not
have is shown, disabled, with the reason.

| Button | One press |
|---|---|
| Read chart playlists | Reads every playlist, though read today already. New entries are then looked up at the usual pace. |
| Search for a keyword | One web search, for the keyword that has waited longest, though not due. **Refused once `CATALOG_GROW_DAILY_SEARCHES` is reached.** |
| Find missing links | Looks up 15 songs. |
| Describe songs | Describes up to 25 songs. |

Anyone with the session code can press these, so the bot bounds them: a run
waits for the job running now, one run of a job at a time, and five minutes'
rest after it — for all servers together. A request made while the bot was
away for more than ten minutes is dropped.

#### Keywords

A keyword's `status` is `queued` (waiting for a search), `scheduled`
(searched; next at `nextRunAt`), `failed` (retried in six hours),
`over-limit`, `invalid` or `off` (this bot cannot search: no model key, or
a daily limit of 0).

What a keyword cannot do is raise the spend. The interval and the daily
number of searches are the operator's (`.env`), shown on the dashboard and
not changeable there. A server may hold **10** keywords; a keyword is a
name of 2–60 characters and never a link; the same keyword on two servers
(or spelled "K-pop" and "kpop") is one search; keywords of a server the bot
is not in are ignored. With the default of 2 searches a day, a newly added
keyword is usually searched within a day — the job is woken as soon as it
is added.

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
- **A better idea of a server's taste** — what it finishes and upvotes, not
  only what it starts (`catalog/taste.py` counts starts).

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
